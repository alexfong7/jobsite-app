import type { FastifyInstance } from 'fastify';
import { receiptMetaSchema, receiptUpdateSchema, RECEIPT_CATEGORIES } from '@jobsite/shared';
import type { Receipt } from '@jobsite/shared';
import { z } from 'zod';
import type { Db, Tx } from '../db/pool.js';
import { withTx } from '../db/pool.js';
import { checkStorageAlerts } from '../lib/plan.js';
import type { AuthedContext } from '../lib/http.js';
import { conflict, forbidden, HttpError, notFound, parse, requireAuth, requirePerm, uuidParam } from '../lib/http.js';
import { isWebImage, MB, readUpload, sha256Hex, sniffFile } from '../lib/upload.js';
import type { ReceiptReader } from '../receipts/reader.js';
import type { ObjectStore } from '../storage/index.js';
import { receiptKeys } from '../storage/index.js';
import { URL_TTL } from './photos.js';
import { visibleProject } from './projects.js';

const RESTORE_DAYS = 30;
const SELECT = `
  SELECT r.*, u.name AS creator_name, rv.name AS reviewer_name, p.name AS project_name
  FROM receipts r JOIN users u ON u.id = r.created_by
  LEFT JOIN users rv ON rv.id = r.reviewed_by LEFT JOIN projects p ON p.id = r.project_id`;

async function toReceipt(store: ObjectStore, r: Record<string, any>): Promise<Receipt> {
  const ext = String(r.storage_key).split('.').pop();
  return {
    id: r.id, projectId: r.project_id, projectName: r.project_name, vendor: r.vendor, receiptDate: r.receipt_date,
    amountCents: r.amount_cents == null ? null : Number(r.amount_cents), taxCents: r.tax_cents == null ? null : Number(r.tax_cents),
    category: r.category, paymentMethod: r.payment_method, notes: r.notes, status: r.status,
    createdAt: r.created_at.toISOString(), createdBy: { id: r.created_by, name: r.creator_name },
    reviewedAt: r.reviewed_at ? r.reviewed_at.toISOString() : null, reviewedBy: r.reviewed_by ? { id: r.reviewed_by, name: r.reviewer_name } : null,
    version: r.version, bytes: Number(r.bytes), originalType: r.content_type,
    url: await store.signedUrl(r.preview_key, URL_TTL), thumbUrl: await store.signedUrl(r.thumb_key, URL_TTL),
    originalUrl: await store.signedUrl(r.storage_key, URL_TTL, { downloadName: `receipt-${String(r.id).slice(0, 8)}.${ext}` }),
  };
}

/** Field staff see only their own receipts; reviewers see everyone's. */
const seesAll = (a: AuthedContext) => a.perms.has('receipt.view.any');
function canSee(a: AuthedContext, r: { created_by: string }) {
  if (seesAll(a)) return true;
  return a.perms.has('receipt.view.own') && r.created_by === a.userId;
}
/** Before review, the person who took it may fix it; reviewers may always edit. */
const canEdit = (a: AuthedContext, r: { created_by: string; status: string }) =>
  a.perms.has('receipt.review') || (r.created_by === a.userId && r.status === 'needs_review');

async function load(tx: Tx, a: AuthedContext, id: string, includeDeleted = false) {
  const r = (await tx.query(`${SELECT} WHERE r.id = $1 ${includeDeleted ? '' : 'AND r.deleted_at IS NULL'}`, [id])).rows[0];
  if (!r || !canSee(a, r)) throw notFound('Receipt not found');
  return r;
}

