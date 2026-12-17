import type { FastifyInstance } from 'fastify';
import {
  applyTemplateSchema, inspectionCreateSchema, inspectionFileMetaSchema, inspectionResultSchema, inspectionResultUpdateSchema,
  inspectionTemplateSchema, inspectionTemplateUpdateSchema, inspectionUpdateSchema, reorderSchema, STARTER_TEMPLATES,
} from '@jobsite/shared';
import type { CalendarInspection, Inspection, InspectionTemplate } from '@jobsite/shared';
import { z } from 'zod';
import type { Db, Tx } from '../db/pool.js';
import { withTx } from '../db/pool.js';
import type { AuthedContext } from '../lib/http.js';
import { conflict, forbidden, HttpError, notFound, parse, requirePerm, uuidParam } from '../lib/http.js';
import { checkStorageAlerts } from '../lib/plan.js';
import { isWebImage, MB, readUpload, safeFileName, sha256Hex, sniffFile } from '../lib/upload.js';
import type { ObjectStore } from '../storage/index.js';
import { URL_TTL } from './photos.js';
import { visibleProject } from './projects.js';

/*
 * Inspection tracker: an editable checklist per project. Each inspection keeps every visit
 * (first inspection and reinspections) with its result and corrections, plus attached photos
 * and inspection reports. Scheduled inspections appear on the calendar and the lookahead.
 */
const MAX_FILE = 50 * MB, MAX_PREVIEW = 4 * MB;
const fileKey = (c: string, p: string, id: string, ext: string) => `c/${c}/p/${p}/x/${id}.${ext}`;
const previewKey = (c: string, p: string, id: string, ext: string) => `c/${c}/p/${p}/x/${id}_p.${ext}`;

const SELECT = `SELECT i.*, u.name AS responsible_name, p.name AS project_name, p.status AS project_status
  FROM inspections i JOIN projects p ON p.id = i.project_id LEFT JOIN users u ON u.id = i.responsible_id`;

async function hydrate(tx: Tx, store: ObjectStore, rows: Record<string, any>[]): Promise<Inspection[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const results = (await tx.query(`SELECT r.*, u.name AS by_name FROM inspection_results r JOIN users u ON u.id = r.created_by
    WHERE r.inspection_id = ANY($1) AND r.deleted_at IS NULL ORDER BY r.attempt`, [ids])).rows;
  const files = (await tx.query(`SELECT f.*, u.name AS by_name FROM inspection_files f JOIN users u ON u.id = f.created_by
    WHERE f.inspection_id = ANY($1) AND f.deleted_at IS NULL ORDER BY f.created_at`, [ids])).rows;
  const signed = await Promise.all(files.map(async (f) => ({
    id: f.id, inspectionId: f.inspection_id, kind: f.kind, fileName: f.file_name, contentType: f.content_type, bytes: Number(f.bytes),
    url: await store.signedUrl(f.storage_key, URL_TTL, { downloadName: f.file_name }),
    previewUrl: f.preview_key ? await store.signedUrl(f.preview_key, URL_TTL) : isWebImage({ type: f.content_type, ext: '', kind: 'image' }) ? await store.signedUrl(f.storage_key, URL_TTL) : null,
    createdAt: f.created_at.toISOString(), createdBy: { id: f.created_by, name: f.by_name },
  })));
  return rows.map((r) => {
    const res = results.filter((x) => x.inspection_id === r.id).map((x) => ({
      id: x.id, attempt: x.attempt, inspectedOn: x.inspected_on, result: x.result, inspectorName: x.inspector_name, notes: x.notes,
      corrections: x.corrections ?? [], createdBy: { id: x.created_by, name: x.by_name }, createdAt: x.created_at.toISOString(), version: x.version,
    }));
    const last = res[res.length - 1];
    return {
      id: r.id, projectId: r.project_id, projectName: r.project_name, position: r.position, name: r.name, kind: r.kind, status: r.status,
      scheduledDate: r.scheduled_date, scheduledWindow: r.scheduled_window,
      responsible: r.responsible_id ? { id: r.responsible_id, name: r.responsible_name } : null,
      inspectorName: r.inspector_name, inspectorOrg: r.inspector_org, inspectorContact: r.inspector_contact, reference: r.reference, notes: r.notes,
      version: r.version, results: res, files: signed.filter((f) => f.inspectionId === r.id).map(({ inspectionId, ...f }) => f),
      openCorrections: last ? last.corrections.filter((c: any) => !c.done).length : 0,
    };
  });
}

