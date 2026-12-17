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
 * - Signing out deletes the key. Signing in as someone else deletes every other key. Captures
 *   left behind stay on the device, unreadable, until their owner signs in again and they upload.
 */
export interface Sealed { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }

const keyId = (userId: string, companyId: string) => `${userId}:${companyId}`;

function fromB64url(s: string) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

/** Store this person's key (from /api/me) and remove everyone else's. */
export async function unlock(userId: string, companyId: string, deviceKey: string) {
  const raw = fromB64url(deviceKey);
  if (raw.length !== 32) throw new Error('Bad device key');
  const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  const d = await db();
  const tx = d.transaction('keys', 'readwrite');
  for (const k of await tx.store.getAllKeys()) if (k !== keyId(userId, companyId)) await tx.store.delete(k);
  await tx.store.put({ id: keyId(userId, companyId), key });
  await tx.done;
}

/** Forget a person's key on this device (sign-out). Their waiting captures become unreadable here. */
export async function lock(userId?: string, companyId?: string) {
  const d = await db();
  if (userId && companyId) await d.delete('keys', keyId(userId, companyId));
  else await d.clear('keys');
}

export async function getKey(userId: string, companyId: string): Promise<CryptoKey | null> {
  return (await (await db()).get('keys', keyId(userId, companyId)))?.key ?? null;
}

/*
 * Layout before encryption: 4-byte header length, JSON header (meta + part sizes and types),
 * then the three pictures back to back.
 */
export async function seal(key: CryptoKey, p: CapturePayload): Promise<Sealed> {
  const parts = [p.original, p.preview, p.thumb];
  const header = new TextEncoder().encode(JSON.stringify({ meta: p.meta, parts: parts.map((b) => ({ size: b.size, type: b.type })) }));
  const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, header.length);
  const plain = await new Blob([len, header, ...parts]).arrayBuffer();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv, data: await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain) };
}

export async function unseal(key: CryptoKey, s: Sealed): Promise<CapturePayload> {
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: s.iv }, key, s.data));
  const hlen = new DataView(plain.buffer).getUint32(0);
  const header = JSON.parse(new TextDecoder().decode(plain.subarray(4, 4 + hlen))) as { meta: Record<string, unknown>; parts: { size: number; type: string }[] };
  let at = 4 + hlen;
  const [original, preview, thumb] = header.parts.map((p) => { const b = new Blob([plain.slice(at, at + p.size)], { type: p.type }); at += p.size; return b; });
  return { meta: header.meta, original: original!, preview: preview!, thumb: thumb! };
}
