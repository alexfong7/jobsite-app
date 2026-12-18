import { createHash } from 'node:crypto';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Readable } from 'node:stream';
import type { ObjectStore } from './index.js';

export interface S3Options {
  endpoint?: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string;
  checksum: 'md5' | 'sha256';
}

/** Signed URLs are issued in fixed windows so the same file keeps the same URL for a while and the browser can cache it. */
const SIGN_WINDOW_S = 600;

/**
 * Any S3-compatible service: Backblaze B2 for staging, or AWS S3 / Cloudflare R2 / MinIO.
 * Moving providers is configuration (endpoint, region, bucket, keys), not code.
 */
export class S3Store implements ObjectStore {
  readonly s3: S3Client;
  constructor(readonly cfg: S3Options) {
    this.s3 = new S3Client({
      region: cfg.region,
      endpoint: cfg.endpoint,
      forcePathStyle: Boolean(cfg.endpoint),
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
      // B2 rejects the SDK's newer default checksum headers; we send exactly one integrity header ourselves.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  /** Origin browsers load signed file URLs from (for the Content-Security-Policy). */
  static origin(cfg: Pick<S3Options, 'endpoint' | 'region' | 'bucket'>) {
    if (cfg.endpoint) return new URL(cfg.endpoint).origin;
    return `https://${cfg.bucket}.s3.${cfg.region}.amazonaws.com`;
  }

  async put(key: string, body: Buffer, contentType: string, sha256Hex: string) {
    // The provider refuses the upload if the bytes it received do not match.
    const integrity = this.cfg.checksum === 'sha256'
      ? { ChecksumSHA256: Buffer.from(sha256Hex, 'hex').toString('base64') }
      : { ContentMD5: createHash('md5').update(body).digest('base64') };
    await this.s3.send(new PutObjectCommand({ Bucket: this.cfg.bucket, Key: key, Body: body, ContentType: contentType, ...integrity }));
  }

  async get(key: string) {
    try {
      const r = await this.s3.send(new GetObjectCommand({ Bucket: this.cfg.bucket, Key: key }));
      return { body: r.Body as Readable, contentType: r.ContentType || 'application/octet-stream', bytes: r.ContentLength || 0 };
    } catch (e) {
      // Only a missing object is "not found". Outages and permission errors must surface, not look like missing files.
      if (isNotFound(e)) return null;
      throw e;
    }
  }

  async exists(key: string) {
    try { await this.s3.send(new HeadObjectCommand({ Bucket: this.cfg.bucket, Key: key })); return true; } catch (e) { if (isNotFound(e)) return false; throw e; }
  }

  /** Used only by the storage self-test to clean up its own probe object. */
  async remove(key: string) {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.cfg.bucket, Key: key }));
  }

  signedUrl(key: string, ttlSeconds: number, opts?: { downloadName?: string }) {
    const disposition = opts?.downloadName ? `attachment; filename="${opts.downloadName.replace(/[^\w .()-]+/g, '_')}"` : undefined;
    const windowStart = Math.floor(Date.now() / 1000 / SIGN_WINDOW_S) * SIGN_WINDOW_S * 1000;
    // Valid for at least ttlSeconds from now, at most ttlSeconds + one window.
    return getSignedUrl(this.s3, new GetObjectCommand({ Bucket: this.cfg.bucket, Key: key, ResponseContentDisposition: disposition }), {
      expiresIn: ttlSeconds + SIGN_WINDOW_S, signingDate: new Date(windowStart),
    });
  }
}

function isNotFound(e: unknown) {
  const err = e as { name?: string; $metadata?: { httpStatusCode?: number } };
  return err?.name === 'NoSuchKey' || err?.name === 'NotFound' || err?.$metadata?.httpStatusCode === 404;
}
