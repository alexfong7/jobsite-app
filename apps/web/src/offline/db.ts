import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

/** A photo captured on this device that the server has not confirmed yet. */
export interface OutboxPhoto {
  id: string;               // client-generated UUID, reused on every retry (server is idempotent on it)
  kind: 'photo';
  companyId: string;
  userId: string;
  projectId: string;
  image: Blob;
  thumb: Blob;
  meta: { caption: string; tag: string; takenAt: string | null; sha256: string; width: number; height: number };
  createdAt: string;
  status: 'queued' | 'uploading' | 'failed';
  attempts: number;
  nextAttemptAt: number;    // epoch ms; backoff after transient errors
  lastError: string | null;
}

interface Schema extends DBSchema {
  outbox: { key: string; value: OutboxPhoto; indexes: { byCreated: string; byProject: string } };
  cache: { key: string; value: { key: string; at: number; data: unknown } };
}

let dbp: Promise<IDBPDatabase<Schema>> | null = null;
export function db() {
  dbp ??= openDB<Schema>('jobsite', 1, {
    upgrade(d) {
      const o = d.createObjectStore('outbox', { keyPath: 'id' });
      o.createIndex('byCreated', 'createdAt');
      o.createIndex('byProject', 'projectId');
      d.createObjectStore('cache', { keyPath: 'key' });
    },
  });
  return dbp;
}

/** Last-known server data, so lists still open with no signal. */
export async function cacheSet(key: string, data: unknown) { await (await db()).put('cache', { key, at: Date.now(), data }); }
export async function cacheGet<T>(key: string): Promise<{ at: number; data: T } | null> {
  const r = await (await db()).get('cache', key);
  return r ? { at: r.at, data: r.data as T } : null;
}
export async function cacheClear() { await (await db()).clear('cache'); }
