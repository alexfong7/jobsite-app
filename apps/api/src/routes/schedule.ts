import type { FastifyInstance } from 'fastify';
import { scheduleCreateSchema, scheduleUpdateSchema } from '@jobsite/shared';
import type { ScheduleItem } from '@jobsite/shared';
import { z } from 'zod';
import type { Db, Tx } from '../db/pool.js';
import { withTx } from '../db/pool.js';
import type { AuthedContext } from '../lib/http.js';
import { conflict, HttpError, notFound, parse, requirePerm, uuidParam } from '../lib/http.js';
import { calendarInspections } from './inspections.js';
import { visibleProject } from './projects.js';

/*
 * Schedule: dated work items per project, shown as a month calendar and a weekly lookahead.
 * Deliberately not a Gantt chart: no dependencies, no critical path.
 */
const SELECT = `
  SELECT s.*, p.name AS project_name, p.status AS project_status, u.name AS assignee_name
  FROM schedule_items s JOIN projects p ON p.id = s.project_id LEFT JOIN users u ON u.id = s.assignee_id`;

const toItem = (r: Record<string, any>): ScheduleItem => ({
  id: r.id, projectId: r.project_id, projectName: r.project_name, projectColorKey: r.project_id,
  title: r.title, startDate: r.start_date, endDate: r.end_date, crew: r.crew,
  assignee: r.assignee_id ? { id: r.assignee_id, name: r.assignee_name } : null,
  status: r.status, notes: r.notes, version: r.version,
});

async function load(tx: Tx, a: AuthedContext, id: string) {
  const r = (await tx.query(`${SELECT} WHERE s.id = $1 AND s.deleted_at IS NULL`, [id])).rows[0];
  if (!r || (r.project_status === 'archived' && !a.perms.has('project.view.archived'))) throw notFound('Schedule item not found');
  return r;
}

/** The assignee must be a current member of this company. */
async function checkAssignee(tx: Tx, a: AuthedContext, userId: string | null | undefined) {
  if (!userId) return;
  const ok = (await tx.query('SELECT 1 FROM memberships WHERE company_id = $1 AND user_id = $2 AND removed_at IS NULL', [a.companyId, userId])).rowCount;
  if (!ok) throw new HttpError(400, 'That person is not on your team', 'invalid');
}

export function scheduleRoutes(app: FastifyInstance, db: Db) {
  app.get('/api/schedule', async (req) => {
    const a = requirePerm(req, 'schedule.view');
    const q = parse(z.object({
      from: z.iso.date(), to: z.iso.date(), projectId: z.uuid().optional(), mine: z.enum(['1', '0']).optional(),
    }).refine((v) => v.to >= v.from, 'to must be after from')
      .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / 864e5 <= 400, 'Range too long'), req.query);
    return withTx(db, a, async (tx) => {
      const where = ['s.deleted_at IS NULL', 's.start_date <= $2', 's.end_date >= $1'], args: unknown[] = [q.from, q.to];
      if (!a.perms.has('project.view.archived')) where.push(`p.status <> 'archived'`);
      if (q.projectId) { args.push(q.projectId); where.push(`s.project_id = $${args.length}`); }
      if (q.mine === '1') { args.push(a.userId); where.push(`s.assignee_id = $${args.length}`); }
      const rows = (await tx.query(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY s.start_date, p.name, s.title`, args)).rows;
      // Scheduled inspections share the calendar and lookahead with work items.
      const inspections = await calendarInspections(tx, a, { from: q.from, to: q.to, projectId: q.projectId, mine: q.mine === '1' });
      return { items: rows.map(toItem), inspections };
    });
  });

  app.post('/api/schedule', async (req, reply) => {
    const a = requirePerm(req, 'schedule.manage');
    const b = parse(scheduleCreateSchema, req.body);
    return withTx(db, a, async (tx) => {
      const p = await visibleProject(tx, a, b.projectId);
      if (p.status === 'archived') throw conflict('This project is archived. Restore it to schedule work.', 'archived');
      await checkAssignee(tx, a, b.assigneeId);
      const ins = await tx.query(
        `INSERT INTO schedule_items(id, company_id, project_id, title, start_date, end_date, crew, assignee_id, status, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
        [b.id, a.companyId, b.projectId, b.title, b.startDate, b.endDate, b.crew, b.assigneeId ?? null, b.status, b.notes, a.userId]);
      const r = (await tx.query(`${SELECT} WHERE s.id = $1`, [b.id])).rows[0];
      if (!r) throw conflict('That id is already in use');
      reply.status(ins.rowCount ? 201 : 200);
      return { item: toItem(r) };
    });
  });

  app.patch('/api/schedule/:id', async (req) => {
    const a = requirePerm(req, 'schedule.manage');
    const id = uuidParam((req.params as any).id);
    const b = parse(scheduleUpdateSchema, req.body);
    return withTx(db, a, async (tx) => {
      const cur = await load(tx, a, id);
      if (cur.version !== b.version) throw conflict('Someone else changed this item. Reload to see their changes.', 'stale');
      if (b.projectId) await visibleProject(tx, a, b.projectId);
      await checkAssignee(tx, a, b.assigneeId);
      const start = b.startDate ?? cur.start_date, end = b.endDate ?? cur.end_date;
      if (end < start) throw new HttpError(400, 'End date must be on or after the start date', 'invalid');
      const cols: Record<string, unknown> = {
        project_id: b.projectId, title: b.title, start_date: b.startDate, end_date: b.endDate, crew: b.crew,
        assignee_id: b.assigneeId, status: b.status, notes: b.notes,
      };
      const sets: string[] = [], args: unknown[] = [];
      for (const [k, v] of Object.entries(cols)) if (v !== undefined) { args.push(v); sets.push(`${k} = $${args.length}`); }
      if (sets.length) { args.push(id); await tx.query(`UPDATE schedule_items SET ${sets.join(', ')} WHERE id = $${args.length}`, args); }
      return { item: toItem(await load(tx, a, id)) };
    });
  });

  app.delete('/api/schedule/:id', async (req) => {
    const a = requirePerm(req, 'schedule.manage');
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      await load(tx, a, id);
      await tx.query('UPDATE schedule_items SET deleted_at = now() WHERE id = $1', [id]);
      return { ok: true };
    });
  });

  app.post('/api/schedule/:id/restore', async (req) => {
    const a = requirePerm(req, 'schedule.manage');
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      await tx.query('UPDATE schedule_items SET deleted_at = NULL WHERE id = $1 AND deleted_at IS NOT NULL', [id]);
      return { item: toItem(await load(tx, a, id)) };
    });
  });
}
