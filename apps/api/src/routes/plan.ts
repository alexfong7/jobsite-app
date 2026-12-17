import type { FastifyInstance } from 'fastify';
import { planChangeSchema } from '@jobsite/shared';
import type { PlanCatalog } from '@jobsite/shared';
import type { Db, Tx } from '../db/pool.js';
import { withTx } from '../db/pool.js';
import { conflict, HttpError, notFound, parse, requireAuth, requirePerm, uuidParam } from '../lib/http.js';
import { checkStorageAlerts, companyPlan, storageUsage } from '../lib/plan.js';

/*
 * Plan, storage and notifications. Billing is NOT connected: changing plan or extra storage here
 * is simulated for local development, costs nothing, and is recorded in the activity log.
 * No automatic overage charges and no automatic deletion, ever.
 */
async function catalog(tx: Tx): Promise<PlanCatalog> {
  const plans = (await tx.query('SELECT * FROM plans WHERE active ORDER BY sort')).rows;
  const addons = (await tx.query('SELECT * FROM storage_addons WHERE active ORDER BY sort')).rows;
  const features = (await tx.query('SELECT * FROM feature_addons ORDER BY sort')).rows;
  return {
    plans: plans.map((p) => ({ id: p.id, name: p.name, priceCents: p.price_cents, maxUsers: p.max_users, storageBytes: Number(p.storage_bytes) })),
    storageAddons: addons.map((a) => ({ id: a.id, bytes: Number(a.storage_bytes), priceCents: a.price_cents })),
    featureAddons: features.map((f) => ({ id: f.id, name: f.name, description: f.description, priceNote: f.price_note, available: f.available })),
  };
}

export function planRoutes(app: FastifyInstance, db: Db) {
  /** Public: plan names, prices and limits for the sign-up page. */
  app.get('/api/plans', async () => withTx(db, { userId: null, companyId: null }, async (tx) => ({ plans: (await catalog(tx)).plans })));

  app.get('/api/plan', async (req) => {
    const a = requirePerm(req, 'storage.view');
    return withTx(db, a, async (tx) => ({ current: await companyPlan(tx), catalog: await catalog(tx), simulated: true }));
  });

  app.put('/api/plan', async (req) => {
    const a = requirePerm(req, 'plan.manage');
    const b = parse(planChangeSchema, req.body);
    return withTx(db, a, async (tx) => {
      const plan = (await tx.query('SELECT * FROM plans WHERE id = $1 AND active', [b.planId])).rows[0];
      if (!plan) throw new HttpError(400, 'Unknown plan', 'invalid');
      const known = new Set((await tx.query('SELECT id FROM storage_addons WHERE active')).rows.map((r) => r.id));
      const addons: Record<string, number> = {};
      for (const [id, n] of Object.entries(b.storageAddons)) {
        if (!known.has(id)) throw new HttpError(400, `Unknown storage add-on: ${id}`, 'invalid');
        if (n > 0) addons[id] = n;
      }
      const cur = await companyPlan(tx);
      if (cur.users > plan.max_users) {
        throw conflict(`${plan.name} allows ${plan.max_users} user${plan.max_users > 1 ? 's' : ''}; you have ${cur.users}. Remove people first.`, 'user_limit');
      }
      await tx.query(`UPDATE invites SET revoked_at = now() WHERE company_id = app_company_id() AND accepted_at IS NULL AND revoked_at IS NULL
        AND $1 <= (SELECT count(*) FROM memberships WHERE company_id = app_company_id() AND removed_at IS NULL)`, [plan.max_users]);
      await tx.query('UPDATE companies SET plan_id = $1, storage_addons = $2 WHERE id = app_company_id()', [b.planId, addons]);
      await checkStorageAlerts(tx, (m) => req.log.info(m));
      return { current: await companyPlan(tx), usage: await storageUsage(tx), simulated: true };
    });
  });

  app.get('/api/storage', async (req) => {
    const a = requirePerm(req, 'storage.view');
    return withTx(db, a, async (tx) => ({ usage: await storageUsage(tx) }));
  });

  /** Notifications this person is allowed to see. */
  app.get('/api/notifications', async (req) => {
    const a = requireAuth(req);
    return withTx(db, a, async (tx) => {
      const rows = (await tx.query(`SELECT * FROM notifications WHERE dismissed_at IS NULL ORDER BY created_at DESC LIMIT 20`)).rows;
      return { notifications: rows.filter((r) => a.perms.has(r.permission)).map((r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, createdAt: r.created_at.toISOString() })) };
    });
  });

  /** Dismissing hides it for the company; the 95% and 100% alerts still arrive if usage keeps rising. */
  app.post('/api/notifications/:id/dismiss', async (req) => {
    const a = requireAuth(req);
    const id = uuidParam((req.params as any).id);
    return withTx(db, a, async (tx) => {
      const r = (await tx.query('SELECT permission FROM notifications WHERE id = $1 AND dismissed_at IS NULL', [id])).rows[0];
      if (!r || !a.perms.has(r.permission)) throw notFound('Notification not found');
      await tx.query('UPDATE notifications SET dismissed_at = now(), dismissed_by = $1 WHERE id = $2', [a.userId, id]);
      return { ok: true };
    });
  });
}
