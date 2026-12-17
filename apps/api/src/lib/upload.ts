import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { HttpError } from './http.js';

export const MB = 1024 * 1024;
export const sha256Hex = (b: Buffer) => createHash('sha256').update(b).digest('hex');

export interface Sniffed { type: string; ext: string; kind: 'image' | 'pdf' }

/** Trust the bytes, not the declared type or file name. */
export function sniffFile(b: Buffer): Sniffed | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: 'image/jpeg', ext: 'jpg', kind: 'image' };
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { type: 'image/png', ext: 'png', kind: 'image' };
  if (b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return { type: 'image/webp', ext: 'webp', kind: 'image' };
  // HEIC/HEIF: an ISO box "ftyp" with an HEIF brand (iPhone camera originals).
  if (b.length > 12 && b.toString('ascii', 4, 8) === 'ftyp' && /^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(b.toString('ascii', 8, 12))) {
    return { type: 'image/heic', ext: 'heic', kind: 'image' };
  }
  if (b.length > 5 && b.toString('ascii', 0, 5) === '%PDF-') return { type: 'application/pdf', ext: 'pdf', kind: 'pdf' };
  return null;
}
/** Formats every browser can show (used for previews and thumbnails). */
export const isWebImage = (s: Sniffed | null) => !!s && ['image/jpeg', 'image/png', 'image/webp'].includes(s.type);

/**
 * Read a multipart body: one JSON "meta" field and named files, each with its own size cap.
 * Anything not expected is refused rather than ignored.
 */
export async function readUpload(req: FastifyRequest, limits: Record<string, number>) {
  if (!req.isMultipart()) throw new HttpError(415, 'Expected a multipart upload', 'bad_upload');
  const max = Math.max(...Object.values(limits));
  let meta: unknown = null;
  const files: Record<string, Buffer> = {};
  try {
    for await (const part of req.parts({ limits: { fileSize: max, files: Object.keys(limits).length, fields: 2 } })) {
      if (part.type === 'field') {
        if (part.fieldname === 'meta') meta = JSON.parse(String(part.value));
        continue;
      }
      const cap = limits[part.fieldname];
      if (cap === undefined) { await part.toBuffer(); throw new HttpError(400, `Unexpected file "${part.fieldname}"`, 'bad_upload'); }
      const buf = await part.toBuffer();
      if (part.file.truncated || buf.length > cap) throw new HttpError(413, 'File is too large', 'too_large');
      if (!buf.length) throw new HttpError(400, 'Empty file', 'bad_upload');
      files[part.fieldname] = buf;
    }
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (e instanceof SyntaxError) throw new HttpError(400, 'Invalid upload details', 'bad_upload');
    const code = (e as { code?: string }).code;
    if (code === 'FST_REQ_FILE_TOO_LARGE') throw new HttpError(413, 'File is too large', 'too_large');
    throw e;
  }
  return { meta, files };
}

/** A filename safe to put in a download header. */
export const safeFileName = (name: string) => name.replace(/[^\w .()-]+/g, '_').replace(/^\.+/, '').slice(0, 120) || 'file';
