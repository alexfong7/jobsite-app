import type { Readable } from 'node:stream';
import archiver from 'archiver';
import type { FastifyInstance } from 'fastify';
import { BRAND, exportOptionsSchema } from '@jobsite/shared';
import type { Db } from '../db/pool.js';
import { withTx } from '../db/pool.js';
import { canStrip, stripLocation } from '../lib/exif.js';
import { HttpError, notFound, parse, requirePerm, uuidParam } from '../lib/http.js';
import { summarise } from './members.js';
import type { ObjectStore } from '../storage/index.js';
import { visibleProject } from './projects.js';

/*
 * Complete project export: one zip with every original file and every record, readable without
 * this app (CSV for spreadsheets, JSON for software). Archived projects can be exported too:
 * the usual path is export, then remove, to free storage.
 *
 * Location: by default GPS data is removed from pictures in the export ("remove"). Originals in
 * storage keep it. HEIC pictures cannot be edited in place, so with "remove" the export carries
 * their JPEG preview instead, and the README lists them.
 */

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif', 'application/pdf': 'pdf' };
const ext = (t: string) => EXT[t] ?? 'bin';
const slug = (s: string, max = 50) => (s || '').normalize('NFKD').replace(/[^\w\s.-]/g, '').trim().replace(/\s+/g, '-').slice(0, max) || 'untitled';
const day = (d: unknown) => (d instanceof Date ? d.toISOString().slice(0, 10) : d ? String(d).slice(0, 10) : 'undated');

