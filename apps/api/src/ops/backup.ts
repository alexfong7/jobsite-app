import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { closeSync, copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import pg from 'pg';
import { APP_DB_ROLE, type Config, repoRoot } from '../config.js';
import { pgSsl } from '../db/pool.js';
import { MIGRATIONS } from '../db/migrate.js';
import { bootstrapDatabase, verifySecurity } from './database.js';

/*
 * Encrypted logical backups, independent of the hosting provider's own backups.
 *
 *   file  = "BTBK" | version(1) | salt(16) | iv(12) | AES-256-GCM ciphertext | tag(16)
 *   key   = HKDF-SHA256(BACKUP_ENCRYPTION_KEY, salt, "buildtandem-backup-v1")
 *   manifest (JSON, next to the file) = sha256 of the encrypted file, size, migrations, row counts
 *
 * The backups bucket is separate from the files bucket and uses its own write-only-ish key;
 * Object Lock on that bucket stops a leaked key from deleting history.
 */

const MAGIC = Buffer.from('BTBK');
const VERSION = 1;
const HEADER = MAGIC.length + 1 + 16 + 12;
const TAG = 16;

type Ssl = Config['databaseSsl'];

export interface Manifest {
  format: 'buildtandem-backup'; version: number; createdAt: string; key: string;
  sha256: string; bytes: number; migrations: string[]; rowCounts: Record<string, number>; deployEnv: string; appVersion: string | null;
}

// ---------- where backups live ----------

interface BackupTarget {
  putFile(key: string, path: string, contentType: string): Promise<void>;
  getFile(key: string, path: string): Promise<boolean>;
  list(prefix: string): Promise<string[]>;
}

class S3Target implements BackupTarget {
  private s3: S3Client;
  constructor(private bucket: string, opts: { endpoint?: string; region: string; accessKeyId: string; secretAccessKey: string }) {
    this.s3 = new S3Client({
      region: opts.region, endpoint: opts.endpoint, forcePathStyle: Boolean(opts.endpoint),
      credentials: { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey },
      requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }
  async putFile(key: string, path: string, contentType: string) {
    const md5 = createHash('md5');
    for await (const c of createReadStream(path)) md5.update(c as Buffer);
    // Single upload; fine to 5 GB. Past that, switch to multipart (documented in the runbook).
    await this.s3.send(new PutObjectCommand({
      Bucket: this.bucket, Key: key, Body: createReadStream(path), ContentLength: statSync(path).size,
      ContentType: contentType, ContentMD5: md5.digest('base64'),
    }));
  }
  async getFile(key: string, path: string) {
    try {
      const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      await pipeline(r.Body as NodeJS.ReadableStream, createWriteStream(path));
      return true;
    } catch (e) {
      const err = e as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (err.name === 'NoSuchKey' || err.$metadata?.httpStatusCode === 404) return false;
      throw e;
    }
  }
  async list(prefix: string) {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const r = await this.s3.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }));
      for (const o of r.Contents ?? []) if (o.Key) keys.push(o.Key);
      token = r.IsTruncated ? r.NextContinuationToken : undefined;
    } while (token);
    return keys;
  }
}

/** Development only: backups on local disk. */
class LocalTarget implements BackupTarget {
  constructor(private dir: string) {}
  async putFile(key: string, path: string) { const to = join(this.dir, key); mkdirSync(dirname(to), { recursive: true }); copyFileSync(path, to); }
  async getFile(key: string, path: string) { const from = join(this.dir, key); if (!existsSync(from)) return false; copyFileSync(from, path); return true; }
  async list(prefix: string) {
    const out: string[] = [];
    const walk = (d: string) => { if (!existsSync(d)) return; for (const f of readdirSync(d, { withFileTypes: true })) f.isDirectory() ? walk(join(d, f.name)) : out.push(join(d, f.name).slice(this.dir.length + 1)); };
    walk(this.dir);
    return out.filter((k) => k.startsWith(prefix));
  }
}

