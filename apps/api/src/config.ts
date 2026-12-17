import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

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
loadDotEnv();

const DEV_DEFAULTS = {
  DATABASE_URL: 'postgres://jobsite_app:jobsite_app_dev@127.0.0.1:54329/jobsite',
  DATABASE_ADMIN_URL: 'postgres://jobsite_owner:jobsite_owner_dev@127.0.0.1:54329/jobsite',
  SESSION_SECRET: 'dev-only-session-secret-not-for-production-use',
  FILE_SIGNING_SECRET: 'dev-only-file-signing-secret-not-for-production',
  // Derives each person's key for locking their not-yet-uploaded captures on a device.
  // Changing it in production would leave captures still waiting on phones unreadable.
  DEVICE_KEY_SECRET: 'dev-only-device-key-secret-not-for-production-use',
};

export interface Config {
  env: 'development' | 'test' | 'production';
  databaseUrl: string;
  databaseAdminUrl: string;
  fileSigningSecret: string;
  deviceKeySecret: string;
  /** Id of deviceKeySecret. Change it whenever the secret changes (see docs/runbooks/device-key-rotation.md). */
  deviceKeyId: string;
  /** Earlier secrets still accepted during a rotation, newest first. */
  deviceKeysPrevious: { id: string; secret: string }[];
  publicOrigin: string;
  port: number;
  storage:
    | { driver: 'local'; dir: string }
    | { driver: 's3'; endpoint?: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string };
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const env = (process.env.NODE_ENV as Config['env']) || 'development';
  const get = (k: keyof typeof DEV_DEFAULTS) => {
    const v = process.env[k];
    if (v) return v;
    if (env === 'production') throw new Error(`${k} must be set in production`);
    return DEV_DEFAULTS[k];
  };
  const secret = get('FILE_SIGNING_SECRET');
  if (env === 'production' && secret.length < 32) throw new Error('FILE_SIGNING_SECRET must be at least 32 characters');
  const deviceKeySecret = get('DEVICE_KEY_SECRET');
  if (env === 'production' && deviceKeySecret.length < 32) throw new Error('DEVICE_KEY_SECRET must be at least 32 characters');
  const deviceKeyId = process.env.DEVICE_KEY_ID || 'k1';
  // DEVICE_KEY_PREVIOUS="k1:old-secret,k0:older-secret"
  const deviceKeysPrevious = (process.env.DEVICE_KEY_PREVIOUS || '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    const i = x.indexOf(':');
    if (i < 1) throw new Error('DEVICE_KEY_PREVIOUS entries must look like id:secret');
    return { id: x.slice(0, i), secret: x.slice(i + 1) };
  });
  if (deviceKeysPrevious.some((k) => k.id === deviceKeyId)) throw new Error('DEVICE_KEY_PREVIOUS must not reuse the current DEVICE_KEY_ID');
  const driver = (process.env.STORAGE_DRIVER || 'local') as 'local' | 's3';
  const cfg: Config = {
    env,
    databaseUrl: get('DATABASE_URL'),
    databaseAdminUrl: get('DATABASE_ADMIN_URL'),
    fileSigningSecret: secret,
    deviceKeySecret,
    deviceKeyId,
    deviceKeysPrevious,
    publicOrigin: process.env.PUBLIC_ORIGIN || 'http://localhost:5173',
    port: Number(process.env.API_PORT || 8787),
    storage:
      driver === 's3'
        ? {
            driver: 's3',
            endpoint: process.env.S3_ENDPOINT || undefined,
            region: process.env.S3_REGION || 'auto',
            bucket: process.env.S3_BUCKET || '',
            accessKeyId: process.env.S3_ACCESS_KEY_ID || '',
            secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || '',
          }
        : { driver: 'local', dir: resolve(process.env.LOCAL_STORAGE_DIR || resolve(repoRoot(), '.data/files')) },
  };
  return { ...cfg, ...overrides };
}

export function repoRoot() {
  let dir = process.cwd();
  for (let i = 0; i < 5; i++) {
    if (existsSync(resolve(dir, 'scripts/db.sh'))) return dir;
    dir = resolve(dir, '..');
  }
  return process.cwd();
}
