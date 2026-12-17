import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { DEFAULT_PERMISSIONS, inviteSchema, memberRoleSchema, PERMISSIONS, resolvePermissions, ROLES } from '@jobsite/shared';
import type { RoleOverrides } from '@jobsite/shared';
import type { AuditEntry } from '@jobsite/shared';
import { z } from 'zod';
import { newToken, sha256 } from '../auth/session.js';
import type { Db, Tx } from '../db/pool.js';
import { withTx } from '../db/pool.js';
import { conflict, notFound, parse, requirePerm, uuidParam } from '../lib/http.js';

const INVITE_DAYS = 7;

async function ownerCount(tx: Tx) {
  return Number((await tx.query(`SELECT count(*) FROM memberships WHERE company_id = app_company_id() AND role = 'owner' AND removed_at IS NULL`)).rows[0].count);
}

export function memberRoutes(app: FastifyInstance, db: Db, publicOrigin: string) {
  app.get('/api/members', async (req) => {
    const a = requirePerm(req, 'member.view');
    return withTx(db, a, async (tx) => {
      const rows = (await tx.query(`SELECT m.user_id, u.name, u.email, m.role, m.created_at FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.company_id = app_company_id() AND m.removed_at IS NULL ORDER BY m.role = 'owner' DESC, u.name`)).rows;
      return { members: rows.map((r) => ({ userId: r.user_id, name: r.name, email: r.email, role: r.role, joinedAt: r.created_at.toISOString() })) };
    });
  });

  app.get('/api/invites', async (req) => {
    const a = requirePerm(req, 'member.manage');
    return withTx(db, a, async (tx) => {
      const rows = (await tx.query(`SELECT id, email, role, created_at, expires_at FROM invites
        WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at DESC`)).rows;
      return { invites: rows.map((r) => ({ id: r.id, email: r.email, role: r.role, createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString() })) };
    });
  });

  /** Returns the invite link once. Only its hash is stored, so it cannot be shown again. */
  app.post('/api/invites', async (req, reply) => {
    const a = requirePerm(req, 'member.manage');
    const b = parse(inviteSchema, req.body);
    const token = newToken(), id = randomUUID();
    return withTx(db, a, async (tx) => {
      const already = (await tx.query(`SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.company_id = app_company_id() AND u.email = $1 AND m.removed_at IS NULL`, [b.email])).rowCount;
      if (already) throw conflict('That person is already on your team');
      await tx.query(`UPDATE invites SET revoked_at = now() WHERE email = $1 AND accepted_at IS NULL AND revoked_at IS NULL`, [b.email]);
      const exp = new Date(Date.now() + INVITE_DAYS * 864e5);
      await tx.query(`INSERT INTO invites(id, company_id, email, role, token_hash, created_by, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [id, a.companyId, b.email, b.role, sha256(token), a.userId, exp]);
      reply.status(201);
      return { invite: { id, email: b.email, role: b.role, createdAt: new Date().toISOString(), expiresAt: exp.toISOString(), link: `${publicOrigin}/join#${token}` } };
    });
  });

  app.delete('/api/invites/:id', async (req) => {
    const a = requirePerm(req, 'member.manage');
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      const r = await tx.query('UPDATE invites SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL AND accepted_at IS NULL', [id]);
      if (!r.rowCount) throw notFound('Invite not found');
      return { ok: true };
    });
  });

  app.patch('/api/members/:userId', async (req) => {
    const a = requirePerm(req, 'member.manage');
    const uid = uuidParam((req.params as any).userId);
    const b = parse(memberRoleSchema, req.body);
    return withTx(db, a, async (tx) => {
      const m = (await tx.query(`SELECT role FROM memberships WHERE company_id = app_company_id() AND user_id = $1 AND removed_at IS NULL FOR UPDATE`, [uid])).rows[0];
      if (!m) throw notFound('Member not found');
      if (m.role === 'owner' && b.role !== 'owner' && (await ownerCount(tx)) <= 1) throw conflict('Every company needs at least one owner', 'last_owner');
      await tx.query(`UPDATE memberships SET role = $1 WHERE company_id = app_company_id() AND user_id = $2`, [b.role, uid]);
      return { ok: true };
    });
  });

  app.post('/api/members/:userId/remove', async (req) => {
    const a = requirePerm(req, 'member.manage');
    const uid = uuidParam((req.params as any).userId);
    return withTx(db, a, async (tx) => {
      const m = (await tx.query(`SELECT role FROM memberships WHERE company_id = app_company_id() AND user_id = $1 AND removed_at IS NULL FOR UPDATE`, [uid])).rows[0];
      if (!m) throw notFound('Member not found');
      if (m.role === 'owner' && (await ownerCount(tx)) <= 1) throw conflict('Every company needs at least one owner', 'last_owner');
      await tx.query(`UPDATE memberships SET removed_at = now() WHERE company_id = app_company_id() AND user_id = $1`, [uid]);
      // Their sessions in this company stop working on the next request (loadAuth checks membership);
      // delete them now as well.
      await tx.query(`DELETE FROM sessions WHERE user_id = $1 AND company_id = app_company_id()`, [uid]);
      return { ok: true };
    });
  });

  /**
   * Role permissions for this company: the defaults plus any adjustments. Only owners can change
   * them. There is no screen for changing them yet; the API is here so it can be added without
   * reworking anything (founder requirement: roles must be expandable and configurable).
   */
  app.get('/api/company/permissions', async (req) => {
    const a = requirePerm(req, 'member.view');
    return withTx(db, a, async (tx) => {
      const o = (await tx.query('SELECT role_permissions FROM companies WHERE id = $1', [a.companyId])).rows[0].role_permissions as RoleOverrides;
      return { permissions: PERMISSIONS, defaults: DEFAULT_PERMISSIONS, overrides: o, resolved: Object.fromEntries(ROLES.map((r) => [r, resolvePermissions(r, o)])) };
    });
  });

  app.put('/api/company/permissions', async (req) => {
    const a = requirePerm(req, 'company.settings');
    const list = z.array(z.enum(PERMISSIONS)).max(PERMISSIONS.length).optional();
    const entry = z.object({ grant: list, revoke: list }).strict();
    const b = parse(z.object({ owner: entry.optional(), office: entry.optional(), field: entry.optional() }).strict(), req.body);
    return withTx(db, a, async (tx) => {
      await tx.query('UPDATE companies SET role_permissions = $1 WHERE id = $2', [b, a.companyId]);
      return { overrides: b, resolved: Object.fromEntries(ROLES.map((r) => [r, resolvePermissions(r, b)])) };
    });
  });

  app.get('/api/audit', async (req) => {
    const a = requirePerm(req, 'audit.view');
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(200).default(100), entityId: z.string().max(64).optional() }), req.query);
    return withTx(db, a, async (tx) => {
      const args: unknown[] = [q.limit];
      let where = '';
      if (q.entityId) { args.push(q.entityId); where = `WHERE l.entity_id = $2`; }
      const rows = (await tx.query(`SELECT l.*, u.name AS actor_name FROM audit_log l LEFT JOIN users u ON u.id = l.actor_id ${where} ORDER BY l.id DESC LIMIT $1`, args)).rows;
      return { entries: rows.map(summarise) };
    });
  });
}

