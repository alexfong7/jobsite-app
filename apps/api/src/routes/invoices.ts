import type { FastifyInstance } from 'fastify';
import { invoiceCreateSchema, invoiceUpdateSchema, INVOICE_STATUSES } from '@jobsite/shared';
import type { Invoice } from '@jobsite/shared';
import { z } from 'zod';
import type { Db, Tx } from '../db/pool.js';
import { withTx } from '../db/pool.js';
import { checkStorageAlerts } from '../lib/plan.js';
import { conflict, HttpError, notFound, parse, requirePerm, uuidParam } from '../lib/http.js';
import { MB, readUpload, safeFileName, sha256Hex, sniffFile } from '../lib/upload.js';
import type { ObjectStore } from '../storage/index.js';
import { invoiceFileKey } from '../storage/index.js';
import { URL_TTL } from './photos.js';
import { visibleProject } from './projects.js';

/*
 * Incoming invoices: bills from suppliers and subcontractors, tracked from received to paid.
 * This is tracking only. No payments are made and no accounting entries are created.
 */
const SELECT = `
  SELECT i.*, u.name AS creator_name, p.name AS project_name
  FROM invoices i JOIN users u ON u.id = i.created_by LEFT JOIN projects p ON p.id = i.project_id`;

async function toInvoice(store: ObjectStore, r: Record<string, any>): Promise<Invoice> {
  return {
    id: r.id, projectId: r.project_id, projectName: r.project_name, vendor: r.vendor, invoiceNumber: r.invoice_number,
    invoiceDate: r.invoice_date, dueDate: r.due_date, amountCents: Number(r.amount_cents), status: r.status,
    paidDate: r.paid_date, notes: r.notes, createdAt: r.created_at.toISOString(),
    createdBy: { id: r.created_by, name: r.creator_name }, version: r.version,
    file: r.file_key ? { url: await store.signedUrl(r.file_key, URL_TTL), name: r.file_name, type: r.file_type, bytes: Number(r.file_bytes) } : null,
  };
}

async function load(tx: Tx, id: string) {
  const r = (await tx.query(`${SELECT} WHERE i.id = $1 AND i.deleted_at IS NULL`, [id])).rows[0];
  if (!r) throw notFound('Invoice not found');
  return r;
}

const duplicate = (e: { code?: string; constraint?: string }) =>
  e.code === '23505' && e.constraint === 'invoices_no_duplicates'
    ? conflict('An invoice with this number from this vendor is already entered.', 'duplicate_invoice') : e;

