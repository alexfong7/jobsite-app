import type { FastifyInstance } from 'fastify';
import { projectCreateSchema, projectUpdateSchema } from '@jobsite/shared';
import type { Project } from '@jobsite/shared';
import { z } from 'zod';
import type { Db, Tx } from '../db/pool.js';
import { withTx } from '../db/pool.js';
import { conflict, notFound, parse, requirePerm, uuidParam } from '../lib/http.js';

const SELECT = `
  SELECT p.*, (SELECT count(*) FROM photos ph WHERE ph.project_id = p.id AND ph.deleted_at IS NULL) AS photo_count,
         (SELECT max(coalesce(taken_at, created_at)) FROM photos ph WHERE ph.project_id = p.id AND ph.deleted_at IS NULL) AS last_photo_at
  FROM projects p`;

export const toProject = (r: Record<string, any>): Project => ({
  id: r.id, name: r.name, address: r.address, client: r.client, type: r.type, phase: r.phase, status: r.status,
  startDate: r.start_date, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
  archivedAt: r.archived_at ? r.archived_at.toISOString() : null, version: r.version,
  photoCount: Number(r.photo_count ?? 0), lastPhotoAt: r.last_photo_at ? r.last_photo_at.toISOString() : null,
});

export async function getProject(tx: Tx, id: string) {
  const r = (await tx.query(`${SELECT} WHERE p.id = $1`, [id])).rows[0];
  if (!r) throw notFound('Project not found');
  return toProject(r);
}

/** A project this person may see. Archived projects are hidden from roles without that permission. */
export async function visibleProject(tx: Tx, a: { perms: ReadonlySet<string> }, id: string) {
  const p = await getProject(tx, id);
  if (p.status === 'archived' && !a.perms.has('project.view.archived')) throw notFound('Project not found');
  return p;
}

export function projectRoutes(app: FastifyInstance, db: Db) {
  app.get('/api/projects', async (req) => {
    const a = requirePerm(req, 'project.view');
    const q = parse(z.object({ status: z.enum(['pre', 'active', 'archived', 'all', 'current']).default('current'), q: z.string().max(100).optional() }), req.query);
    return withTx(db, a, async (tx) => {
      const where: string[] = [], args: unknown[] = [];
      if (q.status === 'current') where.push(`p.status <> 'archived'`);
      else if (q.status !== 'all') { args.push(q.status); where.push(`p.status = $${args.length}`); }
      // Field staff see only current work.
      if (!a.perms.has('project.view.archived')) where.push(`p.status <> 'archived'`);
      if (q.q) { args.push(`%${q.q.replace(/[%_\\]/g, (c) => '\\' + c)}%`); where.push(`(p.name ILIKE $${args.length} OR p.client ILIKE $${args.length} OR p.address ILIKE $${args.length})`); }
      const rows = (await tx.query(`${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.status = 'archived', p.updated_at DESC`, args)).rows;
      return { projects: rows.map(toProject) };
    });
  });

  app.get('/api/projects/:id', async (req) => {
    const a = requirePerm(req, 'project.view');
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      const p = await getProject(tx, id);
      if (p.status === 'archived' && !a.perms.has('project.view.archived')) throw notFound('Project not found');
      return { project: p };
    });
  });

  // Idempotent create: the client supplies the id, so a retry after a dropped connection is safe.
  app.post('/api/projects', async (req, reply) => {
    const a = requirePerm(req, 'project.create');
    const b = parse(projectCreateSchema, req.body);
    return withTx(db, a, async (tx) => {
      const ins = await tx.query(
        `INSERT INTO projects(id, company_id, name, address, client, type, status, start_date, created_by, phase)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (id) DO NOTHING`,
        [b.id, a.companyId, b.name, b.address, b.client, b.type, b.status, b.startDate ?? null, a.userId, b.status === 'pre' ? 'Pre-construction' : 'Getting started'],
      ).catch((e) => { throw e.code === '42501' ? conflict('That id is already in use') : e; });
      const existing = (await tx.query('SELECT 1 FROM projects WHERE id = $1', [b.id])).rowCount;
      if (!existing) throw conflict('That id is already in use'); // exists in another company (hidden by RLS)
      reply.status(ins.rowCount ? 201 : 200);
      return { project: await getProject(tx, b.id) };
    });
  });

  // Optimistic concurrency: the client sends the version it edited; a stale edit is refused, never silently overwritten.
  app.patch('/api/projects/:id', async (req) => {
    const a = requirePerm(req, 'project.edit');
    const id = uuidParam((req.params as any).id);
    const b = parse(projectUpdateSchema, req.body);
    return withTx(db, a, async (tx) => {
      const cur = await getProject(tx, id);
      if (cur.status === 'archived') throw conflict('Restore this project before editing it', 'archived');
      if (cur.version !== b.version) throw conflict('Someone else changed this project. Reload to see their changes.', 'stale');
      const cols: Record<string, unknown> = { name: b.name, address: b.address, client: b.client, type: b.type, phase: b.phase, status: b.status, start_date: b.startDate };
      const sets: string[] = [], args: unknown[] = [];
      for (const [k, v] of Object.entries(cols)) if (v !== undefined) { args.push(v); sets.push(`${k} = $${args.length}`); }
      if (sets.length) { args.push(id); await tx.query(`UPDATE projects SET ${sets.join(', ')} WHERE id = $${args.length}`, args); }
      return { project: await getProject(tx, id) };
    });
  });

  for (const [path, to] of [['archive', 'archived'], ['restore', 'active']] as const) {
    app.post(`/api/projects/:id/${path}`, async (req) => {
      const a = requirePerm(req, 'project.archive');
      const id = uuidParam((req.params as any).id);
      return withTx(db, a, async (tx) => {
        const cur = await getProject(tx, id);
        if ((to === 'archived') === (cur.status === 'archived')) return { project: cur }; // already there: idempotent
        await tx.query(`UPDATE projects SET status = $1, archived_at = ${to === 'archived' ? 'now()' : 'NULL'} WHERE id = $2`, [to, id]);
        return { project: await getProject(tx, id) };
      });
    });
  }
}
