import pg from 'pg';

// Return DATE columns as plain 'YYYY-MM-DD' strings, never shifted through a time zone.
pg.types.setTypeParser(1082, (v) => v);
// bigint counts/bytes fit comfortably in a JS number for our sizes.
pg.types.setTypeParser(20, (v) => Number(v));

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

export interface RequestContext {
  userId: string | null;
  companyId: string | null;
  inviteTokenHash?: string;
}

/** TLS settings for PostgreSQL. 'off' is for a private network (Render's internal address, local). Otherwise certificates are verified. */
export const pgSsl = (mode: 'off' | 'require' | 'verify' = 'off') => (mode === 'off' ? undefined : { rejectUnauthorized: true });

export function createPool(url: string, ssl: 'off' | 'require' | 'verify' = 'off'): Db {
  const pool = new pg.Pool({ connectionString: url, ssl: pgSsl(ssl), max: 10, idleTimeoutMillis: 30_000 });
  // An idle connection dropped by the database (restart, failover) must not crash the server;
  // the pool discards it and opens a new one on the next request.
  pool.on('error', (err) => { console.error(`database connection lost: ${err.message}`); });
  return pool;
}

/**
 * Run fn inside one transaction with the tenant context set for row-level security.
 * set_config(..., true) is transaction-local, so context can never leak between requests
 * that share a pooled connection.
 */
export async function withTx<T>(db: Db, ctx: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.invite_token_hash', $3, true)`,
      [ctx.userId ?? '', ctx.companyId ?? '', ctx.inviteTokenHash ?? ''],
    );
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
