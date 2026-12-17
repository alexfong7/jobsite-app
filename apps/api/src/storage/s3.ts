import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Readable } from 'node:stream';
import type { ObjectStore } from './index.js';

/**
 * Any S3-compatible service. Not exercised in milestone 2 (no vendor accounts approved);
 * kept here so moving off local disk is configuration only.
 */
export class S3Store implements ObjectStore {
  private s3: S3Client;
  constructor(private cfg: { endpoint?: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string }) {
    this.s3 = new S3Client({
      region: cfg.region,
      endpoint: cfg.endpoint,
      forcePathStyle: Boolean(cfg.endpoint),
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    });
  }

  async put(key: string, body: Buffer, contentType: string, sha256Hex: string) {
    await this.s3.send(new PutObjectCommand({
      Bucket: this.cfg.bucket, Key: key, Body: body, ContentType: contentType,
      ChecksumSHA256: Buffer.from(sha256Hex, 'hex').toString('base64'), // provider verifies integrity too
    }));
  }

  async get(key: string) {
    try {
      const r = await this.s3.send(new GetObjectCommand({ Bucket: this.cfg.bucket, Key: key }));
      return { body: r.Body as Readable, contentType: r.ContentType || 'application/octet-stream', bytes: r.ContentLength || 0 };
    } catch {
      return null;
    }
  }

  signedUrl(key: string, ttlSeconds: number, opts?: { downloadName?: string }) {
    const disposition = opts?.downloadName ? `attachment; filename="${opts.downloadName.replace(/[^\w .()-]+/g, '_')}"` : undefined;
    return getSignedUrl(this.s3, new GetObjectCommand({ Bucket: this.cfg.bucket, Key: key, ResponseContentDisposition: disposition }), { expiresIn: ttlSeconds });
  }
}