async function loadRow(tx: Tx, a: AuthedContext, id: string, includeDeleted = false) {
  const r = (await tx.query(`${SELECT} WHERE i.id = $1 ${includeDeleted ? '' : 'AND i.deleted_at IS NULL'}`, [id])).rows[0];
  if (!r || (r.project_status === 'archived' && !a.perms.has('project.view.archived'))) throw notFound('Inspection not found');
  return r;
}
const notArchived = (r: { project_status: string }) => {
  if (r.project_status === 'archived') throw conflict('This project is archived. Restore it to change inspections.', 'archived');
};
async function checkMember(tx: Tx, a: AuthedContext, userId: string | null | undefined) {
  if (!userId) return;
  const ok = (await tx.query('SELECT 1 FROM memberships WHERE company_id = $1 AND user_id = $2 AND removed_at IS NULL', [a.companyId, userId])).rowCount;
  if (!ok) throw new HttpError(400, 'That person is not on your team', 'invalid');
}

/** Status after a result is recorded. */
const statusFor = (result: string, hasDate: boolean) =>
  result === 'pass' ? 'passed' : result === 'fail' ? 'failed' : result === 'partial' ? 'partial' : hasDate ? 'scheduled' : 'not_scheduled';

async function companyTemplates(tx: Tx): Promise<InspectionTemplate[]> {
  return (await tx.query('SELECT * FROM inspection_templates WHERE deleted_at IS NULL ORDER BY name')).rows.map((r) => ({
    id: r.id, name: r.name, description: r.description, items: r.items, source: 'company' as const, version: r.version, updatedAt: r.updated_at.toISOString(),
  }));
}

/** Inspections with a date in [from, to], for the calendar and lookahead. */
export async function calendarInspections(tx: Tx, a: AuthedContext, q: { from: string; to: string; projectId?: string; mine?: boolean }): Promise<CalendarInspection[]> {
  if (!a.perms.has('inspection.view')) return [];
  const where = ['i.deleted_at IS NULL', 'i.scheduled_date BETWEEN $1 AND $2'], args: unknown[] = [q.from, q.to];
  if (!a.perms.has('project.view.archived')) where.push(`p.status <> 'archived'`);
  if (q.projectId) { args.push(q.projectId); where.push(`i.project_id = $${args.length}`); }
  if (q.mine) { args.push(a.userId); where.push(`i.responsible_id = $${args.length}`); }
  const rows = (await tx.query(`${SELECT.replace('SELECT i.*', `SELECT i.*, EXISTS (SELECT 1 FROM inspection_results r WHERE r.inspection_id = i.id AND r.deleted_at IS NULL AND r.result IN ('fail','partial')) AS reinspection`)}
    WHERE ${where.join(' AND ')} ORDER BY i.scheduled_date, p.name, i.position`, args)).rows;
  return rows.map((r) => ({
    id: r.id, projectId: r.project_id, projectName: r.project_name, name: r.name, kind: r.kind, status: r.status, date: r.scheduled_date,
    window: r.scheduled_window, responsible: r.responsible_id ? { id: r.responsible_id, name: r.responsible_name } : null, reinspection: r.reinspection,
  }));
}

