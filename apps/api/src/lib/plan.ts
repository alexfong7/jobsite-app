import { randomUUID } from 'node:crypto';
import type { CompanyPlan, StorageUsage } from '@jobsite/shared';
import type { Tx } from '../db/pool.js';
import { conflict } from './http.js';

/*
 * Plans, allowances and storage use. Prices, user limits and allowances are rows in the plans,
 * storage_addons and feature_addons tables, never constants in code.
 *
 * What counts toward storage: the original files a customer uploaded (photos, receipts, invoice
 * files, documents, inspection files), in every project including archived ones, until they are
 * removed. What does not count: thumbnails, previews and backups we make, and removed items
 * waiting out their restore period.
 */

export const ALERT_LEVELS = [80, 95, 100] as const;

export async function companyPlan(tx: Tx): Promise<CompanyPlan> {
  const c = (await tx.query(
    `SELECT c.plan_id, c.storage_addons, c.feature_addons, p.name, p.price_cents, p.max_users, p.storage_bytes
     FROM companies c JOIN plans p ON p.id = c.plan_id WHERE c.id = app_company_id()`)).rows[0];
  const addonRows = (await tx.query('SELECT id, storage_bytes, price_cents FROM storage_addons')).rows;
  const counts = (c.storage_addons || {}) as Record<string, number>;
  const storageAddons = addonRows.filter((r) => (counts[r.id] ?? 0) > 0)
    .map((r) => ({ id: r.id, bytes: Number(r.storage_bytes), priceCents: r.price_cents, quantity: counts[r.id]! }));
  const extraBytes = storageAddons.reduce((s, x) => s + x.bytes * x.quantity, 0);
  const extraCents = storageAddons.reduce((s, x) => s + x.priceCents * x.quantity, 0);
  const users = Number((await tx.query(`SELECT count(*) FROM memberships WHERE company_id = app_company_id() AND removed_at IS NULL`)).rows[0].count);
  const pending = Number((await tx.query(`SELECT count(*) FROM invites WHERE company_id = app_company_id() AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()`)).rows[0].count);
  return {
    plan: { id: c.plan_id, name: c.name, priceCents: c.price_cents, maxUsers: c.max_users, storageBytes: Number(c.storage_bytes) },
    storageAddons, featureAddons: c.feature_addons,
    allowanceBytes: Number(c.storage_bytes) + extraBytes,
    monthlyCents: c.price_cents + extraCents,
    users, pendingInvites: pending,
  };
}

/** Refuse a new invite or join that would go over the plan's user limit. */
export async function assertSeatAvailable(tx: Tx, includePendingInvites: boolean) {
  const p = await companyPlan(tx);
  const used = p.users + (includePendingInvites ? p.pendingInvites : 0);
  if (used >= p.plan.maxUsers) {
    throw conflict(p.plan.maxUsers === 1
      ? `The ${p.plan.name} plan is for one person. Switch to a plan with more users to invite your team.`
      : `The ${p.plan.name} plan includes up to ${p.plan.maxUsers} users${includePendingInvites && p.pendingInvites ? ' (pending invites count)' : ''}. Remove someone, cancel an invite or change plan.`, 'user_limit');
  }
}

const CATEGORY_SQL = `
  SELECT 'photos' AS category, project_id, bytes FROM photos WHERE deleted_at IS NULL
  UNION ALL SELECT 'receipts', project_id, bytes FROM receipts WHERE deleted_at IS NULL
  UNION ALL SELECT 'invoices', project_id, file_bytes FROM invoices WHERE deleted_at IS NULL AND file_bytes IS NOT NULL
  UNION ALL SELECT 'documents', project_id, bytes FROM documents WHERE deleted_at IS NULL
  UNION ALL SELECT 'inspections', i.project_id, f.bytes FROM inspection_files f JOIN inspections i ON i.id = f.inspection_id
    WHERE f.deleted_at IS NULL AND i.deleted_at IS NULL`;

export async function usedBytes(tx: Tx): Promise<number> {
  return Number((await tx.query(`SELECT coalesce(sum(bytes), 0) AS b FROM (${CATEGORY_SQL}) x`)).rows[0].b);
}

