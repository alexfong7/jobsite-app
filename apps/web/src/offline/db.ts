import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Sealed } from './vault';

/**
 * A capture (photo or receipt) saved on this device that the server has not confirmed yet.
 * Everything a person captured (pictures, caption, amounts) is inside `sealed`, encrypted with
 * that person's key. Only routing details are readable: who it belongs to and which project.
 */
export interface OutboxItem {
  id: string;               // client-generated UUID, reused on every retry (server is idempotent on it)
  kind: 'photo' | 'receipt';
  companyId: string;
  userId: string;
  projectId: string | null;
  createdAt: string;
  sealed: Sealed;
  bytes: number;            // size of the original, for the uploads list
  status: 'queued' | 'uploading' | 'failed';
  attempts: number;
  nextAttemptAt: number;    // epoch ms; backoff after transient errors
  lastError: string | null;
}

/** What the person captured, before sealing. */
export interface CapturePayload {
  meta: Record<string, unknown>;
  original: Blob;
  preview: Blob;
  thumb: Blob;
}

/** Shown under "Uploaded" so people can see their captures made it. No content is kept. */
export interface RecentUpload { id: string; kind: OutboxItem['kind']; userId: string; companyId: string; projectId: string | null; uploadedAt: number }

interface Schema extends DBSchema {
  outbox: { key: string; value: OutboxItem; indexes: { byCreated: string; byProject: string } };
  cache: { key: string; value: { key: string; at: number; data: unknown } };
  keys: { key: string; value: { id: string; key: CryptoKey; current?: boolean } };
  recent: { key: string; value: RecentUpload; indexes: { byTime: number } };
}

let dbp: Promise<IDBPDatabase<Schema>> | null = null;
export function db() {
  dbp ??= openDB<Schema>('jobsite', 2, {
    upgrade(d, oldVersion) {
      // Version 1 (milestone 2 development builds) stored captures unencrypted. They are dropped
      // rather than kept readable; no pilot data existed in that format.
      if (oldVersion >= 1 && d.objectStoreNames.contains('outbox')) d.deleteObjectStore('outbox');
      const o = d.createObjectStore('outbox', { keyPath: 'id' });
      o.createIndex('byCreated', 'createdAt');
      o.createIndex('byProject', 'projectId');
      if (!d.objectStoreNames.contains('cache')) d.createObjectStore('cache', { keyPath: 'key' });
      d.createObjectStore('keys', { keyPath: 'id' });
      d.createObjectStore('recent', { keyPath: 'id' }).createIndex('byTime', 'uploadedAt');
    },
  });
  return dbp;
}

/** Last-known server data, so lists still open with no signal. Cleared at sign-out and when the person changes. */
export async function cacheSet(key: string, data: unknown) { await (await db()).put('cache', { key, at: Date.now(), data }); }
export async function cacheGet<T>(key: string): Promise<{ at: number; data: T } | null> {
  const r = await (await db()).get('cache', key);
  return r ? { at: r.at, data: r.data as T } : null;
}
export async function cacheClear() { await (await db()).clear('cache'); }
