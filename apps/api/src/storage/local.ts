import { createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import type { ObjectStore } from './index.js';

/** Development store: files on local disk, served by the API through HMAC-signed, expiring URLs. */
export class LocalStore implements ObjectStore {
  constructor(private dir: string, private secret: string) {}

  private path(key: string) {
    if (!/^[a-zA-Z0-9/_.-]+$/.test(key) || key.includes('..')) throw new Error('invalid storage key');
    const p = resolve(this.dir, key);
    if (!p.startsWith(resolve(this.dir) + sep)) throw new Error('invalid storage key');
    return p;
  }

  async put(key: string, body: Buffer, contentType: string) {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.tmp`;
    await writeFile(tmp, body);
    await writeFile(`${p}.type`, contentType);
    await rename(tmp, p); // atomic: readers never see a half-written file
  }

  async get(key: string) {
    const p = this.path(key);
    try {
      const s = await stat(p);
      const contentType = (await readFile(`${p}.type`, 'utf8').catch(() => 'application/octet-stream')).trim();
      return { body: createReadStream(p), contentType, bytes: s.size };
    } catch {
      return null;
    }
  }

  private sign(key: string, expires: string) {
    return createHmac('sha256', this.secret).update(`${key}\n${expires}`).digest('base64url');
  }

  async signedUrl(key: string, ttlSeconds: number, opts?: { downloadName?: string }) {
    // Round expiry up to the minute so the same file keeps the same URL briefly (browser cache works).
    const expires = String(Math.ceil((Date.now() / 1000 + ttlSeconds) / 60) * 60);
    const dl = opts?.downloadName ? `&dl=${encodeURIComponent(opts.downloadName)}` : '';
    return `/files/${key}?e=${expires}&s=${this.sign(key, expires)}${dl}`;
  }

  verifySignature(key: string, expires: string, sig: string) {
    if (!/^\d+$/.test(expires) || Number(expires) < Date.now() / 1000) return false;
    const want = Buffer.from(this.sign(key, expires));
    const got = Buffer.from(sig);
    return want.length === got.length && timingSafeEqual(want, got);
  }
}