export function backupSettings(cfg: Config) {
  const secret = process.env.BACKUP_ENCRYPTION_KEY || (cfg.env === 'production' ? '' : 'dev-only-backup-key-not-secret-0123456789');
  if (secret.length < 32) throw new Error('BACKUP_ENCRYPTION_KEY must be set (32+ characters)');
  const bucket = process.env.BACKUP_S3_BUCKET;
  let target: BackupTarget;
  if (bucket) {
    const s3 = cfg.storage.driver === 's3' ? cfg.storage : undefined;
    const accessKeyId = process.env.BACKUP_S3_ACCESS_KEY_ID || '';
    const secretAccessKey = process.env.BACKUP_S3_SECRET_ACCESS_KEY || '';
    if (!accessKeyId || !secretAccessKey) throw new Error('BACKUP_S3_BUCKET needs BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY');
    target = new S3Target(bucket, {
      endpoint: process.env.BACKUP_S3_ENDPOINT || s3?.endpoint, region: process.env.BACKUP_S3_REGION || s3?.region || 'auto', accessKeyId, secretAccessKey,
    });
  } else {
    if (cfg.env === 'production') throw new Error('BACKUP_S3_BUCKET must be set in hosted environments');
    target = new LocalTarget(resolve(process.env.LOCAL_BACKUP_DIR || resolve(repoRoot(), '.data/backups')));
  }
  return { secret, target };
}

// ---------- encryption ----------

function deriveKey(secret: string, salt: Buffer) {
  return Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), salt, 'buildtandem-backup-v1', 32));
}

function hashing(hash: ReturnType<typeof createHash>, counter: { bytes: number }) {
  return new Transform({ transform(chunk, _e, cb) { hash.update(chunk); counter.bytes += chunk.length; cb(null, chunk); } });
}

export async function decryptFile(secret: string, encPath: string, outPath: string) {
  const size = statSync(encPath).size;
  if (size < HEADER + TAG) throw new Error('backup file is too short');
  const fd = openSync(encPath, 'r');
  const head = Buffer.alloc(HEADER); readSync(fd, head, 0, HEADER, 0);
  const tag = Buffer.alloc(TAG); readSync(fd, tag, 0, TAG, size - TAG);
  closeSync(fd);
  if (!head.subarray(0, 4).equals(MAGIC) || head[4] !== VERSION) throw new Error('not a BuildTandem backup (or unknown version)');
  const salt = head.subarray(5, 21); const iv = head.subarray(21, 33);
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(secret, salt), iv);
  decipher.setAuthTag(tag);
  try {
    await pipeline(createReadStream(encPath, { start: HEADER, end: size - TAG - 1 }), decipher, createWriteStream(outPath));
  } catch (e) {
    rmSync(outPath, { force: true });
    throw new Error(`backup could not be decrypted: wrong BACKUP_ENCRYPTION_KEY or the file was altered (${(e as Error).message})`);
  }
}

// ---------- postgres helpers ----------

