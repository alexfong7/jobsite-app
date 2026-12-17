import { db, type CapturePayload, type OutboxItem, type RecentUpload } from './db';
import { getKey, keyFor, RETIRED_KEY_MESSAGE, seal, unseal } from './vault';

/*
 * The upload queue. Photos are saved to this device first, then sent one at a time whenever
 * there is a connection. Safe to interrupt at any point: each photo keeps its id across
 * retries and the server treats a repeat as the same photo, so nothing is ever lost or doubled.
 *
 * iPhone web apps cannot upload in the background, so the queue runs while the app is open:
 * at start, on every new capture, when the connection returns, when the app comes back to
 * the foreground, and on a timer while anything is waiting.
 */

export type Outcome = 'done' | 'retry' | 'auth' | 'fail';

/** How each server answer is handled. */
export function classify(status: number): Outcome {
  if (status === 200 || status === 201) return 'done';
  if (status === 401) return 'auth';                       // signed out: pause until signed in again
  if (status === 0 || status === 408 || status === 422 || status === 425 || status === 429 || status >= 500) return 'retry';
  return 'fail';                                            // 403/404/409/413/415: needs a person to look
}

export const backoffMs = (attempts: number) => Math.min(5 * 60_000, 2_000 * 2 ** Math.max(0, attempts - 1));

export interface QueueState {
  waiting: number; uploading: boolean; failed: number;
  paused: 'offline' | 'signed-out' | null;
  items: OutboxItem[];
  /** Captures confirmed by the server in the last 7 days (no content kept, just the fact). */
  recent: RecentUpload[];
}

export type Uploader = (item: OutboxItem, payload: CapturePayload) => Promise<{ status: number; message?: string }>;
const RECENT_KEEP = 25, RECENT_DAYS = 7;

export class UploadQueue {
  private listeners = new Set<(s: QueueState) => void>();
  private current: Promise<void> | null = null;
  private again = false;
  private ready: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private paused: QueueState['paused'] = null;
  private who: { userId: string; companyId: string } | null = null;

  constructor(private upload: Uploader, private now = () => Date.now(), private isOnline = () => navigator.onLine) {}

  /** Only the signed-in person's own captures for their current company are listed, opened or sent. */
  setSession(who: { userId: string; companyId: string } | null) {
    this.who = who;
    if (who && this.paused === 'signed-out') this.paused = null;
    this.ready = this.recover();
    void this.emit();
    void this.kick();
  }

  subscribe(fn: (s: QueueState) => void) {
    this.listeners.add(fn);
    void this.emit();
    return () => { this.listeners.delete(fn); };
  }

  /** Encrypt and save a capture on this device, then try to send it. Works with no signal. */
  async enqueue(item: Pick<OutboxItem, 'id' | 'kind' | 'projectId' | 'createdAt' | 'bytes'>, payload: CapturePayload) {
    if (!this.who) throw new Error('Sign in to save photos');
    const k = await getKey(this.who.userId, this.who.companyId);
    if (!k) throw new Error('This device is not unlocked for your account. Sign in again.');
    const sealed = await seal(k.key, payload, k.id);
    await (await db()).put('outbox', { ...item, ...this.who, sealed, status: 'queued', attempts: 0, nextAttemptAt: 0, lastError: null });
    void this.emit();
    void this.kick();
  }

  async retry(id: string) {
    const d = await db(); const it = await d.get('outbox', id);
    if (it && this.mine(it)) await d.put('outbox', { ...it, status: 'queued', nextAttemptAt: 0, lastError: null });
    void this.kick();
  }

  async discard(id: string) {
    const d = await db(); const it = await d.get('outbox', id);
    if (it && this.mine(it)) await d.delete('outbox', id);
    void this.emit();
  }

  /** Decrypted thumbnail of a waiting capture, for the signed-in owner only. */
  async thumb(id: string): Promise<Blob | null> {
    if (!this.who) return null;
    const it = await (await db()).get('outbox', id);
    if (!it || !this.mine(it)) return null;
    const key = await keyFor(this.who.userId, this.who.companyId, it.sealed);
    if (!key) return null;
    try { return (await unseal(key, it.sealed)).thumb; } catch { return null; }
  }

  private mine(x: { userId: string; companyId: string }) {
    return !!this.who && x.userId === this.who.userId && x.companyId === this.who.companyId;
  }

