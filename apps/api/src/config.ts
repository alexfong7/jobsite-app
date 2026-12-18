import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Minimal .env loader (repo root), so there is no extra dependency. Real env vars win. */
function loadDotEnv() {
  for (const p of [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')]) {
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]!] === undefined) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, '');
    }
    break;
  }
}
if (process.env.NODE_ENV !== 'production') loadDotEnv();

const DEV_DEFAULTS = {
  DATABASE_URL: 'postgres://jobsite_app:jobsite_app_dev@127.0.0.1:54329/jobsite',
  DATABASE_ADMIN_URL: 'postgres://jobsite_owner:jobsite_owner_dev@127.0.0.1:54329/jobsite',
  // Signs short-lived sign-in state cookies (managed sign-in). Sessions themselves are random tokens.
  SESSION_SECRET: 'dev-only-session-secret-not-for-production-use',
  FILE_SIGNING_SECRET: 'dev-only-file-signing-secret-not-for-production',
  // Derives each person's key for locking their not-yet-uploaded captures on a device.
  // Changing it in production would leave captures still waiting on phones unreadable.
  DEVICE_KEY_SECRET: 'dev-only-device-key-secret-not-for-production-use',
};

/** The database role the app runs as. Migrations grant to this name; it must not own tables or bypass row security. */
export const APP_DB_ROLE = 'jobsite_app';

export type AuthConfig =
  | { mode: 'local' }
  /** WorkOS AuthKit. apiBase is overridable so tests and the local rehearsal can use a stand-in. */
  | { mode: 'workos'; clientId: string; apiKey: string; apiBase: string };

export type StorageConfig =
  | { driver: 'local'; dir: string }
  | {
      driver: 's3'; endpoint?: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string;
      /** Integrity check the provider verifies on upload. Backblaze B2 accepts Content-MD5, not SHA-256 headers. */
      checksum: 'md5' | 'sha256';
    };

export interface Config {
  env: 'development' | 'test' | 'production';
  /** Where this copy runs. Staging is labelled in the app and hidden from search engines. */
  deployEnv: 'local' | 'staging' | 'production';
  databaseUrl: string;
  databaseAdminUrl: string;
  /** TLS to PostgreSQL: off inside a private network, require/verify over the internet. */
  databaseSsl: 'off' | 'require' | 'verify';
  sessionSecret: string;
  fileSigningSecret: string;
  deviceKeySecret: string;
  /** Id of deviceKeySecret. Change it whenever the secret changes (see docs/runbooks/device-key-rotation.md). */
  deviceKeyId: string;
  /** Earlier secrets still accepted during a rotation, newest first. */
  deviceKeysPrevious: { id: string; secret: string }[];
  publicOrigin: string;
  host: string;
  port: number;
  auth: AuthConfig;
  /** If set, only these emails (or @domains) may create a company. Used to keep staging closed. */
  allowedEmails: string[] | null;
  /** Built web app to serve from the API (hosted). null in development, where Vite serves it. */
  webDist: string | null;
  migrateOnStart: boolean;
  /** Version shown by /api/health (the deployed git commit on Render). */
  version: string;
  storage: StorageConfig;
}

const here = dirname(fileURLToPath(import.meta.url));

