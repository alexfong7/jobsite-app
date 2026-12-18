import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { loadConfig } from '../config.js';
import { pgSsl } from './pool.js';

// Next to the bundle when built (dist/migrations, also from dist/chunks); in the source tree in development (src/db → ../../migrations).
const here = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS = [resolve(here, 'migrations'), resolve(here, '../migrations'), resolve(here, '../../migrations')].find((p) => existsSync(p)) ?? resolve(here, '../../migrations');

/** Plain-SQL migrations, applied in filename order, each in its own transaction. */
export async function migrate(adminUrl: string, log = console.log, ssl: 'off' | 'require' | 'verify' = 'off') {
  const client = new pg.Client({ connectionString: adminUrl, ssl: pgSsl(ssl) });
  await client.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await client.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(file)) continue;
      await client.query('BEGIN');
      try {
        await client.query(readFileSync(resolve(MIGRATIONS, file), 'utf8'));
        await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        log(`applied ${file}`);
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`migration ${file} failed: ${(e as Error).message}`);
      }
    }
  } finally {
    await client.end();
  }
}

// Run directly (npm run migrate), not when bundled into the server or ops tool.
if (/[\\/]migrate\.[tj]s$/.test(process.argv[1] ?? '')) {
  const cfg = loadConfig();
  migrate(cfg.databaseAdminUrl, console.log, cfg.databaseSsl).then(
    () => console.log('migrations up to date'),
    (e) => { console.error(e.message); process.exit(1); },
  );
}