export function inspectionRoutes(app: FastifyInstance, db: Db, store: ObjectStore) {
  const one = async (tx: Tx, a: AuthedContext, id: string) => (await hydrate(tx, store, [await loadRow(tx, a, id)]))[0]!;

  app.get('/api/projects/:pid/inspections', async (req) => {
    const a = requirePerm(req, 'inspection.view');
    const pid = uuidParam((req.params as any).pid);
    return withTx(db, a, async (tx) => {
      await visibleProject(tx, a, pid);
      const rows = (await tx.query(`${SELECT} WHERE i.project_id = $1 AND i.deleted_at IS NULL ORDER BY i.position, i.created_at`, [pid])).rows;
      return { inspections: await hydrate(tx, store, rows) };
    });
  });

  app.post('/api/projects/:pid/inspections', async (req, reply) => {
    const a = requirePerm(req, 'inspection.manage');
    const pid = uuidParam((req.params as any).pid);
    const b = parse(inspectionCreateSchema, req.body);
    return withTx(db, a, async (tx) => {
      const p = await visibleProject(tx, a, pid);
      if (p.status === 'archived') throw conflict('This project is archived. Restore it to change inspections.', 'archived');
      await checkMember(tx, a, b.responsibleId);
      const pos = Number((await tx.query('SELECT coalesce(max(position), 0) + 1 AS n FROM inspections WHERE project_id = $1 AND deleted_at IS NULL', [pid])).rows[0].n);
      const ins = await tx.query(
        `INSERT INTO inspections(id, company_id, project_id, position, name, kind, status, scheduled_date, scheduled_window, responsible_id,
           inspector_name, inspector_org, inspector_contact, reference, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT (id) DO NOTHING`,
        [b.id, a.companyId, pid, pos, b.name, b.kind, b.scheduledDate ? 'scheduled' : 'not_scheduled', b.scheduledDate ?? null, b.scheduledWindow,
          b.responsibleId ?? null, b.inspectorName, b.inspectorOrg, b.inspectorContact, b.reference, b.notes, a.userId]);
      const r = (await tx.query(`${SELECT} WHERE i.id = $1`, [b.id])).rows[0];
      if (!r || r.project_id !== pid) throw conflict('That id is already in use');
      reply.status(ins.rowCount ? 201 : 200);
      return { inspection: (await hydrate(tx, store, [r]))[0] };
    });
  });

  /** Copy a template's items into the project. Ids come from the browser so a double-tap adds nothing twice. */
  app.post('/api/projects/:pid/inspections/apply-template', async (req, reply) => {
    const a = requirePerm(req, 'inspection.manage');
    const pid = uuidParam((req.params as any).pid);
    const b = parse(applyTemplateSchema, req.body);
    return withTx(db, a, async (tx) => {
      const p = await visibleProject(tx, a, pid);
      if (p.status === 'archived') throw conflict('This project is archived. Restore it to change inspections.', 'archived');
      let tpl = STARTER_TEMPLATES.find((t) => t.id === b.templateId);
      if (!tpl && z.uuid().safeParse(b.templateId).success) tpl = (await companyTemplates(tx)).find((t) => t.id === b.templateId);
      if (!tpl) throw notFound('Template not found');
      if (b.ids.length !== tpl.items.length) throw new HttpError(400, 'One id per template item is required', 'invalid');
      let pos = Number((await tx.query('SELECT coalesce(max(position), 0) AS n FROM inspections WHERE project_id = $1 AND deleted_at IS NULL', [pid])).rows[0].n);
      let added = 0;
      for (const [i, item] of tpl.items.entries()) {
        const r = await tx.query(`INSERT INTO inspections(id, company_id, project_id, position, name, kind, notes, created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`, [b.ids[i], a.companyId, pid, ++pos, item.name, item.kind, item.notes ?? '', a.userId]);
        added += r.rowCount ?? 0;
      }
      reply.status(added ? 201 : 200);
      const rows = (await tx.query(`${SELECT} WHERE i.project_id = $1 AND i.deleted_at IS NULL ORDER BY i.position, i.created_at`, [pid])).rows;
      return { added, inspections: await hydrate(tx, store, rows) };
    });
  });

  app.put('/api/projects/:pid/inspections/order', async (req) => {
    const a = requirePerm(req, 'inspection.manage');
    const pid = uuidParam((req.params as any).pid);
    const b = parse(reorderSchema, req.body);
    return withTx(db, a, async (tx) => {
      const p = await visibleProject(tx, a, pid);
      if (p.status === 'archived') throw conflict('This project is archived. Restore it to change inspections.', 'archived');
      const current = (await tx.query('SELECT id FROM inspections WHERE project_id = $1 AND deleted_at IS NULL FOR UPDATE', [pid])).rows.map((r) => r.id as string);
      if (current.length !== b.ids.length || new Set(b.ids).size !== b.ids.length || !b.ids.every((x) => current.includes(x))) {
        throw conflict('The checklist changed while you were reordering. Reload and try again.', 'stale');
      }
      for (const [i, id] of b.ids.entries()) await tx.query('UPDATE inspections SET position = $1 WHERE id = $2 AND position <> $1', [i + 1, id]);
      const rows = (await tx.query(`${SELECT} WHERE i.project_id = $1 AND i.deleted_at IS NULL ORDER BY i.position`, [pid])).rows;
      return { inspections: await hydrate(tx, store, rows) };
    });
  });

  app.patch('/api/inspections/:id', async (req) => {
    const a = requirePerm(req, 'inspection.manage');
    const id = uuidParam((req.params as any).id);
    const b = parse(inspectionUpdateSchema, req.body);
    return withTx(db, a, async (tx) => {
      const cur = await loadRow(tx, a, id);
      notArchived(cur);
      if (cur.version !== b.version) throw conflict('Someone else changed this inspection. Reload to see their changes.', 'stale');
      await checkMember(tx, a, b.responsibleId);
      const date = b.scheduledDate === undefined ? cur.scheduled_date : b.scheduledDate;
      let status: string = cur.status;
      if (b.notApplicable === true) status = 'not_applicable';
      else if (b.notApplicable === false && status === 'not_applicable') status = date ? 'scheduled' : 'not_scheduled';
      if (status !== 'not_applicable' && b.scheduledDate !== undefined && b.scheduledDate !== cur.scheduled_date) {
        // A new date after a failed or partial result is a reinspection; clearing the date unschedules.
        if (b.scheduledDate && ['not_scheduled', 'failed', 'partial', 'scheduled'].includes(status)) status = 'scheduled';
        if (!b.scheduledDate && status === 'scheduled') status = 'not_scheduled';
      }
      const cols: Record<string, unknown> = {
        name: b.name, kind: b.kind, scheduled_date: b.scheduledDate, scheduled_window: b.scheduledWindow, responsible_id: b.responsibleId,
        inspector_name: b.inspectorName, inspector_org: b.inspectorOrg, inspector_contact: b.inspectorContact, reference: b.reference, notes: b.notes, status,
      };
      const sets: string[] = [], args: unknown[] = [];
      for (const [k, v] of Object.entries(cols)) if (v !== undefined) { args.push(v); sets.push(`${k} = $${args.length}`); }
      args.push(id);
      await tx.query(`UPDATE inspections SET ${sets.join(', ')} WHERE id = $${args.length}`, args);
      return { inspection: await one(tx, a, id) };
    });
  });

  app.delete('/api/inspections/:id', async (req) => {
    const a = requirePerm(req, 'inspection.manage');
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      notArchived(await loadRow(tx, a, id));
      await tx.query('UPDATE inspections SET deleted_at = now() WHERE id = $1', [id]);
      await checkStorageAlerts(tx);
      return { ok: true };
    });
  });

  app.post('/api/inspections/:id/restore', async (req) => {
    const a = requirePerm(req, 'inspection.manage');
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      notArchived(await loadRow(tx, a, id, true));
      await tx.query('UPDATE inspections SET deleted_at = NULL WHERE id = $1 AND deleted_at IS NOT NULL', [id]);
      await checkStorageAlerts(tx);
      return { inspection: await one(tx, a, id) };
    });
  });

  /** Record the outcome of a visit. The attempt number counts visits: 2 and up are reinspections. */
  app.post('/api/inspections/:id/results', async (req, reply) => {
    const a = requirePerm(req, 'inspection.result');
    const id = uuidParam((req.params as any).id);
    const b = parse(inspectionResultSchema, req.body);
    return withTx(db, a, async (tx) => {
      const cur = (await tx.query(`${SELECT} WHERE i.id = $1 AND i.deleted_at IS NULL FOR UPDATE OF i`, [id])).rows[0];
      if (!cur || (cur.project_status === 'archived' && !a.perms.has('project.view.archived'))) throw notFound('Inspection not found');
      notArchived(cur);
      const prior = (await tx.query('SELECT inspection_id FROM inspection_results WHERE id = $1', [b.id])).rows[0];
      if (prior) {
        if (prior.inspection_id !== id) throw conflict('That id is already in use');
        reply.status(200);
        return { inspection: await one(tx, a, id), duplicate: true };
      }
      if (b.inspectedOn > new Date(Date.now() + 864e5).toISOString().slice(0, 10)) throw new HttpError(400, 'The inspection date cannot be in the future', 'invalid');
      const attempt = Number((await tx.query('SELECT coalesce(max(attempt), 0) + 1 AS n FROM inspection_results WHERE inspection_id = $1', [id])).rows[0].n);
      await tx.query(`INSERT INTO inspection_results(id, company_id, inspection_id, attempt, inspected_on, result, inspector_name, notes, corrections, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [b.id, a.companyId, id, attempt, b.inspectedOn, b.result, b.inspectorName || cur.inspector_name, b.notes, JSON.stringify(b.corrections), a.userId]);
      const keepDate = b.result === 'cancelled';
      await tx.query('UPDATE inspections SET status = $1, scheduled_date = $2, inspector_name = CASE WHEN $3 <> \'\' THEN $3 ELSE inspector_name END WHERE id = $4',
        [statusFor(b.result, keepDate && !!cur.scheduled_date), keepDate ? cur.scheduled_date : b.inspectedOn, b.inspectorName, id]);
      reply.status(201);
      return { inspection: await one(tx, a, id) };
    });
  });

  /** Tick off corrections or add notes to a recorded visit. */
  app.patch('/api/inspection-results/:id', async (req) => {
    const a = requirePerm(req, 'inspection.result');
    const id = uuidParam((req.params as any).id);
    const b = parse(inspectionResultUpdateSchema, req.body);
    return withTx(db, a, async (tx) => {
      const r = (await tx.query('SELECT * FROM inspection_results WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0];
      if (!r) throw notFound('Result not found');
      notArchived(await loadRow(tx, a, r.inspection_id));
      if (r.version !== b.version) throw conflict('Someone else changed this result. Reload to see their changes.', 'stale');
      await tx.query('UPDATE inspection_results SET notes = coalesce($1, notes), corrections = coalesce($2, corrections) WHERE id = $3',
        [b.notes ?? null, b.corrections ? JSON.stringify(b.corrections) : null, id]);
      return { inspection: await one(tx, a, r.inspection_id) };
    });
  });

  /** Attach an inspection report (PDF or image) or a photo. Idempotent on the browser-made id. */
  app.put('/api/inspections/:id/files/:fid', { bodyLimit: MAX_FILE + MAX_PREVIEW + 64 * 1024 }, async (req, reply) => {
    const a = requirePerm(req, 'inspection.result');
    const id = uuidParam((req.params as any).id);
    const fid = uuidParam((req.params as any).fid);
    const { meta: raw, files } = await readUpload(req, { file: MAX_FILE, preview: MAX_PREVIEW });
    const meta = parse(inspectionFileMetaSchema, raw);
    const file = files.file;
    if (!file) throw new HttpError(400, 'No file', 'bad_upload');
    const kind = sniffFile(file);
    if (!kind) throw new HttpError(415, 'Upload a PDF or an image (JPEG, PNG, WebP, HEIC)', 'bad_type');
    const digest = sha256Hex(file);
    if (digest !== meta.sha256) throw new HttpError(422, 'Upload was corrupted in transit. Please try again.', 'checksum_mismatch');
    const pkind = files.preview ? sniffFile(files.preview) : null;
    if (files.preview && !isWebImage(pkind)) throw new HttpError(415, 'Preview must be JPEG, PNG or WebP', 'bad_type');

    const ctx = await withTx(db, a, async (tx) => {
      const cur = await loadRow(tx, a, id);
      notArchived(cur);
      const prior = (await tx.query('SELECT inspection_id, sha256 FROM inspection_files WHERE id = $1', [fid])).rows[0];
      if (prior && (prior.inspection_id !== id || prior.sha256 !== digest)) throw conflict('A different file already uses this id', 'id_conflict');
      return { projectId: cur.project_id as string, prior: Boolean(prior) };
    });
    if (ctx.prior) return withTx(db, a, async (tx) => ({ inspection: await one(tx, a, id), duplicate: true }));

    const key = fileKey(a.companyId, ctx.projectId, fid, kind.ext);
    const pkey = pkind ? previewKey(a.companyId, ctx.projectId, fid, pkind.ext) : null;
    await store.put(key, file, kind.type, digest);
    if (pkey) await store.put(pkey, files.preview!, pkind!.type, sha256Hex(files.preview!));
    return withTx(db, a, async (tx) => {
      const ins = await tx.query(`INSERT INTO inspection_files(id, company_id, inspection_id, kind, file_name, storage_key, preview_key, content_type, bytes, sha256, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
        [fid, a.companyId, id, meta.kind, safeFileName(meta.fileName), key, pkey, kind.type, file.length, digest, a.userId]);
      await checkStorageAlerts(tx);
      reply.status(ins.rowCount ? 201 : 200);
      return { inspection: await one(tx, a, id) };
    });
  });

  app.delete('/api/inspection-files/:id', async (req) => {
    const a = requirePerm(req, 'inspection.result');
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      const f = (await tx.query('SELECT * FROM inspection_files WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0];
      if (!f) throw notFound('File not found');
      notArchived(await loadRow(tx, a, f.inspection_id));
      if (f.created_by !== a.userId && !a.perms.has('inspection.manage')) throw forbidden('Only the person who added it, or someone who manages inspections, can remove it');
      await tx.query('UPDATE inspection_files SET deleted_at = now() WHERE id = $1', [id]);
      await checkStorageAlerts(tx);
      return { inspection: await one(tx, a, f.inspection_id) };
    });
  });

  app.post('/api/inspection-files/:id/restore', async (req) => {
    const a = requirePerm(req, 'inspection.result');
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      const f = (await tx.query('SELECT * FROM inspection_files WHERE id = $1', [id])).rows[0];
      if (!f) throw notFound('File not found');
      notArchived(await loadRow(tx, a, f.inspection_id));
      if (f.created_by !== a.userId && !a.perms.has('inspection.manage')) throw forbidden();
      await tx.query('UPDATE inspection_files SET deleted_at = NULL WHERE id = $1', [id]);
      await checkStorageAlerts(tx);
      return { inspection: await one(tx, a, f.inspection_id) };
    });
  });

  // ── Templates ──────────────────────────────────────────────────────────────────────────
  app.get('/api/inspection-templates', async (req) => {
    const a = requirePerm(req, 'inspection.view');
    return withTx(db, a, async (tx) => ({ starter: STARTER_TEMPLATES, company: await companyTemplates(tx) }));
  });

  app.post('/api/inspection-templates', async (req, reply) => {
    const a = requirePerm(req, 'inspection.manage');
    const b = parse(inspectionTemplateSchema, req.body);
    return withTx(db, a, async (tx) => {
      const ins = await tx.query(`INSERT INTO inspection_templates(id, company_id, name, description, items, created_by) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`,
        [b.id, a.companyId, b.name, b.description, JSON.stringify(b.items), a.userId]);
      const t = (await companyTemplates(tx)).find((x) => x.id === b.id);
      if (!t) throw conflict('That id is already in use');
      reply.status(ins.rowCount ? 201 : 200);
      return { template: t };
    });
  });

  /** Save a project's current checklist as a company template. */
  app.post('/api/projects/:pid/inspections/save-template', async (req, reply) => {
    const a = requirePerm(req, 'inspection.manage');
    const pid = uuidParam((req.params as any).pid);
    const b = parse(z.object({ id: z.uuid(), name: z.string().trim().min(1).max(120), description: z.string().trim().max(500).default('') }), req.body);
    return withTx(db, a, async (tx) => {
      await visibleProject(tx, a, pid);
      const items = (await tx.query('SELECT name, kind, notes FROM inspections WHERE project_id = $1 AND deleted_at IS NULL ORDER BY position', [pid])).rows
        .map((r) => ({ name: r.name, kind: r.kind, ...(r.notes ? { notes: String(r.notes).slice(0, 500) } : {}) }));
      if (!items.length) throw new HttpError(400, 'Add inspections to the checklist first', 'invalid');
      const ins = await tx.query(`INSERT INTO inspection_templates(id, company_id, name, description, items, created_by) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`,
        [b.id, a.companyId, b.name, b.description, JSON.stringify(items), a.userId]);
      reply.status(ins.rowCount ? 201 : 200);
      return { template: (await companyTemplates(tx)).find((x) => x.id === b.id) };
    });
  });

  app.patch('/api/inspection-templates/:id', async (req) => {
    const a = requirePerm(req, 'inspection.manage');
    const id = uuidParam((req.params as any).id);
    const b = parse(inspectionTemplateUpdateSchema, req.body);
    return withTx(db, a, async (tx) => {
      const cur = (await tx.query('SELECT version FROM inspection_templates WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0];
      if (!cur) throw notFound('Template not found');
      if (cur.version !== b.version) throw conflict('Someone else changed this template. Reload to see their changes.', 'stale');
      await tx.query('UPDATE inspection_templates SET name = coalesce($1, name), description = coalesce($2, description), items = coalesce($3, items) WHERE id = $4',
        [b.name ?? null, b.description ?? null, b.items ? JSON.stringify(b.items) : null, id]);
      return { template: (await companyTemplates(tx)).find((x) => x.id === id) };
    });
  });

  app.delete('/api/inspection-templates/:id', async (req) => {
    const a = requirePerm(req, 'inspection.manage');
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      const r = await tx.query('UPDATE inspection_templates SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL', [id]);
      if (!r.rowCount) throw notFound('Template not found');
      return { ok: true };
    });
  });
}
