import type { FastifyInstance } from 'fastify';
import { documentMetaSchema, DOC_CATEGORIES } from '@jobsite/shared';
import type { ProjectDocument } from '@jobsite/shared';
import { z } from 'zod';
import type { Db, Tx } from '../db/pool.js';
import { withTx } from '../db/pool.js';
import { checkStorageAlerts } from '../lib/plan.js';
import { conflict, HttpError, notFound, parse, requirePerm, uuidParam } from '../lib/http.js';
import { isWebImage, MB, readUpload, safeFileName, sha256Hex, sniffFile } from '../lib/upload.js';
import type { ObjectStore } from '../storage/index.js';
import { documentKey } from '../storage/index.js';
import { URL_TTL } from './photos.js';
import { visibleProject } from './projects.js';

/** Basic project documentation: plans, permits, contracts and the like, kept per project. */
const MAX_DOC_BYTES = 50 * MB;
const SELECT = `SELECT d.*, u.name AS creator_name FROM documents d JOIN users u ON u.id = d.created_by`;

async function toDoc(store: ObjectStore, r: Record<string, any>): Promise<ProjectDocument> {
  return {
    id: r.id, projectId: r.project_id, title: r.title, category: r.category, fileName: r.file_name,
    contentType: r.content_type, bytes: Number(r.bytes), createdAt: r.created_at.toISOString(),
    createdBy: { id: r.created_by, name: r.creator_name },
    url: await store.signedUrl(r.storage_key, URL_TTL),
    previewUrl: isWebImage({ type: r.content_type, ext: '', kind: 'image' }) ? await store.signedUrl(r.storage_key, URL_TTL) : null,
  };
}

async function load(tx: Tx, id: string, includeDeleted = false) {
  const r = (await tx.query(`${SELECT} WHERE d.id = $1 ${includeDeleted ? '' : 'AND d.deleted_at IS NULL'}`, [id])).rows[0];
  if (!r) throw notFound('Document not found');
  return r;
}

export function documentRoutes(app: FastifyInstance, db: Db, store: ObjectStore) {
  app.get('/api/projects/:pid/documents', async (req) => {
    const a = requirePerm(req, 'doc.view');
    const pid = uuidParam((req.params as any).pid);
    const q = parse(z.object({ category: z.enum(DOC_CATEGORIES).optional() }), req.query);
    return withTx(db, a, async (tx) => {
      await visibleProject(tx, a, pid);
      const args: unknown[] = [pid]; let extra = '';
      if (q.category) { args.push(q.category); extra = ` AND d.category = $2`; }
      const rows = (await tx.query(`${SELECT} WHERE d.project_id = $1 AND d.deleted_at IS NULL${extra} ORDER BY d.category, d.created_at DESC`, args)).rows;
      return { documents: await Promise.all(rows.map((r) => toDoc(store, r))) };
    });
  });

  /** Idempotent on the browser-generated id, like photos. */
  app.put('/api/projects/:pid/documents/:id', { bodyLimit: MAX_DOC_BYTES + 64 * 1024 }, async (req, reply) => {
    const a = requirePerm(req, 'doc.manage');
    const pid = uuidParam((req.params as any).pid);
    const id = uuidParam((req.params as any).id);
    const { meta: raw, files } = await readUpload(req, { file: MAX_DOC_BYTES });
    const meta = parse(documentMetaSchema, raw);
    const file = files.file;
    if (!file) throw new HttpError(400, 'No file', 'bad_upload');
    const kind = sniffFile(file);
    if (!kind) throw new HttpError(415, 'Upload a PDF or an image (JPEG, PNG, WebP, HEIC)', 'bad_type');
    const digest = sha256Hex(file);
    if (digest !== meta.sha256) throw new HttpError(422, 'Upload was corrupted in transit. Please try again.', 'checksum_mismatch');

    const prior = await withTx(db, a, async (tx) => {
      const r = (await tx.query(`${SELECT} WHERE d.id = $1`, [id])).rows[0];
      if (r) { if (r.sha256 !== digest || r.project_id !== pid) throw conflict('A different document already uses this id', 'id_conflict'); return r; }
      const p = await visibleProject(tx, a, pid);
      if (p.status === 'archived') throw conflict('This project is archived. Restore it to add documents.', 'archived');
      return null;
    });
    if (prior) { reply.status(200); return { document: await toDoc(store, prior), duplicate: true }; }

    const key = documentKey(a.companyId, pid, id, kind.ext);
    await store.put(key, file, kind.type, digest);
    return withTx(db, a, async (tx) => {
      const ins = await tx.query(
        `INSERT INTO documents(id, company_id, project_id, title, category, file_name, storage_key, content_type, bytes, sha256, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
        [id, a.companyId, pid, meta.title, meta.category, safeFileName(meta.fileName), key, kind.type, file.length, digest, a.userId]);
      reply.status(ins.rowCount ? 201 : 200);
      await checkStorageAlerts(tx);
      return { document: await toDoc(store, await load(tx, id)) };
    });
  });

  app.patch('/api/documents/:id', async (req) => {
    const a = requirePerm(req, 'doc.manage');
    const id = uuidParam((req.params as any).id);
    const b = parse(z.object({ title: z.string().trim().min(1).max(160).optional(), category: z.enum(DOC_CATEGORIES).optional() }), req.body);
    return withTx(db, a, async (tx) => {
      await load(tx, id);
      await tx.query('UPDATE documents SET title = coalesce($1, title), category = coalesce($2, category) WHERE id = $3', [b.title ?? null, b.category ?? null, id]);
      return { document: await toDoc(store, await load(tx, id)) };
    });
  });

  app.delete('/api/documents/:id', async (req) => {
    const a = requirePerm(req, 'doc.manage');
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      await load(tx, id);
      await tx.query('UPDATE documents SET deleted_at = now() WHERE id = $1', [id]);
      await checkStorageAlerts(tx);
      return { ok: true };
    });
  });

  app.post('/api/documents/:id/restore', async (req) => {
    const a = requirePerm(req, 'doc.manage');
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      await load(tx, id, true);
      await tx.query('UPDATE documents SET deleted_at = NULL WHERE id = $1 AND deleted_at IS NOT NULL', [id]);
      await checkStorageAlerts(tx);
      return { document: await toDoc(store, await load(tx, id)) };
    });
  });
}
