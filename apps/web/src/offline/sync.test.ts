import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from './db';
import { backoffMs, classify, UploadQueue } from './sync';

const who = { userId: 'u1', companyId: 'c1' };
const photo = (id: string, over: Partial<{ userId: string; companyId: string }> = {}) => ({
  id, kind: 'photo' as const, ...who, ...over, projectId: 'p1',
  image: new Blob(['img-' + id], { type: 'image/jpeg' }), thumb: new Blob(['t'], { type: 'image/jpeg' }),
  meta: { caption: '', tag: 'Framing', takenAt: null, sha256: 'x'.repeat(64), width: 10, height: 10 },
  createdAt: new Date().toISOString(),
});

function harness(responses: number[]) {
  let clock = 1_000_000, online = true;
  const calls: string[] = [];
  const q = new UploadQueue(async (it) => { calls.push(it.id); const s = responses.shift() ?? 201; if (s === -1) throw new Error('net'); return { status: s }; },
    () => clock, () => online);
  return { q, calls, advance: (ms: number) => { clock += ms; }, setOnline: (v: boolean) => { online = v; } };
}
const remaining = async () => (await (await db()).getAll('outbox')).map((x) => `${x.id}:${x.status}:${x.attempts}`);

beforeEach(async () => { await (await db()).clear('outbox'); });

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
    h.q.setSession(who);
    await h.q.enqueue(photo('a'));
    await h.q.enqueue(photo('b'));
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
    h.q.setSession(who);
    await h.q.enqueue(photo('a'));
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
    h.q.setSession(who);
    await h.q.enqueue(photo('a'));
    await h.q.enqueue(photo('b'));
    await h.q.kick();
    expect(await remaining()).toEqual(['a:failed:1']);
    await h.q.retry('a');
    await h.q.kick();
    expect(await remaining()).toEqual([]);
  });

  it('pauses when signed out and resumes after sign-in', async () => {
    const h = harness([401, 201]);
    h.q.setSession(who);
    await h.q.enqueue(photo('a'));
    await h.q.kick();
    expect(await remaining()).toEqual(['a:queued:0']);
    h.q.setSession(who);
    await h.q.kick();
    expect(await remaining()).toEqual([]);
  });

  it('only sends the signed-in person\'s photos for their current company', async () => {
    const h = harness([]);
    h.q.setSession(who);
    await (await db()).put('outbox', { ...photo('other', { userId: 'u2' }), status: 'queued', attempts: 0, nextAttemptAt: 0, lastError: null });
    await h.q.enqueue(photo('mine'));
    await h.q.kick();
    expect(h.calls).toEqual(['mine']);
    expect(await remaining()).toEqual(['other:queued:0']);
  });

  it('re-queues an upload that was cut off when the app closed', async () => {
    await (await db()).put('outbox', { ...photo('a'), status: 'uploading', attempts: 0, nextAttemptAt: 0, lastError: null });
    const h = harness([]);
    h.q.setSession(who);
    await new Promise((r) => setTimeout(r, 20));
    await h.q.kick();
    expect(h.calls).toEqual(['a']);
  });
});