function run(cmd: string, args: string[], opts: { stdout?: NodeJS.WritableStream; env?: NodeJS.ProcessEnv } = {}) {
  return new Promise<string>((res, rej) => {
    const p = spawn(cmd, args, { env: { ...process.env, ...opts.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    if (opts.stdout) p.stdout.pipe(opts.stdout as NodeJS.WritableStream, { end: false }); else p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', rej);
    p.on('close', (code) => (code === 0 ? res(out) : rej(new Error(`${cmd} exited ${code}: ${err.trim().slice(-2000)}`))));
  });
}

/** libpq tools take sslmode from the environment; the URL itself is passed unchanged. */
const pgEnv = (ssl: Ssl): NodeJS.ProcessEnv => (ssl === 'off' ? {} : { PGSSLMODE: ssl === 'verify' ? 'verify-full' : 'require' });

async function connect(url: string, ssl: Ssl) {
  const c = new pg.Client({ connectionString: url, ssl: pgSsl(ssl) });
  await c.connect();
  return c;
}

const companyTables = async (c: pg.Client) => (await c.query(
  `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity ORDER BY 1`,
)).rows.map((r) => r.relname as string);

const canBypass = async (c: pg.Client) =>
  Boolean((await c.query('SELECT rolsuper OR rolbypassrls AS b FROM pg_roles WHERE rolname = current_user')).rows[0]?.b);

/**
 * The owner is normally held to row security too (FORCE). A complete dump has to read every
 * company's rows, so unless the owner can bypass row security, owner enforcement is lifted
 * for the length of the dump and put back afterwards. The app's role is never affected:
 * row security stays ENABLED, and FORCE only concerns the table owner.
 */
async function setOwnerForce(c: pg.Client, tables: string[], on: boolean) {
  for (const t of tables) await c.query(`ALTER TABLE ${c.escapeIdentifier(t)} ${on ? 'FORCE' : 'NO FORCE'} ROW LEVEL SECURITY`);
}

/** After a restore, put owner enforcement back on every table that has row security. */
export async function reapplyForce(url: string, ssl: Ssl) {
  const c = await connect(url, ssl);
  try { await setOwnerForce(c, await companyTables(c), true); } finally { await c.end(); }
}

async function countRows(c: pg.Client) {
  const tables = (await c.query(`SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname='public' AND relkind='r' ORDER BY 1`)).rows.map((r) => r.relname as string);
  const counts: Record<string, number> = {};
  for (const t of tables) counts[t] = Number((await c.query(`SELECT count(*) AS n FROM ${c.escapeIdentifier(t)}`)).rows[0].n);
  return counts;
}

// ---------- commands ----------

export async function runBackup(cfg: Config, log = console.log) {
  const { secret, target } = backupSettings(cfg);
  const work = mkdtempSync(join(tmpdir(), 'bt-backup-'));
  const createdAt = new Date().toISOString();
  const key = `db/${createdAt.slice(0, 10).replaceAll('-', '/')}/${createdAt.replace(/[:.]/g, '-')}.dump.enc`;
  const encPath = join(work, 'backup.enc');

  const admin = await connect(cfg.databaseAdminUrl, cfg.databaseSsl);
  const snap = await connect(cfg.databaseAdminUrl, cfg.databaseSsl);
  const bypass = await canBypass(admin);
  // Every row-security table is put back to FORCE afterwards, including any left un-forced by an interrupted run.
  const forced = bypass ? [] : await companyTables(admin);
  try {
    if (forced.length) await setOwnerForce(admin, forced, false);
    // One snapshot for the row counts and the dump, so the manifest describes exactly what was dumped.
    await snap.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const snapshot = (await snap.query('SELECT pg_export_snapshot() AS s')).rows[0].s as string;
    const rowCounts = await countRows(snap);
    const migrations = (await snap.query('SELECT name FROM schema_migrations ORDER BY name')).rows.map((r) => r.name as string);

    const salt = randomBytes(16); const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', deriveKey(secret, salt), iv);
    const sha = createHash('sha256'); const counter = { bytes: 0 };
    const out = createWriteStream(encPath);
    const header = Buffer.concat([MAGIC, Buffer.from([VERSION]), salt, iv]);
    sha.update(header); counter.bytes += header.length; out.write(header);
    const done = pipeline(cipher, hashing(sha, counter), out);
    await run('pg_dump', ['--format=custom', '--no-owner', `--snapshot=${snapshot}`, '--dbname', cfg.databaseAdminUrl], { stdout: cipher, env: pgEnv(cfg.databaseSsl) });
    cipher.end();
    await done;
    await snap.query('COMMIT');
    // pipeline closed the file; append the GCM tag.
    const tag = cipher.getAuthTag();
    writeFileSync(encPath, tag, { flag: 'a' }); sha.update(tag); counter.bytes += tag.length;

    const manifest: Manifest = {
      format: 'buildtandem-backup', version: VERSION, createdAt, key, sha256: sha.digest('hex'), bytes: counter.bytes,
      migrations, rowCounts, deployEnv: cfg.deployEnv, appVersion: cfg.version,
    };
    const manifestPath = join(work, 'manifest.json');
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    await target.putFile(key, encPath, 'application/octet-stream');
    await target.putFile(`${key}.manifest.json`, manifestPath, 'application/json');
    log(`backup written: ${key} (${(counter.bytes / 1024).toFixed(0)} KB, ${Object.values(rowCounts).reduce((a, b) => a + b, 0)} rows)`);
    return manifest;
  } finally {
    await snap.query('ROLLBACK').catch(() => {});
    if (forced.length) await setOwnerForce(admin, forced, true);
    await Promise.allSettled([admin.end(), snap.end()]);
    rmSync(work, { recursive: true, force: true });
  }
}

async function latestKey(target: BackupTarget) {
  const keys = (await target.list('db/')).filter((k) => k.endsWith('.dump.enc')).sort();
  if (!keys.length) throw new Error('no backups found');
  return keys[keys.length - 1]!;
}

/** Download, check the hash, decrypt, and confirm pg_restore can read the archive. Returns the decrypted file path. */
async function fetchAndCheck(cfg: Config, key: string | undefined, work: string, log: (s: string) => void) {
  const { secret, target } = backupSettings(cfg);
  const k = key ?? await latestKey(target);
  const encPath = join(work, 'backup.enc'); const manPath = join(work, 'manifest.json'); const dumpPath = join(work, 'backup.dump');
  if (!await target.getFile(k, encPath)) throw new Error(`backup not found: ${k}`);
  if (!await target.getFile(`${k}.manifest.json`, manPath)) throw new Error(`manifest not found for ${k}`);
  const manifest = JSON.parse(readFileSync(manPath, 'utf8')) as Manifest;
  const sha = createHash('sha256');
  for await (const c of createReadStream(encPath)) sha.update(c as Buffer);
  if (sha.digest('hex') !== manifest.sha256) throw new Error('backup file does not match its manifest (corrupted or altered)');
  log(`PASS  ${k} matches its manifest`);
  await decryptFile(secret, encPath, dumpPath);
  log('PASS  decrypted and authenticated');
  const toc = await run('pg_restore', ['--list', dumpPath]);
  const tables = [...toc.matchAll(/TABLE DATA public (\w+)/g)].map((m) => m[1]);
  log(`PASS  archive readable (${tables.length} tables of data)`);
  return { key: k, manifest, dumpPath };
}

export async function verifyBackup(cfg: Config, key?: string, log = console.log) {
  const work = mkdtempSync(join(tmpdir(), 'bt-verify-'));
  try { return (await fetchAndCheck(cfg, key, work, log)).manifest; } finally { rmSync(work, { recursive: true, force: true }); }
}

/** Restore into an EMPTY database. Never overwrites: refuses if the target already has tables. */
export async function restoreInto(cfg: Config, targetAdminUrl: string, key: string | undefined, log = console.log) {
  const work = mkdtempSync(join(tmpdir(), 'bt-restore-'));
  try {
    const { manifest, dumpPath, key: k } = await fetchAndCheck(cfg, key, work, log);
    const c = await connect(targetAdminUrl, cfg.databaseSsl);
    try {
      const n = Number((await c.query(`SELECT count(*) AS n FROM pg_class c JOIN pg_namespace ns ON ns.oid=c.relnamespace WHERE ns.nspname='public' AND c.relkind='r'`)).rows[0].n);
      if (n > 0) throw new Error('target database is not empty; restore refuses to overwrite. Create a new empty database and restore into that.');
    } finally { await c.end(); }
    // The app role is cluster-wide; make sure it exists before grants are restored.
    await bootstrapDatabase(targetAdminUrl, process.env.APP_DB_PASSWORD, cfg.databaseSsl, log);
    await run('pg_restore', ['--no-owner', '--exit-on-error', '--single-transaction', '--dbname', targetAdminUrl, dumpPath], { env: pgEnv(cfg.databaseSsl) });
    log('PASS  restored');
    // Count before owner enforcement goes back on (the owner could not see the rows after).
    const t = await connect(targetAdminUrl, cfg.databaseSsl);
    let counts: Record<string, number>;
    try { counts = await countRows(t); } finally { await t.end(); }
    const diffs = Object.entries(manifest.rowCounts).filter(([tbl, nRows]) => counts[tbl] !== nRows).map(([tbl, nRows]) => `${tbl}: ${counts[tbl] ?? 'missing'} vs ${nRows}`);
    if (diffs.length) throw new Error(`row counts differ after restore: ${diffs.join('; ')}`);
    log(`PASS  row counts match the manifest (${Object.keys(counts).length} tables)`);
    await reapplyForce(targetAdminUrl, cfg.databaseSsl);
    log('PASS  owner row-security enforcement re-applied');
    return { key: k, manifest };
  } finally { rmSync(work, { recursive: true, force: true }); }
}

export async function runRestore(cfg: Config, key?: string, log = console.log) {
  const target = process.env.RESTORE_TARGET_URL;
  if (!target) throw new Error('set RESTORE_TARGET_URL to the owner connection string of a NEW, EMPTY database');
  if (sameDatabase(target, cfg.databaseAdminUrl)) throw new Error('RESTORE_TARGET_URL points at the live database; restore into a new one and switch over');
  await restoreInto(cfg, target, key, log);
  const appUrl = process.env.RESTORE_TARGET_APP_URL;
  if (appUrl) await assertSecure(cfg, target, appUrl, log);
  else log('note  set RESTORE_TARGET_APP_URL to also run the security check as the app role');
}

const sameDatabase = (a: string, b: string) => { const x = new URL(a); const y = new URL(b); return x.host === y.host && x.pathname === y.pathname; };

async function assertSecure(cfg: Config, adminUrl: string, appUrl: string, log: (s: string) => void) {
  const report = await verifySecurity(adminUrl, appUrl, cfg.databaseSsl, MIGRATIONS);
  for (const c of report.checks) if (!c.ok) log(`FAIL  ${c.name}${c.detail ? ` (${c.detail})` : ''}`);
  if (!report.ok) throw new Error('restored database failed the security check');
  log('PASS  restored database passes the security check');
}

const withDb = (url: string, db: string) => { const u = new URL(url); u.pathname = `/${db}`; return u.toString(); };

/**
 * Scheduled proof that backups can actually be restored: newest backup → scratch database on the
 * same server → hash, decrypt, row counts, security check → scratch database dropped.
 */
export async function restoreDrill(cfg: Config, log = console.log) {
  const started = Date.now();
  const live = new URL(cfg.databaseAdminUrl).pathname.slice(1);
  const scratch = `${live}_restore_drill`.slice(0, 63);
  const admin = await connect(cfg.databaseAdminUrl, cfg.databaseSsl);
  const drop = () => admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(scratch)} WITH (FORCE)`);
  try {
    await drop();
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(scratch)}`).catch((e: Error) => {
      throw new Error(`could not create the scratch database (${e.message}). Give the owner CREATEDB or run restore with RESTORE_TARGET_URL.`);
    });
    const scratchAdmin = withDb(cfg.databaseAdminUrl, scratch);
    const { key } = await restoreInto(cfg, scratchAdmin, undefined, log);
    const c = await connect(scratchAdmin, cfg.databaseSsl);
    try { await c.query(`GRANT CONNECT ON DATABASE ${c.escapeIdentifier(scratch)} TO ${APP_DB_ROLE}`); } finally { await c.end(); }
    await assertSecure(cfg, scratchAdmin, withDb(cfg.databaseUrl, scratch), log);
    log(`restore drill passed: ${key} restored and checked in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } finally {
    await drop().catch(() => {});
    await admin.end();
  }
}