  async list(projectId?: string) {
    if (!this.who) return [];
    const d = await db();
    const all = projectId ? await d.getAllFromIndex('outbox', 'byProject', projectId) : await d.getAllFromIndex('outbox', 'byCreated');
    return all.filter((x) => this.mine(x));
  }

  async recent() {
    if (!this.who) return [];
    const d = await db();
    const cutoff = this.now() - RECENT_DAYS * 864e5;
    const all = (await d.getAllFromIndex('recent', 'byTime')).reverse();
    for (const r of all) if (r.uploadedAt < cutoff) await d.delete('recent', r.id);
    return all.filter((r) => r.uploadedAt >= cutoff && this.mine(r)).slice(0, RECENT_KEEP);
  }

  /** An upload cut off by closing the app is simply queued again. */
  private async recover() {
    const d = await db();
    for (const it of await d.getAll('outbox')) if (it.status === 'uploading') await d.put('outbox', { ...it, status: 'queued' });
  }

  /**
   * Process the queue now if possible. Safe to call any time: only one pass runs at once, and a
   * call during a pass makes it go round again. Resolves when the queue has nothing left it can send.
   */
  kick(): Promise<void> {
    if (this.current) { this.again = true; return this.current; }
    this.current = (async () => {
      do { this.again = false; await this.ready; await this.pass(); } while (this.again);
    })().finally(() => { this.current = null; });
    return this.current;
  }

  private async pass(): Promise<void> {
    if (!this.who) return;
    if (!this.isOnline()) { this.paused = 'offline'; void this.emit(); return; }
    if (this.paused === 'offline') this.paused = null;
    if (this.paused) return;
    if (!(await getKey(this.who.userId, this.who.companyId))) return;
    try {
      for (;;) {
        const due = (await this.list()).filter((x) => x.status === 'queued' && x.nextAttemptAt <= this.now());
        const it = due[0];
        if (!it) break;
        const d = await db();
        let payload: CapturePayload;
        const key = await keyFor(it.userId, it.companyId, it.sealed);
        if (!key) { await d.put('outbox', { ...it, status: 'failed', lastError: RETIRED_KEY_MESSAGE }); continue; }
        try { payload = await unseal(key, it.sealed); }
        catch {
          await d.put('outbox', { ...it, status: 'failed', lastError: 'Could not unlock this capture on this device.' });
          continue;
        }
        await d.put('outbox', { ...it, status: 'uploading' }); void this.emit();
        let res: { status: number; message?: string };
        try { res = await this.upload(it, payload); } catch { res = { status: 0, message: 'No connection' }; }
        const outcome = classify(res.status);
        if (outcome === 'done') {
          await d.delete('outbox', it.id);
          await d.put('recent', { id: it.id, kind: it.kind, userId: it.userId, companyId: it.companyId, projectId: it.projectId, uploadedAt: this.now() });
        } else if (outcome === 'retry') {
          const attempts = it.attempts + 1;
          await d.put('outbox', { ...it, status: 'queued', attempts, nextAttemptAt: this.now() + backoffMs(attempts), lastError: res.message || `Will retry (${res.status || 'offline'})` });
          if (res.status === 0) { this.paused = this.isOnline() ? null : 'offline'; break; }
        } else if (outcome === 'auth') {
          await d.put('outbox', { ...it, status: 'queued' }); this.paused = 'signed-out'; break;
        } else {
          await d.put('outbox', { ...it, status: 'failed', attempts: it.attempts + 1, lastError: res.message || `Upload refused (${res.status})` });
        }
        void this.emit();
      }
    } finally {
      await this.schedule();
      void this.emit();
    }
  }

  private async schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const next = (await this.list()).filter((x) => x.status === 'queued').map((x) => x.nextAttemptAt);
    if (!next.length) return;
    const wait = Math.max(1_000, Math.min(30_000, Math.min(...next) - this.now()));
    this.timer = setTimeout(() => void this.kick(), wait);
  }

  private async emit() {
    if (!this.listeners.size) return;
    const items = await this.list();
    const s: QueueState = {
      waiting: items.filter((x) => x.status !== 'failed').length,
      uploading: items.some((x) => x.status === 'uploading'),
      failed: items.filter((x) => x.status === 'failed').length,
      paused: this.paused, items, recent: await this.recent(),
    };
    for (const l of this.listeners) l(s);
  }
}
