import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, type CapturePayload } from './db';
import { backoffMs, classify, UploadQueue } from './sync';
import { getKey, lock, unlock } from './vault';

const who = { userId: 'u1', companyId: 'c1' };
const other = { userId: 'u2', companyId: 'c1' };
// 32-byte keys as the server sends them (base64url)
const KEY1 = Buffer.alloc(32, 1).toString('base64url'), KEY2 = Buffer.alloc(32, 2).toString('base64url');

const item = (id: string) => ({ id, kind: 'photo' as const, projectId: 'p1', createdAt: new Date(Date.now() + id.charCodeAt(0)).toISOString(), bytes: 10 });
const payload = (id: string): CapturePayload => ({
  meta: { caption: 'Secret caption ' + id, tag: 'Framing', sha256: 'x'.repeat(64) },
  original: new Blob(['ORIGINAL-' + id], { type: 'image/jpeg' }), preview: new Blob(['p'], { type: 'image/jpeg' }), thumb: new Blob(['t-' + id], { type: 'image/jpeg' }),
});

function harness(responses: number[]) {
  let clock = 1_000_000, online = true;
  const calls: string[] = [];
  const got: Record<string, CapturePayload> = {};
  const q = new UploadQueue(async (it, p) => { calls.push(it.id); got[it.id] = p; const s = responses.shift() ?? 201; if (s === -1) throw new Error('net'); return { status: s }; },
    () => clock, () => online);
  return { q, calls, got, advance: (ms: number) => { clock += ms; }, setOnline: (v: boolean) => { online = v; } };
}
const remaining = async () => (await (await db()).getAll('outbox')).map((x) => `${x.id}:${x.status}:${x.attempts}`);
async function signIn(q: UploadQueue, w: typeof who, key: string, id = 'k1', previous: { id: string; key: string }[] = []) {
  const r = await unlock(w.userId, w.companyId, { id, key, previous }); q.setSession(w); return r;
}

beforeEach(async () => { const d = await db(); await d.clear('outbox'); await d.clear('recent'); await lock(); });

describe('server answers', () => {
  it('classifies outcomes', () => {
    expect([200, 201].map(classify)).toEqual(['done', 'done']);
    expect([0, 422, 429, 500, 503].map(classify)).toEqual(['retry', 'retry', 'retry', 'retry', 'retry']);
    expect(classify(401)).toBe('auth');
    expect([403, 404, 409, 413, 415].map(classify)).toEqual(['fail', 'fail', 'fail', 'fail', 'fail']);
    expect(backoffMs(1)).toBe(2000);
    expect(backoffMs(20)).toBe(300000);
  });
});

describe('upload queue', () => {
  it('holds photos while offline and sends them when the connection returns', async () => {
    const h = harness([]);
    h.setOnline(false);
    await signIn(h.q, who, KEY1);
    await h.q.enqueue(item('a'), payload('a'));
    await h.q.enqueue(item('b'), payload('b'));
    await h.q.kick();
    expect(h.calls).toEqual([]);
    expect(await remaining()).toHaveLength(2);
    h.setOnline(true);
    await h.q.kick();
    expect(h.calls).toEqual(['a', 'b']);
    expect(await remaining()).toEqual([]);
  });

  it('retries transient failures with the same id and backs off', async () => {
    const h = harness([503, -1, 201]);
    await signIn(h.q, who, KEY1);
    await h.q.enqueue(item('a'), payload('a'));
    await h.q.kick();
    expect(await remaining()).toEqual(['a:queued:1']);
    await h.q.kick();                      // not due yet: no new attempt
    expect(h.calls).toEqual(['a']);
    h.advance(backoffMs(1));
    await h.q.kick();                      // network error
    expect(await remaining()).toEqual(['a:queued:2']);
    h.advance(backoffMs(2));
    await h.q.kick();
    expect(h.calls).toEqual(['a', 'a', 'a']); // same id every time: the server dedupes
    expect(await remaining()).toEqual([]);
  });

  it('parks refused uploads for a person to retry or discard, without blocking others', async () => {
    const h = harness([409, 201, 201]);
    await signIn(h.q, who, KEY1);
    await h.q.enqueue(item('a'), payload('a'));
    await h.q.enqueue(item('b'), payload('b'));
    await h.q.kick();
    expect(await remaining()).toEqual(['a:failed:1']);
    await h.q.retry('a');
    await h.q.kick();
    expect(await remaining()).toEqual([]);
  });

  it('pauses when signed out and resumes after sign-in', async () => {
    const h = harness([401, 201]);
    await signIn(h.q, who, KEY1);
    await h.q.enqueue(item('a'), payload('a'));
    await h.q.kick();
    expect(await remaining()).toEqual(['a:queued:0']);
    await signIn(h.q, who, KEY1);
    await h.q.kick();
    expect(await remaining()).toEqual([]);
  });

  it('only lists and sends the signed-in person\'s captures', async () => {
    const h = harness([]);
    h.setOnline(false);
    await signIn(h.q, other, KEY2);
    await h.q.enqueue(item('theirs'), payload('theirs'));
    await signIn(h.q, who, KEY1);
    await h.q.enqueue(item('mine'), payload('mine'));
    expect((await h.q.list()).map((x) => x.id)).toEqual(['mine']);
    expect(await h.q.thumb('theirs')).toBeNull();
    h.setOnline(true);
    await h.q.kick();
    expect(h.calls).toEqual(['mine']);
    expect(await remaining()).toEqual(['theirs:queued:0']);
  });

  it('keeps captures encrypted on the device and unreadable after sign-out', async () => {
    const h = harness([]);
    h.setOnline(false);
    await signIn(h.q, who, KEY1);
    await h.q.enqueue(item('a'), payload('a'));
    const stored = (await (await db()).get('outbox', 'a'))!;
    const text = new TextDecoder('latin1').decode(new Uint8Array(stored.sealed.data));
    expect(text).not.toContain('ORIGINAL-a');
    expect(text).not.toContain('Secret caption');
    expect(JSON.stringify(stored)).not.toContain('Secret caption');

    // Sign out, then someone else signs in on the same phone.
    await lock(who.userId, who.companyId); h.q.setSession(null);
    await signIn(h.q, other, KEY2);
    expect(await getKey(who.userId, who.companyId)).toBeNull();
    expect(await h.q.list()).toEqual([]);
    h.setOnline(true); await h.q.kick();
    expect(h.calls).toEqual([]);                 // never sent under someone else's account

    // The owner signs back in: their capture unlocks and uploads intact.
    await signIn(h.q, who, KEY1);
    expect(await getKey(other.userId, other.companyId)).toBeNull(); // the other person's key is gone
    await h.q.kick();
    expect(h.calls).toEqual(['a']);
    expect(await h.got.a!.original.text()).toBe('ORIGINAL-a');
    expect(h.got.a!.meta.caption).toBe('Secret caption a');
  });

  it('records uploaded captures so people can see they arrived', async () => {
    const h = harness([]);
    await signIn(h.q, who, KEY1);
    await h.q.enqueue(item('a'), payload('a'));
    await h.q.kick();
    expect((await h.q.recent()).map((r) => r.id)).toEqual(['a']);
    await signIn(h.q, other, KEY2);
    expect(await h.q.recent()).toEqual([]);
  });

  it('re-queues an upload that was cut off when the app closed', async () => {
    const h0 = harness([]);
    h0.setOnline(false);
    await signIn(h0.q, who, KEY1);
    await h0.q.enqueue(item('a'), payload('a'));
    const d = await db();
    await d.put('outbox', { ...(await d.get('outbox', 'a'))!, status: 'uploading' });
    const h = harness([]);
    await signIn(h.q, who, KEY1);
    await new Promise((r) => setTimeout(r, 20));
    await h.q.kick();
    expect(h.calls).toEqual(['a']);
  });
});

