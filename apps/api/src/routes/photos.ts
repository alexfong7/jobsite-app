import type { FastifyInstance } from 'fastify';
import { photoMetaSchema, photoUpdateSchema, PHOTO_TAGS } from '@jobsite/shared';
import type { Photo } from '@jobsite/shared';
import { z } from 'zod';
import type { Db, Tx } from '../db/pool.js';
import { withTx } from '../db/pool.js';
import { checkStorageAlerts } from '../lib/plan.js';
import { conflict, forbidden, HttpError, notFound, parse, requirePerm, uuidParam } from '../lib/http.js';
import type { ObjectStore } from '../storage/index.js';
import { photoKeys } from '../storage/index.js';
import { MB, isWebImage, readUpload, sha256Hex, sniffFile } from '../lib/upload.js';
import { visibleProject } from './projects.js';

export const URL_TTL = 15 * 60;
export const MAX_ORIGINAL_BYTES = 25 * MB;
const MAX_PREVIEW_BYTES = 5 * MB;
const MAX_THUMB_BYTES = 1 * MB;
const RESTORE_DAYS = 30;

async function toPhoto(store: ObjectStore, r: Record<string, any>): Promise<Photo> {
  const ext = String(r.storage_key).split('.').pop();
  return {
    id: r.id, projectId: r.project_id, caption: r.caption, tag: r.tag,
    takenAt: r.taken_at ? r.taken_at.toISOString() : null, createdAt: r.created_at.toISOString(),
    createdBy: { id: r.created_by, name: r.creator_name }, width: r.width, height: r.height, bytes: Number(r.bytes), sha256: r.sha256,
    url: await store.signedUrl(r.preview_key ?? r.storage_key, URL_TTL), thumbUrl: await store.signedUrl(r.thumb_key, URL_TTL),
    originalUrl: await store.signedUrl(r.storage_key, URL_TTL, { downloadName: `photo-${String(r.id).slice(0, 8)}.${ext}` }),
    originalType: r.content_type,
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
      await visibleProject(tx, a, pid);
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
  app.put('/api/projects/:pid/photos/:id', { bodyLimit: MAX_ORIGINAL_BYTES + MAX_PREVIEW_BYTES + MAX_THUMB_BYTES + 64 * 1024 }, async (req, reply) => {
    const a = requirePerm(req, 'photo.add');
    const pid = uuidParam((req.params as any).pid);
    const id = uuidParam((req.params as any).id);
    const { meta: metaRaw, files } = await readUpload(req, { image: MAX_ORIGINAL_BYTES, preview: MAX_PREVIEW_BYTES, thumb: MAX_THUMB_BYTES });
    const meta = parse(photoMetaSchema, metaRaw);
    const image = files.image, thumb = files.thumb;
    if (!image || !thumb) throw new HttpError(400, 'Both image and thumb are required', 'bad_upload');
    // The original is kept exactly as sent. Older clients sent no preview: the image is then its own preview.
    const preview = files.preview ?? image;
    const kind = sniffFile(image), pkind = sniffFile(preview), tkind = sniffFile(thumb);
    if (!kind || kind.kind !== 'image' || !isWebImage(pkind) || !isWebImage(tkind)) throw new HttpError(415, 'Only JPEG, PNG, WebP or HEIC photos are accepted', 'bad_type');
    const digest = sha256Hex(image);
    if (digest !== meta.sha256) throw new HttpError(422, 'Upload was corrupted in transit. It will retry.', 'checksum_mismatch');

    // Already uploaded? Same bytes means a retry: answer with the existing photo.
    const prior = await withTx(db, a, async (tx) => {
      const r = (await tx.query(`${SELECT} WHERE ph.id = $1`, [id])).rows[0];
      if (r) {
        if (r.sha256 !== digest || r.project_id !== pid) throw conflict('A different photo already uses this id', 'id_conflict');
        return r;
      }
      const p = await visibleProject(tx, a, pid);
      if (p.status === 'archived') throw conflict('This project is archived. Restore it to add photos.', 'archived');
      return null;
    });
    if (prior) { reply.status(200); return { photo: await toPhoto(store, prior), duplicate: true }; }

    const keys = photoKeys(a.companyId, pid, id, kind.ext, pkind!.ext, tkind!.ext);
    await store.put(keys.image, image, kind.type, digest);
    const hasPreview = files.preview !== undefined;
    if (hasPreview) await store.put(keys.preview, preview, pkind!.type, sha256Hex(preview));
    await store.put(keys.thumb, thumb, tkind!.type, sha256Hex(thumb));

    const row = await withTx(db, a, async (tx) => {
      const ins = await tx.query(
        `INSERT INTO photos(id, company_id, project_id, created_by, caption, tag, taken_at, storage_key, preview_key, thumb_key, content_type, bytes, sha256, width, height)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT (id) DO NOTHING`,
        [id, a.companyId, pid, a.userId, meta.caption, meta.tag, meta.takenAt ?? null, keys.image, hasPreview ? keys.preview : null, keys.thumb, kind.type, image.length, digest, meta.width ?? null, meta.height ?? null]);
      const r = (await tx.query(`${SELECT} WHERE ph.id = $1`, [id])).rows[0];
      if (!r || r.sha256 !== digest) throw conflict('A different photo already uses this id', 'id_conflict');
      await checkStorageAlerts(tx);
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
      if (r.created_by !== a.userId && !a.perms.has('photo.edit.any')) throw forbidden('You can only edit your own photos');
      await tx.query(`UPDATE photos SET caption = coalesce($1, caption), tag = coalesce($2, tag) WHERE id = $3`, [b.caption ?? null, b.tag ?? null, id]);
      return { photo: await toPhoto(store, await loadPhoto(tx, id)) };
    });
  });

  app.delete('/api/photos/:id', async (req) => {
    const a = requirePerm(req, 'photo.delete.own');
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      const r = await loadPhoto(tx, id);
      if (r.created_by !== a.userId && !a.perms.has('photo.delete.any')) throw forbidden('You can only remove your own photos');
      await tx.query('UPDATE photos SET deleted_at = now() WHERE id = $1', [id]);
      await checkStorageAlerts(tx);
      return { ok: true, restorableUntil: new Date(Date.now() + RESTORE_DAYS * 864e5).toISOString() };
    });
  });

  app.post('/api/photos/:id/restore', async (req) => {
    const a = requirePerm(req, 'photo.delete.own');
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      const r = await loadPhoto(tx, id, true);
      if (r.created_by !== a.userId && !a.perms.has('photo.delete.any')) throw forbidden();
      if (r.deleted_at && Date.now() - r.deleted_at.getTime() > RESTORE_DAYS * 864e5) throw conflict('This photo was removed more than 30 days ago', 'expired');
      await tx.query('UPDATE photos SET deleted_at = NULL WHERE id = $1 AND deleted_at IS NOT NULL', [id]);
      await checkStorageAlerts(tx);
      return { photo: await toPhoto(store, await loadPhoto(tx, id)) };
    });
  });
}