export function invoiceRoutes(app: FastifyInstance, db: Db, store: ObjectStore) {
  app.get('/api/invoices', async (req) => {
    const a = requirePerm(req, 'invoice.view');
    const q = parse(z.object({
      status: z.enum([...INVOICE_STATUSES, 'open', 'overdue', 'all']).default('open'),
      projectId: z.uuid().optional(), q: z.string().max(100).optional(),
      limit: z.coerce.number().int().min(1).max(500).default(300),
    }), req.query);
    return withTx(db, a, async (tx) => {
      const where = ['i.deleted_at IS NULL'], args: unknown[] = [];
      const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replaceAll('?', `$${args.length}`)); };
      // "Open" means still owed: received, approved or disputed.
      if (q.status === 'open') where.push(`i.status IN ('received','approved','disputed')`);
      else if (q.status === 'overdue') where.push(`i.status IN ('received','approved','disputed') AND i.due_date < current_date`);
      else if (q.status !== 'all') add('i.status = ?', q.status);
      if (q.projectId) add('i.project_id = ?', q.projectId);
      if (q.q) add('(i.vendor ILIKE ? OR i.invoice_number ILIKE ? OR i.notes ILIKE ?)', `%${q.q.replace(/[%_\\]/g, (c) => '\\' + c)}%`);
      args.push(q.limit);
      const rows = (await tx.query(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY i.due_date NULLS LAST, i.created_at DESC LIMIT $${args.length}`, args)).rows;
      return { invoices: await Promise.all(rows.map((r) => toInvoice(store, r))) };
    });
  });

  app.get('/api/invoices/:id', async (req) => {
    const a = requirePerm(req, 'invoice.view');
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => ({ invoice: await toInvoice(store, await load(tx, id)) }));
  });

  /** Idempotent on the browser-generated id, so a double click or a retry never enters it twice. */
  app.post('/api/invoices', async (req, reply) => {
    const a = requirePerm(req, 'invoice.manage');
    const b = parse(invoiceCreateSchema, req.body);
    return withTx(db, a, async (tx) => {
      if (b.projectId) await visibleProject(tx, a, b.projectId);
      const ins = await tx.query(
        `INSERT INTO invoices(id, company_id, project_id, created_by, vendor, invoice_number, invoice_date, due_date, amount_cents, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (id) DO NOTHING`,
        [b.id, a.companyId, b.projectId ?? null, a.userId, b.vendor, b.invoiceNumber, b.invoiceDate ?? null, b.dueDate ?? null, b.amountCents, b.notes],
      ).catch((e) => { throw duplicate(e); });
      const r = (await tx.query(`${SELECT} WHERE i.id = $1`, [b.id])).rows[0];
      if (!r) throw conflict('That id is already in use');
      reply.status(ins.rowCount ? 201 : 200);
      return { invoice: await toInvoice(store, r) };
    });
  });

  app.patch('/api/invoices/:id', async (req) => {
    const a = requirePerm(req, 'invoice.manage');
    const id = uuidParam((req.params as any).id);
    const b = parse(invoiceUpdateSchema, req.body);
    return withTx(db, a, async (tx) => {
      const cur = await load(tx, id);
      if (cur.version !== b.version) throw conflict('Someone else changed this invoice. Reload to see their changes.', 'stale');
      if (b.projectId) await visibleProject(tx, a, b.projectId);
      // Marking paid records the date (today unless given); moving away from paid clears it.
      let paidDate = b.paidDate;
      if (b.status === 'paid' && cur.status !== 'paid' && paidDate === undefined) paidDate = new Date().toISOString().slice(0, 10);
      if (b.status && b.status !== 'paid' && cur.status === 'paid') paidDate = null;
      // Authorised people (invoice.manage) may correct the payment date of a paid invoice.
      const willBePaid = (b.status ?? cur.status) === 'paid';
      if (paidDate && !willBePaid) throw new HttpError(400, 'A payment date can only be set on a paid invoice', 'invalid');
      if (paidDate && paidDate > new Date(Date.now() + 864e5).toISOString().slice(0, 10)) throw new HttpError(400, 'The payment date cannot be in the future', 'invalid');
      if (willBePaid && paidDate === null) throw new HttpError(400, 'A paid invoice needs a payment date', 'invalid');
      const cols: Record<string, unknown> = {
        project_id: b.projectId, vendor: b.vendor, invoice_number: b.invoiceNumber, invoice_date: b.invoiceDate, due_date: b.dueDate,
        amount_cents: b.amountCents, notes: b.notes, status: b.status, paid_date: paidDate,
      };
      const sets: string[] = [], args: unknown[] = [];
      for (const [k, v] of Object.entries(cols)) if (v !== undefined) { args.push(v); sets.push(`${k} = $${args.length}`); }
      if (sets.length) {
        args.push(id);
        await tx.query(`UPDATE invoices SET ${sets.join(', ')} WHERE id = $${args.length}`, args).catch((e) => { throw duplicate(e); });
      }
      return { invoice: await toInvoice(store, await load(tx, id)) };
    });
  });

  /** Attach the vendor's PDF or a photo of the paper invoice. Re-sending the same file is harmless. */
  app.put('/api/invoices/:id/file', { bodyLimit: 26 * MB }, async (req) => {
    const a = requirePerm(req, 'invoice.manage');
    const id = uuidParam((req.params as any).id);
    const { meta, files } = await readUpload(req, { file: 25 * MB });
    const m = parse(z.object({ fileName: z.string().trim().min(1).max(200), sha256: z.string().regex(/^[a-f0-9]{64}$/) }), meta);
    const file = files.file;
    if (!file) throw new HttpError(400, 'No file', 'bad_upload');
    const kind = sniffFile(file);
    if (!kind) throw new HttpError(415, 'Attach a PDF or a photo (JPEG, PNG, WebP, HEIC)', 'bad_type');
    const digest = sha256Hex(file);
    if (digest !== m.sha256) throw new HttpError(422, 'Upload was corrupted in transit. Please try again.', 'checksum_mismatch');
    await withTx(db, a, (tx) => load(tx, id));
    // A new key per file content: replacing an attachment never overwrites the old bytes (the audit log keeps both keys).
    const key = invoiceFileKey(a.companyId, `${id}-${digest.slice(0, 12)}`, kind.ext);
    await store.put(key, file, kind.type, digest);
    return withTx(db, a, async (tx) => {
      await tx.query(`UPDATE invoices SET file_key = $1, file_name = $2, file_type = $3, file_bytes = $4, file_sha256 = $5 WHERE id = $6`,
        [key, safeFileName(m.fileName), kind.type, file.length, digest, id]);
      await checkStorageAlerts(tx);
      return { invoice: await toInvoice(store, await load(tx, id)) };
    });
  });

  app.delete('/api/invoices/:id', async (req) => {
    const a = requirePerm(req, 'invoice.manage');
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      await load(tx, id);
      await tx.query('UPDATE invoices SET deleted_at = now() WHERE id = $1', [id]);
      await checkStorageAlerts(tx);
      return { ok: true };
    });
  });

  app.post('/api/invoices/:id/restore', async (req) => {
    const a = requirePerm(req, 'invoice.manage');
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      const r = (await tx.query('SELECT id FROM invoices WHERE id = $1', [id])).rows[0];
      if (!r) throw notFound('Invoice not found');
      await tx.query('UPDATE invoices SET deleted_at = NULL WHERE id = $1 AND deleted_at IS NOT NULL', [id]).catch((e) => { throw duplicate(e); });
      await checkStorageAlerts(tx);
      return { invoice: await toInvoice(store, await load(tx, id)) };
    });
  });
}