describe('device key rotation and recovery', () => {
  const KEY3 = Buffer.alloc(32, 3).toString('base64url');
  const sealedWith = async (id: string) => (await (await db()).get('outbox', id))!.sealed.keyId;

  it('re-seals waiting captures with the new key at the next sign-in, then uploads them', async () => {
    const h = harness([]);
    h.setOnline(false);
    await signIn(h.q, who, KEY1, 'k1');
    await h.q.enqueue(item('a'), payload('a'));
    expect(await sealedWith('a')).toBe('k1');
    // The server secret is rotated: k2 is current, k1 is still accepted.
    const r = await signIn(h.q, who, KEY3, 'k2', [{ id: 'k1', key: KEY1 }]);
    expect(r).toEqual({ resealed: 1, stranded: 0 });
    expect(await sealedWith('a')).toBe('k2');
    // Even once k1 is retired, the capture still opens and uploads intact.
    await signIn(h.q, who, KEY3, 'k2');
    h.setOnline(true); await h.q.kick();
    expect(h.calls).toEqual(['a']);
    expect(h.got.a!.meta.caption).toBe('Secret caption a');
  });

  it('a capture whose key was retired before re-sealing is shown as failed with an explanation, and recovers if the key is restored', async () => {
    const h = harness([]);
    h.setOnline(false);
    await signIn(h.q, who, KEY1, 'k1');
    await h.q.enqueue(item('b'), payload('b'));
    // Retired too early: the phone never signed in during the overlap.
    const r = await signIn(h.q, who, KEY3, 'k2');
    expect(r.stranded).toBe(1);
    h.setOnline(true); await h.q.kick();
    expect(h.calls).toEqual([]);
    const it1 = (await (await db()).get('outbox', 'b'))!;
    expect(it1.status).toBe('failed');
    expect(it1.lastError).toMatch(/retired/);
    // Recovery: the owner puts k1 back as a previous key; the next sign-in revives the capture.
    await signIn(h.q, who, KEY3, 'k2', [{ id: 'k1', key: KEY1 }]);
    await h.q.kick();
    expect(h.calls).toEqual(['b']);
    expect(await remaining()).toEqual([]);
  });

  it('captures saved before key ids existed are treated as k1', async () => {
    const h = harness([]);
    h.setOnline(false);
    await signIn(h.q, who, KEY1, 'k1');
    await h.q.enqueue(item('c'), payload('c'));
    const d = await db(); const it = (await d.get('outbox', 'c'))!;
    const { keyId: _drop, ...legacy } = it.sealed; await d.put('outbox', { ...it, sealed: legacy });
    h.setOnline(true); await h.q.kick();
    expect(h.calls).toEqual(['c']);
  });

  it('signing out removes current and previous keys', async () => {
    const h = harness([]);
    await signIn(h.q, who, KEY3, 'k2', [{ id: 'k1', key: KEY1 }]);
    expect((await (await db()).getAllKeys('keys')).length).toBe(2);
    await lock(who.userId, who.companyId);
    expect((await (await db()).getAllKeys('keys')).length).toBe(0);
    expect(await getKey(who.userId, who.companyId)).toBeNull();
  });
});