export async function storageUsage(tx: Tx): Promise<StorageUsage> {
  const plan = await companyPlan(tx);
  const byCat = (await tx.query(`SELECT category, coalesce(sum(bytes),0) AS b, count(*) AS n FROM (${CATEGORY_SQL}) x GROUP BY category`)).rows;
  const byProject = (await tx.query(
    `SELECT p.id, p.name, p.status, coalesce(sum(x.bytes),0) AS b, count(x.bytes) AS n
     FROM projects p LEFT JOIN (${CATEGORY_SQL}) x ON x.project_id = p.id
     GROUP BY p.id ORDER BY b DESC, p.name`)).rows;
  const general = (await tx.query(`SELECT coalesce(sum(bytes),0) AS b, count(*) AS n FROM (${CATEGORY_SQL}) x WHERE project_id IS NULL`)).rows[0];
  const used = byCat.reduce((s, r) => s + Number(r.b), 0);
  return {
    usedBytes: used,
    allowanceBytes: plan.allowanceBytes,
    percent: plan.allowanceBytes ? Math.round((used / plan.allowanceBytes) * 1000) / 10 : 0,
    categories: ['photos', 'receipts', 'invoices', 'documents', 'inspections'].map((c) => {
      const r = byCat.find((x) => x.category === c);
      return { category: c as StorageUsage['categories'][number]['category'], bytes: Number(r?.b ?? 0), files: Number(r?.n ?? 0) };
    }),
    projects: byProject.map((r) => ({ id: r.id, name: r.name, status: r.status, bytes: Number(r.b), files: Number(r.n) })),
    unassigned: { bytes: Number(general.b), files: Number(general.n) },
    plan,
  };
}

const ALERT_TEXT: Record<number, [string, string]> = {
  80: ['Storage is 80% full', 'You have used 80% of your storage. Nothing will be deleted or charged automatically. You can add storage, export and remove finished projects, or remove files you no longer need.'],
  95: ['Storage is 95% full', 'You have used 95% of your storage. Nothing will be deleted or charged automatically. Add storage or free up space soon.'],
  100: ['Storage is full', 'You have used all of your storage. Uploads still work for now so nothing from the field is lost, but please add storage or free up space. Nothing is charged or deleted automatically.'],
};

/**
 * Called after anything that changes stored bytes. Raises an in-app notification the first time
 * usage crosses 80%, 95% and 100%; lowers the recorded level when usage falls, so a later
 * crossing alerts again. No email is sent (no email service is approved): logged as simulated.
 */
export async function checkStorageAlerts(tx: Tx, log?: (msg: string) => void): Promise<number | null> {
  const c = (await tx.query(`SELECT storage_alert_level FROM companies WHERE id = app_company_id() FOR UPDATE`)).rows[0];
  const plan = await companyPlan(tx);
  const pct = plan.allowanceBytes ? ((await usedBytes(tx)) / plan.allowanceBytes) * 100 : 0;
  const level = [...ALERT_LEVELS].reverse().find((l) => pct >= l) ?? 0;
  if (level === c.storage_alert_level) return null;
  await tx.query('UPDATE companies SET storage_alert_level = $1 WHERE id = app_company_id()', [level]);
  if (level > c.storage_alert_level) {
    const [title, body] = ALERT_TEXT[level]!;
    // Older storage alerts are superseded by the new one.
    await tx.query(`UPDATE notifications SET dismissed_at = now() WHERE company_id = app_company_id() AND kind LIKE 'storage.%' AND dismissed_at IS NULL`);
    await tx.query(`INSERT INTO notifications(id, company_id, kind, title, body, permission) VALUES ($1, app_company_id(), $2, $3, $4, 'storage.view')`,
      [randomUUID(), `storage.${level}`, title, body]);
    log?.(`[simulated email] storage alert ${level}% for company (no email service connected)`);
    return level;
  }
  // Usage dropped: clear alerts above the new level.
  await tx.query(`UPDATE notifications SET dismissed_at = now() WHERE company_id = app_company_id() AND kind LIKE 'storage.%' AND dismissed_at IS NULL
    AND split_part(kind, '.', 2)::int > $1`, [level]);
  return null;
}
