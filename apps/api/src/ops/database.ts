import { readdirSync } from 'node:fs';
import pg from 'pg';
import { APP_DB_ROLE } from '../config.js';
import { pgSsl } from '../db/pool.js';

type Ssl = 'off' | 'require' | 'verify';

/** Tables that are not per-company (no row-level security by design). Everything else must be isolated. */
export const SHARED_TABLES = ['users', 'user_identities', 'sessions', 'plans', 'storage_addons', 'feature_addons', 'schema_migrations'];
/** The only table the app may DELETE from: ending a session is a real delete. Business records are soft-deleted. */
const DELETE_ALLOWED = ['sessions'];

async function withClient<T>(url: string, ssl: Ssl, fn: (c: pg.Client) => Promise<T>) {
  const c = new pg.Client({ connectionString: url, ssl: pgSsl(ssl) });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

/**
 * Create the app's database role on a host that provides only an owner login (Render).
 * Idempotent. The role can log in, but cannot bypass row security, create roles or databases.
 */
export async function bootstrapDatabase(adminUrl: string, appPassword: string | undefined, ssl: Ssl, log = console.log) {
  await withClient(adminUrl, ssl, async (c) => {
    const exists = (await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [APP_DB_ROLE])).rowCount;
    if (!exists) {
      if (!appPassword) throw new Error(`Role ${APP_DB_ROLE} does not exist and APP_DB_PASSWORD is not set`);
      await c.query(`CREATE ROLE ${APP_DB_ROLE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`);
      log(`created role ${APP_DB_ROLE}`);
    }
    if (appPassword) await c.query(`ALTER ROLE ${APP_DB_ROLE} WITH LOGIN PASSWORD ${c.escapeLiteral(appPassword)}`);
    const db = (await c.query('SELECT current_database() AS d')).rows[0].d as string;
    await c.query(`GRANT CONNECT ON DATABASE ${c.escapeIdentifier(db)} TO ${APP_DB_ROLE}`);
    // The app never creates objects.
    await c.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC`).catch(() => {});
  });
}

export interface SecurityReport { ok: boolean; checks: { name: string; ok: boolean; detail?: string }[] }

/**
 * Checks that company isolation and delete protection are really in force in this database.
 * Run before every hosted deploy; a failure stops the deploy.
 */
export async function verifySecurity(adminUrl: string, appUrl: string, ssl: Ssl, migrationsDir?: string): Promise<SecurityReport> {
  const checks: SecurityReport['checks'] = [];
  const check = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, ...(detail ? { detail } : {}) });

  await withClient(adminUrl, ssl, async (c) => {
    const role = (await c.query('SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = $1', [APP_DB_ROLE])).rows[0];
    check('app role exists', Boolean(role));
    if (role) {
      check('app role is not a superuser', !role.rolsuper);
      check('app role cannot bypass row security', !role.rolbypassrls);
      check('app role cannot create roles or databases', !role.rolcreaterole && !role.rolcreatedb);
    }
    const tables = (await c.query(`SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) AS owner,
        (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1`)).rows;
    const owned = tables.filter((t) => t.owner === APP_DB_ROLE).map((t) => t.relname);
    check('app role owns no tables', owned.length === 0, owned.join(', ') || undefined);
    const unprotected = tables.filter((t) => !SHARED_TABLES.includes(t.relname) && !(t.relrowsecurity && t.relforcerowsecurity && Number(t.policies) > 0)).map((t) => t.relname);
    check('every company table has forced row-level security', unprotected.length === 0, unprotected.join(', ') || undefined);
    check('company tables found', tables.length > SHARED_TABLES.length, `${tables.length} tables`);
    if (role) {
      const deletable = (await c.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND (has_table_privilege($1, c.oid, 'DELETE') OR has_table_privilege($1, c.oid, 'TRUNCATE'))`, [APP_DB_ROLE])).rows
        .map((r) => r.relname).filter((n) => !DELETE_ALLOWED.includes(n));
      check('app role cannot delete or truncate business records', deletable.length === 0, deletable.join(', ') || undefined);
      const audit = (await c.query(`SELECT has_table_privilege($1, 'audit_log', 'UPDATE') AS u`, [APP_DB_ROLE])).rows[0];
      check('activity log cannot be edited by the app', audit && !audit.u);
    }
    if (migrationsDir) {
      const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql'));
      const applied = new Set((await c.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
      const missing = files.filter((f) => !applied.has(f));
      check('all migrations applied', missing.length === 0, missing.join(', ') || undefined);
    }
  });

  // Behaviour, as the app itself: with no company selected, no company rows are visible.
  await withClient(appUrl, ssl, async (c) => {
    const who = (await c.query('SELECT current_user AS u')).rows[0].u;
    check('app connects as its own role', who === APP_DB_ROLE, who);
    await c.query('BEGIN');
    try {
      await c.query(`SELECT set_config('app.company_id', '', true), set_config('app.user_id', '', true)`);
      const n = Number((await c.query('SELECT (SELECT count(*) FROM projects) + (SELECT count(*) FROM photos) + (SELECT count(*) FROM companies) AS n')).rows[0].n);
      check('nothing is visible without a company context', n === 0, n ? `${n} rows visible` : undefined);
      const del = await c.query('DELETE FROM projects').then(() => 'allowed', (e: Error) => e.message);
      check('deleting records is refused by the database', /permission denied/.test(del), del === 'allowed' ? 'DELETE succeeded' : undefined);
    } finally { await c.query('ROLLBACK'); }
  });

  return { ok: checks.every((x) => x.ok), checks };
}