function summarise(r: Record<string, any>): AuditEntry {
  const after = r.after || {}, before = r.before || {};
  const what: Record<string, string> = {
    projects: 'project', photos: 'photo', memberships: 'team member', invites: 'invite',
    receipts: 'receipt', invoices: 'invoice', schedule_items: 'schedule item', documents: 'document', companies: 'company settings',
  };
  const verb: Record<string, string> = { insert: 'Added', update: 'Edited', delete: 'Removed', restore: 'Restored', review: 'Reviewed', status: 'Updated' };
  const money = (c: unknown) => (c == null ? '' : ` $${(Number(c) / 100).toFixed(2)}`);
  let summary = `${r.action} ${what[r.entity] || r.entity}`;
  if (r.entity === 'projects') {
    const name = after.name || before.name;
    if (r.action === 'insert') summary = `Created project "${name}"`;
    else if (r.action === 'archive') summary = `Archived project "${name}"`;
    else if (r.action === 'restore') summary = `Restored project "${name}"`;
    else {
      const changed = Object.keys(after).filter((k) => !['updated_at', 'version'].includes(k) && JSON.stringify(after[k]) !== JSON.stringify(before[k]));
      summary = `Edited project "${name}" (${changed.join(', ') || 'no visible change'})`;
    }
  } else if (r.entity === 'photos') {
    const label = after.caption ? `"${String(after.caption).slice(0, 40)}"` : `(${after.tag})`;
    summary = { insert: `Added photo ${label}`, delete: `Removed photo ${label}`, restore: `Restored photo ${label}` }[r.action as string] || `Edited photo ${label}`;
  } else if (r.entity === 'memberships') {
    summary = r.action === 'insert' ? `Joined as ${after.role}` : after.removed_at && !before.removed_at ? 'Removed from team' : `Role changed from ${before.role} to ${after.role}`;
  } else if (r.entity === 'invites') {
    summary = r.action === 'insert' ? `Invited ${after.email} as ${after.role}` : after.accepted_at && !before.accepted_at ? `${after.email} accepted invite` : `Revoked invite for ${after.email}`;
  }
  else if (r.entity === 'receipts') {
    const label = `${after.vendor ? `"${after.vendor}"` : 'receipt'}${money(after.amount_cents)}`;
    summary = r.action === 'insert' ? `Added receipt ${label}` : r.action === 'review' ? `Reviewed receipt ${label}` : `${verb[r.action] || 'Edited'} receipt ${label}`;
  } else if (r.entity === 'invoices') {
    const label = `"${after.vendor}${after.invoice_number ? ' #' + after.invoice_number : ''}"${money(after.amount_cents)}`;
    summary = r.action === 'status' ? `Invoice ${label}: ${before.status} → ${after.status}` : `${verb[r.action] || 'Edited'} invoice ${label}`;
  } else if (r.entity === 'schedule_items') {
    summary = `${verb[r.action] || 'Edited'} schedule item "${after.title}" (${after.start_date}${after.end_date !== after.start_date ? ' to ' + after.end_date : ''})`;
  } else if (r.entity === 'documents') {
    summary = `${verb[r.action] || 'Edited'} document "${after.title}"`;
  } else if (r.entity === 'companies') {
    summary = JSON.stringify(after.role_permissions) !== JSON.stringify(before.role_permissions) ? 'Changed role permissions' : 'Edited company settings';
  }
  return { id: Number(r.id), at: r.at.toISOString(), actor: r.actor_name ?? null, entity: r.entity, entityId: r.entity_id, action: r.action, summary };
}
