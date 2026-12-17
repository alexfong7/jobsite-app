import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { photoMetaSchema, photoUpdateSchema, PHOTO_TAGS } from '@jobsite/shared';
import type { Photo } from '@jobsite/shared';
import { can } from '@jobsite/shared';
import { z } from 'zod';
import type { Db, Tx } from '../db/pool.js';
import { withTx } from '../db/pool.js';
import { conflict, forbidden, HttpError, notFound, parse, requirePerm, uuidParam } from '../lib/http.js';
import type { ObjectStore } from '../storage/index.js';
import { photoKeys } from '../storage/index.js';
import { getProject } from './projects.js';

const URL_TTL = 15 * 60;
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_THUMB_BYTES = 1024 * 1024;
const RESTORE_DAYS = 30;

/** Trust the bytes, not the declared type. */
export function sniffImage(b: Buffer): { type: string; ext: string } | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: 'image/jpeg', ext: 'jpg' };
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { type: 'image/png', ext: 'png' };
  if (b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return { type: 'image/webp', ext: 'webp' };
  return null;
}

async function toPhoto(store: ObjectStore, r: Record<string, any>): Promise<Photo> {
  return {
    id: r.id, projectId: r.project_id, caption: r.caption, tag: r.tag,
    takenAt: r.taken_at ? r.taken_at.toISOString() : null, createdAt: r.created_at.toISOString(),
    createdBy: { id: r.created_by, name: r.creator_name }, width: r.width, height: r.height, bytes: Number(r.bytes), sha256: r.sha256,
    url: await store.signedUrl(r.storage_key, URL_TTL), thumbUrl: await store.signedUrl(r.thumb_key, URL_TTL),
  };
}
const SELECT = `SELECT ph.*, u.name AS creator_name FROM photos ph JOIN users u ON u.id = ph.created_by`;

async function loadPhoto(tx: Tx, id: string, includeDeleted = false) {
  const r = (await tx.query(`${SELECT} WHERE ph.id = $1 ${includeDeleted ? '' : 'AND ph.deleted_at IS NULL'}`, [id])).rows[0];
  if (!r) throw notFound('Photo not found');
  return r;
}