function csv(rows: Record<string, unknown>[], cols: string[]) {
  const cell = (v: unknown) => {
    let s = v == null ? '' : v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheet formula injection
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '\uFEFF' + [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n') + '\r\n';
}

async function toBuffer(body: Readable) {
  const chunks: Buffer[] = [];
  for await (const c of body) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  return Buffer.concat(chunks);
}

type FileJob = { key: string; contentType: string; path: string; picture: boolean; previewKey?: string | null };

export function exportRoutes(app: FastifyInstance, db: Db, store: ObjectStore) {
  app.get('/api/projects/:id/export', async (req, reply) => {
    const a = requirePerm(req, 'project.export');
    const id = uuidParam((req.params as any).id);
    const opts = parse(exportOptionsSchema, req.query);

    const data = await withTx(db, a, async (tx) => {
      const p = await visibleProject(tx, a, id);
      const q = async (sql: string) => (await tx.query(sql, [id])).rows;
      const company = (await tx.query('SELECT name FROM companies WHERE id = app_company_id()')).rows[0].name as string;
      const project = (await q('SELECT p.*, u.name AS created_by_name FROM projects p JOIN users u ON u.id = p.created_by WHERE p.id = $1'))[0];
      const photos = await q(`SELECT ph.*, u.name AS taken_by FROM photos ph JOIN users u ON u.id = ph.created_by WHERE ph.project_id = $1 AND ph.deleted_at IS NULL ORDER BY coalesce(ph.taken_at, ph.created_at)`);
      const receipts = await q(`SELECT r.*, u.name AS added_by, rv.name AS reviewed_by_name FROM receipts r JOIN users u ON u.id = r.created_by LEFT JOIN users rv ON rv.id = r.reviewed_by WHERE r.project_id = $1 AND r.deleted_at IS NULL ORDER BY r.receipt_date NULLS LAST, r.created_at`);
      const invoices = await q(`SELECT * FROM invoices WHERE project_id = $1 AND deleted_at IS NULL ORDER BY invoice_date NULLS LAST, created_at`);
      const schedule = await q(`SELECT s.*, u.name AS assignee FROM schedule_items s LEFT JOIN users u ON u.id = s.assignee_id WHERE s.project_id = $1 AND s.deleted_at IS NULL ORDER BY s.start_date`);
      const documents = await q(`SELECT d.*, u.name AS added_by FROM documents d JOIN users u ON u.id = d.created_by WHERE d.project_id = $1 AND d.deleted_at IS NULL ORDER BY d.category, d.title`);
      const inspections = await q(`SELECT i.*, u.name AS responsible FROM inspections i LEFT JOIN users u ON u.id = i.responsible_id WHERE i.project_id = $1 AND i.deleted_at IS NULL ORDER BY i.position`);
      const results = await q(`SELECT r.*, i.name AS inspection, u.name AS recorded_by FROM inspection_results r JOIN inspections i ON i.id = r.inspection_id JOIN users u ON u.id = r.created_by
        WHERE i.project_id = $1 AND i.deleted_at IS NULL AND r.deleted_at IS NULL ORDER BY i.position, r.attempt`);
      const ifiles = await q(`SELECT f.*, i.name AS inspection, i.position FROM inspection_files f JOIN inspections i ON i.id = f.inspection_id
        WHERE i.project_id = $1 AND i.deleted_at IS NULL AND f.deleted_at IS NULL ORDER BY i.position, f.created_at`);
      const ids = [id, ...photos.map((r) => r.id), ...receipts.map((r) => r.id), ...invoices.map((r) => r.id), ...schedule.map((r) => r.id),
        ...documents.map((r) => r.id), ...inspections.map((r) => r.id), ...results.map((r) => r.id), ...ifiles.map((r) => r.id)];
      const audit = (await tx.query(`SELECT l.*, u.name AS actor_name FROM audit_log l LEFT JOIN users u ON u.id = l.actor_id WHERE l.entity_id = ANY($1::text[]) ORDER BY l.id`, [ids])).rows;
      const me = (await tx.query('SELECT name FROM users WHERE id = $1', [a.userId])).rows[0].name as string;
      // The export itself is recorded in the activity log.
      await tx.query(`INSERT INTO audit_log(company_id, actor_id, entity, entity_id, action, before, after) VALUES (app_company_id(), $1, 'exports', $2, 'insert', NULL, $3)`,
        [a.userId, id, { project_name: p.name, location: opts.location }]);
      return { company, project, photos, receipts, invoices, schedule, documents, inspections, results, ifiles, audit, me };
    });
    const { project } = data;
    if (!project) throw notFound('Project not found');

    const root = `${slug(project.name)}-export-${new Date().toISOString().slice(0, 10)}`;
    const files: FileJob[] = [];
    const used = new Set<string>();
    const unique = (path: string) => { let p = path, n = 2; while (used.has(p)) p = path.replace(/(\.[^.]+)$/, `-${n++}$1`); used.add(p); return p; };
    const add = (j: FileJob) => { j.path = unique(j.path); files.push(j); return j.path; };

    const photoRows = data.photos.map((r) => ({ ...r, file: add({ key: r.storage_key, contentType: r.content_type, picture: true, previewKey: r.preview_key, path: `photos/${day(r.taken_at ?? r.created_at)}_${slug(r.tag, 20)}_${r.id.slice(0, 8)}.${ext(r.content_type)}` }) }));
    const receiptRows = data.receipts.map((r) => ({ ...r, amount: r.amount_cents == null ? '' : (Number(r.amount_cents) / 100).toFixed(2), file: add({ key: r.storage_key, contentType: r.content_type, picture: true, previewKey: r.preview_key, path: `receipts/${day(r.receipt_date ?? r.created_at)}_${slug(r.vendor || 'receipt', 30)}_${r.id.slice(0, 8)}.${ext(r.content_type)}` }) }));
    const invoiceRows = data.invoices.map((r) => ({ ...r, amount: (Number(r.amount_cents) / 100).toFixed(2), file: r.file_key ? add({ key: r.file_key, contentType: r.file_type, picture: r.file_type?.startsWith('image/'), path: `invoices/${slug(r.vendor, 30)}_${slug(r.invoice_number || r.id.slice(0, 8), 20)}.${ext(r.file_type)}` }) : '' }));
    const docRows = data.documents.map((r) => ({ ...r, file: add({ key: r.storage_key, contentType: r.content_type, picture: r.content_type.startsWith('image/'), path: `documents/${slug(r.category, 20)}/${slug(r.title)}.${ext(r.content_type)}` }) }));
    const ifileRows = data.ifiles.map((r) => ({ ...r, file: add({ key: r.storage_key, contentType: r.content_type, picture: r.content_type.startsWith('image/'), previewKey: r.preview_key, path: `inspections/${String(r.position).padStart(2, '0')}-${slug(r.inspection, 40)}/${slug(r.file_name.replace(/\.[^.]+$/, ''), 40)}.${ext(r.content_type)}` }) }));

    const substituted: string[] = [];
    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('warning', (e) => req.log.warn(e));
    archive.on('error', (e) => { req.log.error(e); archive.abort(); });

    const safeName = `${root}.zip`.replace(/[^\w.-]/g, '_');
    reply.header('Content-Type', 'application/zip');
    reply.header('Content-Disposition', `attachment; filename="${safeName}"`);
    reply.header('Cache-Control', 'no-store');
    reply.send(archive);

    void (async () => {
      try {
        for (const f of files) {
          const obj = await store.get(f.key);
          if (!obj) { req.log.warn({ key: f.key }, 'export: file missing'); continue; }
          if (opts.location === 'remove' && f.picture) {
            if (canStrip(f.contentType)) {
              archive.append(stripLocation(await toBuffer(obj.body), f.contentType).bytes, { name: `${root}/${f.path}`, store: true });
              continue;
            }
            obj.body.destroy();
            const prev = f.previewKey ? await store.get(f.previewKey) : null;
            if (prev) {
              const p = f.path.replace(/\.[^.]+$/, '.jpg');
              archive.append(await toBuffer(prev.body), { name: `${root}/${p}`, store: true });
              substituted.push(`${f.path} -> ${p}`);
              continue;
            }
            substituted.push(`${f.path} (left out: no copy without location available)`);
            continue;
          }
          // JPEG/PNG/PDF are already compressed: store them rather than deflate again.
          archive.append(obj.body, { name: `${root}/${f.path}`, store: true });
        }

        const projectFields = ['id', 'name', 'address', 'client', 'type', 'phase', 'status', 'start_date', 'created_at', 'archived_at'];
        archive.append(csv(photoRows, ['file', 'taken_at', 'tag', 'caption', 'taken_by', 'width', 'height', 'bytes', 'sha256', 'created_at']), { name: `${root}/photos.csv` });
        archive.append(csv(receiptRows, ['file', 'receipt_date', 'vendor', 'amount', 'category', 'payment_method', 'notes', 'status', 'added_by', 'reviewed_by_name', 'reviewed_at', 'created_at']), { name: `${root}/receipts.csv` });
        archive.append(csv(invoiceRows, ['file', 'vendor', 'invoice_number', 'invoice_date', 'due_date', 'amount', 'status', 'paid_date', 'notes', 'created_at']), { name: `${root}/invoices.csv` });
        archive.append(csv(data.schedule, ['title', 'start_date', 'end_date', 'crew', 'assignee', 'status', 'notes']), { name: `${root}/schedule.csv` });
        archive.append(csv(docRows, ['file', 'title', 'category', 'file_name', 'added_by', 'bytes', 'created_at']), { name: `${root}/documents.csv` });
        archive.append(csv(data.inspections, ['position', 'name', 'kind', 'status', 'scheduled_date', 'scheduled_window', 'responsible', 'inspector_name', 'inspector_org', 'inspector_contact', 'reference', 'notes']), { name: `${root}/inspections.csv` });
        archive.append(csv(data.results.map((r) => ({ ...r, corrections_text: (r.corrections || []).map((c: any) => `${c.done ? '[x]' : '[ ]'} ${c.text}`).join(' | ') })),
          ['inspection', 'attempt', 'inspected_on', 'result', 'inspector_name', 'notes', 'corrections_text', 'recorded_by', 'created_at']), { name: `${root}/inspection-results.csv` });
        archive.append(csv(ifileRows, ['file', 'inspection', 'kind', 'file_name', 'bytes', 'created_at']), { name: `${root}/inspection-files.csv` });
        const activity = data.audit.map(summarise).map((e) => ({ at: e.at, who: e.actor ?? 'System', what: e.summary }));
        archive.append(csv(activity, ['at', 'who', 'what']), { name: `${root}/activity.csv` });

        const strip = (rows: Record<string, any>[]) => rows.map(({ company_id, storage_key, preview_key, thumb_key, file_key, extracted, ...r }) => r);
        archive.append(JSON.stringify({
          format: `${BRAND.name.toLowerCase()}-project-export`, formatVersion: 1, exportedAt: new Date().toISOString(), exportedBy: data.me,
          company: data.company, location: opts.location,
          project: Object.fromEntries(projectFields.map((k) => [k, project[k]])),
          photos: strip(photoRows), receipts: strip(receiptRows), invoices: strip(invoiceRows), schedule: strip(data.schedule),
          documents: strip(docRows), inspections: strip(data.inspections), inspectionResults: strip(data.results), inspectionFiles: strip(ifileRows), activity,
        }, null, 2), { name: `${root}/project.json` });

        archive.append([
          `${project.name}: complete project export`,
          `Exported ${new Date().toISOString()} by ${data.me} (${data.company}) from ${BRAND.name}.`,
          '',
          'Contents',
          '  photos/, receipts/, invoices/, documents/, inspections/   original files',
          '  *.csv          one spreadsheet per kind of record (open in Excel, Numbers or Google Sheets)',
          '  project.json   everything above in one machine-readable file',
          '  activity.csv   who did what, from the activity log',
          '',
          opts.location === 'remove'
            ? 'Photo locations: REMOVED from pictures in this export. The originals stored in the app still have them.'
            : 'Photo locations: KEPT. Pictures may contain the GPS position where they were taken. Share carefully.',
          ...(substituted.length ? ['', 'These pictures were HEIC (or another format that cannot be edited safely), so the export has a JPEG copy without location instead:', ...substituted.map((s) => `  ${s}`)] : []),
          '',
          'Removed items (still restorable in the app) are not included.',
        ].join('\r\n') + '\r\n', { name: `${root}/README.txt` });
        await archive.finalize();
      } catch (e) {
        req.log.error(e);
        archive.abort();
      }
    })();
    return reply;
  });

  /** One picture for sharing outside the company, with location removed (originals keep it). */
  app.get('/api/photos/:id/share-copy', async (req, reply) => {
    const a = requirePerm(req, 'photo.view');
    const id = uuidParam((req.params as any).id);
    const r = await withTx(db, a, async (tx) => {
      const row = (await tx.query('SELECT * FROM photos WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0];
      if (!row) throw notFound('Photo not found');
      await visibleProject(tx, a, row.project_id);
      return row;
    });
    let body: Buffer, type = r.content_type as string;
    if (canStrip(type)) {
      const o = await store.get(r.storage_key);
      if (!o) throw notFound('File missing');
      body = stripLocation(await toBuffer(o.body), type).bytes;
    } else {
      const o = r.preview_key ? await store.get(r.preview_key) : null;
      if (!o) throw new HttpError(409, 'No shareable copy of this picture is available', 'no_copy');
      body = await toBuffer(o.body); type = 'image/jpeg';
    }
    const name = `${day(r.taken_at ?? r.created_at)}_${slug(r.caption || r.tag, 40)}.${ext(type)}`;
    reply.header('Content-Type', type);
    reply.header('Content-Disposition', `attachment; filename="${name}"`);
    reply.header('Cache-Control', 'private, no-store');
    reply.header('Content-Security-Policy', "default-src 'none'; sandbox");
    return reply.send(body);
  });
}
