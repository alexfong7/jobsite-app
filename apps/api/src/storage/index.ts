import type { Readable } from 'node:stream';
import type { Config } from '../config.js';
import { LocalStore } from './local.js';
import { S3Store } from './s3.js';

/**
 * The one seam between the app and file storage. Local disk for development; any
 * S3-compatible service (Cloudflare R2, AWS S3, Backblaze B2, MinIO) for hosted use.
 * Swapping providers is configuration, not code.
 */
export interface ObjectStore {
  put(key: string, body: Buffer, contentType: string, sha256Hex: string): Promise<void>;
  get(key: string): Promise<{ body: Readable; contentType: string; bytes: number } | null>;
  /** Short-lived URL a browser can load without further auth. */
  signedUrl(key: string, ttlSeconds: number, opts?: { downloadName?: string }): Promise<string>;
  /** Present only for stores the API serves itself (local driver). */
  verifySignature?(key: string, expires: string, sig: string): boolean;
}

export function createStore(cfg: Config): ObjectStore {
  return cfg.storage.driver === 's3' ? new S3Store(cfg.storage) : new LocalStore(cfg.storage.dir, cfg.fileSigningSecret);
}

/**
 * Keys are derived from ids, so a retried upload overwrites the same object instead of
 * duplicating it. Original, preview (_p) and thumbnail (_t) sit side by side.
 */
export const photoKeys = (companyId: string, projectId: string, photoId: string, ext: string, previewExt = ext, thumbExt = previewExt) => ({
  image: `c/${companyId}/p/${projectId}/${photoId}.${ext}`,
  preview: `c/${companyId}/p/${projectId}/${photoId}_p.${previewExt}`,
  thumb: `c/${companyId}/p/${projectId}/${photoId}_t.${thumbExt}`,
});
export const receiptKeys = (companyId: string, id: string, ext: string, previewExt: string, thumbExt: string) => ({
  image: `c/${companyId}/r/${id}.${ext}`,
  preview: `c/${companyId}/r/${id}_p.${previewExt}`,
  thumb: `c/${companyId}/r/${id}_t.${thumbExt}`,
});
export const documentKey = (companyId: string, projectId: string, id: string, ext: string) => `c/${companyId}/p/${projectId}/d/${id}.${ext}`;
export const invoiceFileKey = (companyId: string, id: string, ext: string) => `c/${companyId}/i/${id}.${ext}`;