export function photoRoutes(app: FastifyInstance, db: Db, store: ObjectStore) {
  app.get('/api/projects/:pid/photos', async (req) => {
    const a = requirePerm(req, 'photo.view');
    const pid = uuidParam((req.params as any).pid);
    const q = parse(z.object({
      q: z.string().max(100).optional(), tag: z.enum(PHOTO_TAGS).optional(),
      before: z.iso.datetime({ offset: true }).optional(), limit: z.coerce.number().int().min(1).max(200).default(60),
    }), req.query);
    return withTx(db, a, async (tx) => {
      const p = await getProject(tx, pid);
      if (a.role === 'field' && p.status === 'archived') throw notFound('Project not found');
      const where = ['ph.project_id = $1', 'ph.deleted_at IS NULL'], args: unknown[] = [pid];
      if (q.tag) { args.push(q.tag); where.push(`ph.tag = $${args.length}`); }
      if (q.q) {
        args.push(q.q); const i = args.length;
        args.push(`%${q.q.replace(/[%_\\]/g, (c) => '\\' + c)}%`);
        where.push(`(to_tsvector('english', ph.caption || ' ' || ph.tag) @@ plainto_tsquery('english', $${i}) OR ph.caption ILIKE $${args.length} OR u.name ILIKE $${args.length})`);
      }
      if (q.before) { args.push(q.before); where.push(`ph.created_at < $${args.length}`); }
      args.push(q.limit + 1);
      const rows = (await tx.query(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY ph.created_at DESC LIMIT $${args.length}`, args)).rows;
      const more = rows.length > q.limit;
      const page = rows.slice(0, q.limit);
      return { photos: await Promise.all(page.map((r) => toPhoto(store, r))), nextBefore: more ? page[page.length - 1]!.created_at.toISOString() : null };
    });
  });

  /**
   * Upload one photo. Idempotent on the client-generated id: the phone may retry the same
   * upload any number of times (lost signal, app closed mid-send) and only one photo results.
   * Body: multipart with a "meta" JSON field, an "image" file and a "thumb" file.
   */
  app.put('/api/projects/:pid/photos/:id', { bodyLimit: MAX_IMAGE_BYTES + MAX_THUMB_BYTES + 64 * 1024 }, async (req, reply) => {
    const a = requirePerm(req, 'photo.add');
    const pid = uuidParam((req.params as any).pid);
    const id = uuidParam((req.params as any).id);
    if (!req.isMultipart()) throw new HttpError(415, 'Expected a multipart upload', 'bad_upload');

    let metaRaw: unknown = null; let image: Buffer | null = null; let thumb: Buffer | null = null;
    for await (const part of req.parts({ limits: { fileSize: MAX_IMAGE_BYTES, files: 2, fields: 2 } })) {
      if (part.type === 'field' && part.fieldname === 'meta') metaRaw = JSON.parse(String(part.value));
      else if (part.type === 'file') {
        const buf = await part.toBuffer();
        if (part.file.truncated) throw new HttpError(413, 'Photo is too large', 'too_large');
        if (part.fieldname === 'image') image = buf; else if (part.fieldname === 'thumb') thumb = buf;
      }
    }
    const meta = parse(photoMetaSchema, metaRaw);
    if (!image || !thumb) throw new HttpError(400, 'Both image and thumb are required', 'bad_upload');
    if (thumb.length > MAX_THUMB_BYTES) throw new HttpError(413, 'Thumbnail is too large', 'too_large');
    const kind = sniffImage(image), tkind = sniffImage(thumb);
    if (!kind || !tkind) throw new HttpError(415, 'Only JPEG, PNG or WebP photos are accepted', 'bad_type');
    const digest = createHash('sha256').update(image).digest('hex');
    if (digest !== meta.sha256) throw new HttpError(422, 'Upload was corrupted in transit. It will retry.', 'checksum_mismatch');

    // Already uploaded? Same bytes means a retry: answer with the existing photo.
    const prior = await withTx(db, a, async (tx) => {
      const r = (await tx.query(`${SELECT} WHERE ph.id = $1`, [id])).rows[0];
      if (r) {
        if (r.sha256 !== digest || r.project_id !== pid) throw conflict('A different photo already uses this id', 'id_conflict');
        return r;
      }
      const p = await getProject(tx, pid);
      if (p.status === 'archived') throw conflict('This project is archived. Restore it to add photos.', 'archived');
      return null;
    });
    if (prior) { reply.status(200); return { photo: await toPhoto(store, prior), duplicate: true }; }

    const keys = photoKeys(a.companyId, pid, id, kind.ext);
    await store.put(keys.image, image, kind.type, digest);
    await store.put(keys.thumb, thumb, tkind.type, createHash('sha256').update(thumb).digest('hex'));

    const row = await withTx(db, a, async (tx) => {
      const ins = await tx.query(
        `INSERT INTO photos(id, company_id, project_id, created_by, caption, tag, taken_at, storage_key, thumb_key, content_type, bytes, sha256, width, height)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT (id) DO NOTHING`,
        [id, a.companyId, pid, a.userId, meta.caption, meta.tag, meta.takenAt ?? null, keys.image, keys.thumb, kind.type, image!.length, digest, meta.width ?? null, meta.height ?? null]);
      const r = (await tx.query(`${SELECT} WHERE ph.id = $1`, [id])).rows[0];
      if (!r || r.sha256 !== digest) throw conflict('A different photo already uses this id', 'id_conflict');
      return { r, created: ins.rowCount === 1 };
    });
    reply.status(row.created ? 201 : 200);
    return { photo: await toPhoto(store, row.r), duplicate: !row.created };
  });

  app.patch('/api/photos/:id', async (req) => {
    const a = requirePerm(req, 'photo.edit.own');
    const id = uuidParam((req.params as any).id);
    const b = parse(photoUpdateSchema, req.body);
    return withTx(db, a, async (tx) => {
      const r = await loadPhoto(tx, id);
      if (r.created_by !== a.userId && !can(a.role, 'photo.edit.any')) throw forbidden('You can only edit your own photos');
      await tx.query(`UPDATE photos SET caption = coalesce($1, caption), tag = coalesce($2, tag) WHERE id = $3`, [b.caption ?? null, b.tag ?? null, id]);
      return { photo: await toPhoto(store, await loadPhoto(tx, id)) };
    });
  });

  app.delete('/api/photos/:id', async (req) => {
    const a = requirePerm(req, 'photo.delete.own');
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      const r = await loadPhoto(tx, id);
      if (r.created_by !== a.userId && !can(a.role, 'photo.delete.any')) throw forbidden('You can only remove your own photos');
      await tx.query('UPDATE photos SET deleted_at = now() WHERE id = $1', [id]);
      return { ok: true, restorableUntil: new Date(Date.now() + RESTORE_DAYS * 864e5).toISOString() };
    });
  });

  app.post('/api/photos/:id/restore', async (req) => {
    const a = requirePerm(req, 'photo.delete.own');
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      const r = await loadPhoto(tx, id, true);
      if (r.created_by !== a.userId && !can(a.role, 'photo.delete.any')) throw forbidden();
      if (r.deleted_at && Date.now() - r.deleted_at.getTime() > RESTORE_DAYS * 864e5) throw conflict('This photo was removed more than 30 days ago', 'expired');
      await tx.query('UPDATE photos SET deleted_at = NULL WHERE id = $1 AND deleted_at IS NOT NULL', [id]);
      return { photo: await toPhoto(store, await loadPhoto(tx, id)) };
    });
  });

  // Files for the local driver, authorised by an expiring HMAC signature (S3 uses presigned URLs instead).
  app.get('/files/*', async (req, reply) => {
    if (!store.verifySignature) throw notFound();
    const key = (req.params as any)['*'] as string;
    const { e, s } = req.query as { e?: string; s?: string };
    if (!e || !s || !store.verifySignature(key, e, s)) throw new HttpError(403, 'Link expired', 'link_expired');
    const f = await store.get(key);
    if (!f) throw notFound();
    reply.header('content-type', f.contentType).header('content-length', f.bytes)
      .header('cache-control', 'private, max-age=900, immutable').header('x-content-type-options', 'nosniff');
    return reply.send(f.body);
  });
}