export function receiptRoutes(app: FastifyInstance, db: Db, store: ObjectStore, reader: ReceiptReader) {
  app.get('/api/receipts', async (req) => {
    const a = requireAuth(req);
    if (!a.perms.has('receipt.view.own') && !seesAll(a)) throw forbidden();
    const q = parse(z.object({
      status: z.enum(['needs_review', 'reviewed', 'all']).default('all'),
      projectId: z.union([z.uuid(), z.literal('none')]).optional(),
      category: z.enum(RECEIPT_CATEGORIES).optional(),
      from: z.iso.date().optional(), to: z.iso.date().optional(),
      q: z.string().max(100).optional(),
      limit: z.coerce.number().int().min(1).max(500).default(200),
    }), req.query);
    return withTx(db, a, async (tx) => {
      const where = ['r.deleted_at IS NULL'], args: unknown[] = [];
      const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replace('?', `$${args.length}`)); };
      if (!seesAll(a)) add('r.created_by = ?', a.userId);
      if (q.status !== 'all') add('r.status = ?', q.status);
      if (q.projectId === 'none') where.push('r.project_id IS NULL'); else if (q.projectId) add('r.project_id = ?', q.projectId);
      if (q.category) add('r.category = ?', q.category);
      // Date of the receipt itself, or the day it was captured when no date was entered.
      if (q.from) add(`coalesce(r.receipt_date, r.created_at::date) >= ?`, q.from);
      if (q.to) add(`coalesce(r.receipt_date, r.created_at::date) <= ?`, q.to);
      if (q.q) add(`(r.vendor ILIKE ? OR r.notes ILIKE $${args.length} OR u.name ILIKE $${args.length})`, `%${q.q.replace(/[%_\\]/g, (c) => '\\' + c)}%`);
      args.push(q.limit);
      const rows = (await tx.query(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY coalesce(r.receipt_date, r.created_at::date) DESC, r.created_at DESC LIMIT $${args.length}`, args)).rows;
      return { receipts: await Promise.all(rows.map((r) => toReceipt(store, r))) };
    });
  });

  app.get('/api/receipts/:id', async (req) => {
    const a = requireAuth(req);
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => ({ receipt: await toReceipt(store, await load(tx, a, id)) }));
  });

  /** Upload one receipt picture with whatever details are known. Idempotent on the phone's id, like photos. */
  app.put('/api/receipts/:id', { bodyLimit: 32 * MB }, async (req, reply) => {
    const a = requirePerm(req, 'receipt.add');
    const id = uuidParam((req.params as any).id);
    const { meta: raw, files } = await readUpload(req, { image: 25 * MB, preview: 5 * MB, thumb: MB });
    const meta = parse(receiptMetaSchema, raw);
    const { image, thumb } = files;
    if (!image || !thumb) throw new HttpError(400, 'Both image and thumb are required', 'bad_upload');
    const preview = files.preview ?? image;
    const kind = sniffFile(image), pkind = sniffFile(preview), tkind = sniffFile(thumb);
    if (!kind || kind.kind !== 'image' || !isWebImage(pkind) || !isWebImage(tkind)) throw new HttpError(415, 'Only JPEG, PNG, WebP or HEIC pictures are accepted', 'bad_type');
    const digest = sha256Hex(image);
    if (digest !== meta.sha256) throw new HttpError(422, 'Upload was corrupted in transit. It will retry.', 'checksum_mismatch');

    const prior = await withTx(db, a, async (tx) => {
      const r = (await tx.query(`${SELECT} WHERE r.id = $1`, [id])).rows[0];
      if (r) {
        if (r.sha256 !== digest || r.created_by !== a.userId) throw conflict('A different receipt already uses this id', 'id_conflict');
        return r;
      }
      if (meta.projectId) {
        const p = await visibleProject(tx, a, meta.projectId);
        if (p.status === 'archived') throw conflict('This project is archived. Restore it to add receipts.', 'archived');
      }
      return null;
    });
    if (prior) { reply.status(200); return { receipt: await toReceipt(store, prior), duplicate: true }; }

    const keys = receiptKeys(a.companyId, id, kind.ext, pkind!.ext, tkind!.ext);
    await store.put(keys.image, image, kind.type, digest);
    await store.put(keys.preview, preview, pkind!.type, sha256Hex(preview));
    await store.put(keys.thumb, thumb, tkind!.type, sha256Hex(thumb));

    const row = await withTx(db, a, async (tx) => {
      const ins = await tx.query(
        `INSERT INTO receipts(id, company_id, project_id, created_by, vendor, receipt_date, amount_cents, category, payment_method, notes, taken_at,
                              storage_key, preview_key, thumb_key, content_type, bytes, sha256)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) ON CONFLICT (id) DO NOTHING`,
        [id, a.companyId, meta.projectId ?? null, a.userId, meta.vendor, meta.receiptDate ?? null, meta.amountCents ?? null, meta.category,
          meta.paymentMethod, meta.notes, meta.takenAt ?? null, keys.image, keys.preview, keys.thumb, kind.type, image.length, digest]);
      const r = (await tx.query(`${SELECT} WHERE r.id = $1`, [id])).rows[0];
      if (!r || r.sha256 !== digest) throw conflict('A different receipt already uses this id', 'id_conflict');
      await checkStorageAlerts(tx);
      return { r, created: ins.rowCount === 1 };
    });

    // Optional paid add-on: suggestions from reading the receipt. Never overwrites what a person typed.
    if (row.created && reader.enabled) {
      const extracted = await reader.read(preview, pkind!.type).catch(() => null);
      if (extracted) await withTx(db, a, (tx) => tx.query('UPDATE receipts SET extracted = $1 WHERE id = $2', [extracted, id]));
    }
    reply.status(row.created ? 201 : 200);
    return { receipt: await toReceipt(store, row.r), duplicate: !row.created };
  });

  app.patch('/api/receipts/:id', async (req) => {
    const a = requireAuth(req);
    const id = uuidParam((req.params as any).id);
    const b = parse(receiptUpdateSchema, req.body);
    return withTx(db, a, async (tx) => {
      const cur = await load(tx, a, id);
      if (!canEdit(a, cur)) throw forbidden(cur.status === 'reviewed' ? 'This receipt has been reviewed. Ask the office to change it.' : 'You can only edit your own receipts');
      if (b.status !== undefined && b.status !== cur.status && !a.perms.has('receipt.review')) throw forbidden('Only reviewers can mark receipts reviewed');
      if (cur.version !== b.version) throw conflict('Someone else changed this receipt. Reload to see their changes.', 'stale');
      if (b.projectId) await visibleProject(tx, a, b.projectId);
      const cols: Record<string, unknown> = {
        project_id: b.projectId, vendor: b.vendor, receipt_date: b.receiptDate, amount_cents: b.amountCents, tax_cents: b.taxCents,
        category: b.category, payment_method: b.paymentMethod, notes: b.notes, status: b.status,
      };
      const sets: string[] = [], args: unknown[] = [];
      for (const [k, v] of Object.entries(cols)) if (v !== undefined) { args.push(v); sets.push(`${k} = $${args.length}`); }
      if (b.status === 'reviewed' && cur.status !== 'reviewed') { args.push(a.userId); sets.push(`reviewed_by = $${args.length}`, 'reviewed_at = now()'); }
      if (b.status === 'needs_review' && cur.status === 'reviewed') sets.push('reviewed_by = NULL', 'reviewed_at = NULL');
      if (sets.length) { args.push(id); await tx.query(`UPDATE receipts SET ${sets.join(', ')} WHERE id = $${args.length}`, args); }
      return { receipt: await toReceipt(store, await load(tx, a, id)) };
    });
  });

  app.delete('/api/receipts/:id', async (req) => {
    const a = requireAuth(req);
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      const r = await load(tx, a, id);
      if (!canEdit(a, r)) throw forbidden('You can only remove your own receipts before they are reviewed');
      await tx.query('UPDATE receipts SET deleted_at = now() WHERE id = $1', [id]);
      await checkStorageAlerts(tx);
      return { ok: true, restorableUntil: new Date(Date.now() + RESTORE_DAYS * 864e5).toISOString() };
    });
  });

  app.post('/api/receipts/:id/restore', async (req) => {
    const a = requireAuth(req);
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      const r = await load(tx, a, id, true);
      if (!canEdit(a, r)) throw forbidden();
      if (r.deleted_at && Date.now() - r.deleted_at.getTime() > RESTORE_DAYS * 864e5) throw conflict('This receipt was removed more than 30 days ago', 'expired');
      await tx.query('UPDATE receipts SET deleted_at = NULL WHERE id = $1 AND deleted_at IS NOT NULL', [id]);
      await checkStorageAlerts(tx);
      return { receipt: await toReceipt(store, await load(tx, a, id)) };
    });
  });
}