/** Build the app's connection URL from the owner URL, swapping in the app role. */
export function appUrlFromAdmin(adminUrl: string, password: string) {
  const u = new URL(adminUrl);
  // Built by hand: the URL password setter leaves '%' unencoded, which pg cannot decode.
  return `${u.protocol}//${APP_DB_ROLE}:${encodeURIComponent(password)}@${u.host}${u.pathname}${u.search}`;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const env = (process.env.NODE_ENV as Config['env']) || 'development';
  const hosted = env === 'production';
  const get = (k: keyof typeof DEV_DEFAULTS) => {
    const v = process.env[k];
    if (v) return v;
    if (hosted) throw new Error(`${k} must be set in production`);
    return DEV_DEFAULTS[k];
  };
  const long = (k: keyof typeof DEV_DEFAULTS) => {
    const v = get(k);
    if (hosted && v.length < 32) throw new Error(`${k} must be at least 32 characters`);
    return v;
  };

  const deviceKeyId = process.env.DEVICE_KEY_ID || 'k1';
  // DEVICE_KEY_PREVIOUS="k1:old-secret,k0:older-secret"
  const deviceKeysPrevious = (process.env.DEVICE_KEY_PREVIOUS || '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    const i = x.indexOf(':');
    if (i < 1) throw new Error('DEVICE_KEY_PREVIOUS entries must look like id:secret');
    return { id: x.slice(0, i), secret: x.slice(i + 1) };
  });
  if (deviceKeysPrevious.some((k) => k.id === deviceKeyId)) throw new Error('DEVICE_KEY_PREVIOUS must not reuse the current DEVICE_KEY_ID');

  // The owner URL runs migrations; the app URL is a separate role. On a host that gives one
  // connection string (Render), the app URL is derived from it with APP_DB_PASSWORD.
  const databaseAdminUrl = get('DATABASE_ADMIN_URL');
  let databaseUrl = process.env.DATABASE_URL || '';
  if (!databaseUrl && process.env.APP_DB_PASSWORD) databaseUrl = appUrlFromAdmin(databaseAdminUrl, process.env.APP_DB_PASSWORD);
  if (!databaseUrl) databaseUrl = get('DATABASE_URL');

  const authMode = process.env.AUTH_MODE || 'local';
  let auth: AuthConfig = { mode: 'local' };
  if (authMode === 'workos') {
    auth = {
      mode: 'workos',
      clientId: process.env.WORKOS_CLIENT_ID || '',
      apiKey: process.env.WORKOS_API_KEY || '',
      apiBase: (process.env.WORKOS_API_BASE || 'https://api.workos.com').replace(/\/$/, ''),
    };
    if (!auth.clientId.startsWith('client_') || !auth.apiKey) throw new Error('AUTH_MODE=workos needs WORKOS_CLIENT_ID (client_...) and WORKOS_API_KEY');
  } else if (authMode !== 'local') throw new Error('AUTH_MODE must be local or workos');

  const driver = process.env.STORAGE_DRIVER || 'local';
  if (driver !== 'local' && driver !== 's3') throw new Error('STORAGE_DRIVER must be local or s3');
  const storage: StorageConfig = driver === 's3'
    ? {
        driver: 's3',
        endpoint: process.env.S3_ENDPOINT || undefined,
        region: process.env.S3_REGION || 'auto',
        bucket: process.env.S3_BUCKET || '',
        accessKeyId: process.env.S3_ACCESS_KEY_ID || '',
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || '',
        checksum: process.env.S3_CHECKSUM === 'sha256' ? 'sha256' : 'md5',
      }
    : { driver: 'local', dir: resolve(process.env.LOCAL_STORAGE_DIR || resolve(repoRoot(), '.data/files')) };
  if (storage.driver === 's3' && (!storage.bucket || !storage.accessKeyId || !storage.secretAccessKey)) {
    throw new Error('STORAGE_DRIVER=s3 needs S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY');
  }

  // On Render the service's own https URL is provided as RENDER_EXTERNAL_URL.
  const publicOrigin = (process.env.PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL || 'http://localhost:5173').replace(/\/$/, '');
  const deployEnv = (process.env.DEPLOY_ENV || (hosted ? 'production' : 'local')) as Config['deployEnv'];
  const allowed = (process.env.ALLOWED_EMAILS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const defaultDist = [resolve(here, '../../web/dist'), resolve(here, 'web')].find((p) => existsSync(resolve(p, 'index.html'))) ?? null;

  const cfg: Config = {
    env,
    deployEnv,
    databaseUrl,
    databaseAdminUrl,
    databaseSsl: (['require', 'verify'].includes(process.env.DATABASE_SSL || '') ? process.env.DATABASE_SSL : 'off') as Config['databaseSsl'],
    sessionSecret: long('SESSION_SECRET'),
    fileSigningSecret: long('FILE_SIGNING_SECRET'),
    deviceKeySecret: long('DEVICE_KEY_SECRET'),
    deviceKeyId,
    deviceKeysPrevious,
    publicOrigin,
    host: process.env.HOST || (hosted ? '0.0.0.0' : '127.0.0.1'),
    port: Number(process.env.PORT || process.env.API_PORT || 8787),
    auth,
    allowedEmails: allowed.length ? allowed : null,
    webDist: process.env.WEB_DIST_DIR ? resolve(process.env.WEB_DIST_DIR) : hosted ? defaultDist : null,
    migrateOnStart: process.env.MIGRATE_ON_START ? process.env.MIGRATE_ON_START === 'true' : !hosted,
    version: process.env.RENDER_GIT_COMMIT || process.env.APP_VERSION || 'dev',
    storage,
  };

  if (hosted) {
    // A hosted copy must use the managed services. These checks stop a misconfigured deploy from starting.
    if (cfg.auth.mode !== 'workos') throw new Error('Hosted copies must use AUTH_MODE=workos');
    if (cfg.storage.driver !== 's3') throw new Error('Hosted copies must use STORAGE_DRIVER=s3 (private cloud storage)');
    if (!/^https:\/\//.test(publicOrigin) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(publicOrigin)) throw new Error('PUBLIC_ORIGIN must be https');
    if (!['staging', 'production'].includes(deployEnv)) throw new Error('DEPLOY_ENV must be staging or production');
    if (deployEnv === 'staging' && !cfg.allowedEmails) throw new Error('Staging needs ALLOWED_EMAILS so it is not open to the public');
    if (!cfg.webDist) throw new Error('Built web app not found (set WEB_DIST_DIR)');
    if (new URL(cfg.databaseUrl).username === new URL(databaseAdminUrl).username) throw new Error('The app must not connect as the database owner (set APP_DB_PASSWORD or DATABASE_URL)');
  }
  return { ...cfg, ...overrides };
}

/** Is this email allowed to create a company? null list = anyone. */
export function emailAllowed(list: string[] | null, email: string) {
  if (!list) return true;
  const e = email.toLowerCase();
  return list.some((x) => (x.startsWith('@') ? e.endsWith(x) : e === x));
}

export function repoRoot() {
  let dir = process.cwd();
  for (let i = 0; i < 5; i++) {
    if (existsSync(resolve(dir, 'scripts/db.sh'))) return dir;
    dir = resolve(dir, '..');
  }
  return process.cwd();
}
