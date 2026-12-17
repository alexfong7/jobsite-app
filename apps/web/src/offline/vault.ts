import { db, type CapturePayload } from './db';

/*
 * Locks captures that are waiting to upload, so a shared phone does not expose one person's
 * photos or receipts to the next person who signs in.
 *
 * - The server gives each person a key for their company when they sign in (derived on the
 *   server, so the same person always gets the same key back).
 * - The key is stored on the device as a non-extractable Web Crypto key: page code can use it,
 *   but its bytes cannot be read back out.
 * - Each capture is encrypted with AES-GCM before it is written to the device.
 * - Keys carry the id of the server secret they come from. When the secret is rotated, the next
 *   sign-in re-seals waiting captures with the new key (docs/runbooks/device-key-rotation.md).
 * - Signing out deletes the key. Signing in as someone else deletes every other key. Captures
 *   left behind stay on the device, unreadable, until their owner signs in again and they upload.
 */
/** keyId names the server secret the key came from (absent on captures sealed before rotation existed). */
export interface Sealed { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer; keyId?: string }
export interface DeviceKeySet { id: string; key: string; previous?: { id: string; key: string }[] }

export const LEGACY_KEY_ID = 'k1';
export const RETIRED_KEY_MESSAGE = 'Locked with a security key that has been retired. Ask your company owner; it can be recovered only if that key is restored.';
const owner = (userId: string, companyId: string) => `${userId}:${companyId}`;
const recordId = (userId: string, companyId: string, kid: string) => `${owner(userId, companyId)}:${kid}`;

function fromB64url(s: string) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
async function importKey(b64: string) {
  const raw = fromB64url(b64);
  if (raw.length !== 32) throw new Error('Bad device key');
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/**
 * Store this person's keys (from /api/me) and remove everyone else's, and any of this person's
 * keys the server no longer hands out (retired). Then re-seal this person's waiting captures with
 * the current key, so a later retirement of an old key cannot strand them.
 * Returns how many captures were re-sealed and how many could not be opened.
 */
export async function unlock(userId: string, companyId: string, keys: DeviceKeySet): Promise<{ resealed: number; stranded: number }> {
  const current = { id: keys.id, key: await importKey(keys.key) };
  const previous = await Promise.all((keys.previous ?? []).map(async (k) => ({ id: k.id, key: await importKey(k.key) })));
  const d = await db();
  const tx = d.transaction('keys', 'readwrite');
  const keep = new Set([current, ...previous].map((k) => recordId(userId, companyId, k.id)));
  for (const k of await tx.store.getAllKeys()) if (!keep.has(k)) await tx.store.delete(k);
  await tx.store.put({ id: recordId(userId, companyId, current.id), key: current.key, current: true });
  for (const k of previous) await tx.store.put({ id: recordId(userId, companyId, k.id), key: k.key, current: false });
  await tx.done;

  // Re-seal captures sealed with an older key; mark the ones whose key is gone.
  let resealed = 0, stranded = 0;
  const byId = new Map([current, ...previous].map((k) => [k.id, k.key]));
  for (const it of await d.getAll('outbox')) {
    if (it.userId !== userId || it.companyId !== companyId) continue;
    const kid = it.sealed.keyId ?? LEGACY_KEY_ID;
    if (kid === current.id) continue;
    const old = byId.get(kid);
    if (!old) {
      if (it.lastError !== RETIRED_KEY_MESSAGE) { await d.put('outbox', { ...it, status: 'failed', lastError: RETIRED_KEY_MESSAGE }); }
      stranded++;
      continue;
    }
    try {
      const sealed = await seal(current.key, await unseal(old, it.sealed), current.id);
      // A capture that failed only because its key was missing is ready to upload again.
      const revived = it.lastError === RETIRED_KEY_MESSAGE;
      await d.put('outbox', { ...it, sealed, ...(revived ? { status: 'queued' as const, lastError: null, nextAttemptAt: 0 } : {}) });
      resealed++;
    } catch { stranded++; }
  }
  return { resealed, stranded };
}

/** Forget a person's keys on this device (sign-out). Their waiting captures become unreadable here. */
export async function lock(userId?: string, companyId?: string) {
  const d = await db();
  if (!userId || !companyId) return d.clear('keys');
  const tx = d.transaction('keys', 'readwrite');
  for (const k of await tx.store.getAllKeys()) if (String(k).startsWith(`${owner(userId, companyId)}:`)) await tx.store.delete(k);
  await tx.done;
}

/** The current key (for sealing new captures). */
export async function getKey(userId: string, companyId: string): Promise<{ id: string; key: CryptoKey } | null> {
  for (const r of await (await db()).getAll('keys')) {
    if (r.current && r.id.startsWith(`${owner(userId, companyId)}:`)) return { id: r.id.slice(owner(userId, companyId).length + 1), key: r.key };
  }
  return null;
}

/** The key a particular capture was sealed with, if this device still has it. */
export async function keyFor(userId: string, companyId: string, s: Sealed): Promise<CryptoKey | null> {
  return (await (await db()).get('keys', recordId(userId, companyId, s.keyId ?? LEGACY_KEY_ID)))?.key ?? null;
}

/*
 * Layout before encryption: 4-byte header length, JSON header (meta + part sizes and types),
 * then the three pictures back to back.
 */
export async function seal(key: CryptoKey, p: CapturePayload, keyId: string): Promise<Sealed> {
  const parts = [p.original, p.preview, p.thumb];
  const header = new TextEncoder().encode(JSON.stringify({ meta: p.meta, parts: parts.map((b) => ({ size: b.size, type: b.type })) }));
  const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, header.length);
  const plain = await new Blob([len, header, ...parts]).arrayBuffer();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv, keyId, data: await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain) };
}

export async function unseal(key: CryptoKey, s: Sealed): Promise<CapturePayload> {
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: s.iv }, key, s.data));
  const hlen = new DataView(plain.buffer).getUint32(0);
  const header = JSON.parse(new TextDecoder().decode(plain.subarray(4, 4 + hlen))) as { meta: Record<string, unknown>; parts: { size: number; type: string }[] };
  let at = 4 + hlen;
  const [original, preview, thumb] = header.parts.map((p) => { const b = new Blob([plain.slice(at, at + p.size)], { type: p.type }); at += p.size; return b; });
  return { meta: header.meta, original: original!, preview: preview!, thumb: thumb! };
}
