import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { loadConfig, type StorageConfig } from '../src/config.js';
import { migrate } from '../src/db/migrate.js';

export const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://jobsite_app:jobsite_app_dev@127.0.0.1:54329/jobsite_test';
export const TEST_ADMIN = process.env.TEST_DATABASE_ADMIN_URL || 'postgres://jobsite_owner:jobsite_owner_dev@127.0.0.1:54329/jobsite_test';

/** Fresh schema for each test file. */
export async function resetDb() {
  const c = new pg.Client({ connectionString: TEST_ADMIN });
  await c.connect();
  await c.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await migrate(TEST_ADMIN, () => {});
}

/**
 * Storage for tests: local disk by default; TEST_STORAGE=s3 runs the same suite against an
 * S3-compatible server (scripts/test-s3.sh starts one), as staging uses Backblaze B2.
 */
export function testStorage(): StorageConfig {
  if (process.env.TEST_STORAGE === 's3') {
    return {
      driver: 's3', endpoint: process.env.TEST_S3_ENDPOINT || 'http://127.0.0.1:8333', region: 'us-east-1',
      bucket: process.env.TEST_S3_BUCKET || 'bt-test', accessKeyId: process.env.TEST_S3_KEY || 'bt_test_key',
      secretAccessKey: process.env.TEST_S3_SECRET || 'bt_test_secret_0123456789', checksum: 'md5',
    };
  }
  return { driver: 'local', dir: mkdtempSync(join(tmpdir(), 'jobsite-files-')) };
}

export async function makeApp() {
  process.env.NODE_ENV = 'test';
  const cfg = loadConfig({
    env: 'test', databaseUrl: TEST_DB, databaseAdminUrl: TEST_ADMIN, publicOrigin: 'http://localhost:5173',
    storage: testStorage(),
  });
  return buildApp(cfg);
}
export type App = Awaited<ReturnType<typeof makeApp>>;

export const H = { 'x-requested-with': 'jobsite' };

export function cookieFrom(res: { headers: Record<string, unknown> }) {
  const sc = res.headers['set-cookie'];
  const line = Array.isArray(sc) ? sc[0] : String(sc);
  return line.split(';')[0]!;
}

let n = 0;
export async function signup(app: App, companyName = 'Ridgeline Builders') {
  const email = `owner${++n}-${randomBytes(3).toString('hex')}@example.test`;
  const res = await app.inject({ method: 'POST', url: '/api/auth/signup', headers: H, payload: { companyName, companyKind: 'general_contractor', name: 'Jordan Reyes', email, password: 'correct horse battery' } });
  if (res.statusCode !== 201) throw new Error(`signup failed ${res.statusCode} ${res.body}`);
  return { cookie: cookieFrom(res), email };
}

export function api(app: App, cookie: string) {
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { ...H, cookie }, payload: payload as any });
  return {
    get: (u: string) => call('GET', u),
    post: (u: string, p?: unknown) => call('POST', u, p ?? {}),
    patch: (u: string, p: unknown) => call('PATCH', u, p),
    del: (u: string) => call('DELETE', u),
    raw: (opts: any) => app.inject(opts),
  };
}

export async function newProject(app: App, cookie: string, name = 'Alder Street ADU') {
  const id = randomUUID();
  const res = await api(app, cookie).post('/api/projects', { id, name, client: 'Dana Holloway', type: 'ADU' });
  if (res.statusCode !== 201) throw new Error(`project failed ${res.statusCode} ${res.body}`);
  return res.json().project as { id: string; version: number };
}

/** Bytes that pass the JPEG magic-number check. */
export const fakeJpeg = (size = 2048) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(size)]);
export const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

export function multipart(meta: object, image: Buffer, thumb: Buffer) {
  const boundary = '----jobsite' + randomBytes(8).toString('hex');
  const parts: Buffer[] = [];
  const push = (s: string) => parts.push(Buffer.from(s));
  push(`--${boundary}\r\nContent-Disposition: form-data; name="meta"\r\n\r\n${JSON.stringify(meta)}\r\n`);
  for (const [name, buf] of [['image', image], ['thumb', thumb]] as const) {
    push(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${name}.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`);
    parts.push(buf); push('\r\n');
  }
  push(`--${boundary}--\r\n`);
  return { payload: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

export function uploadPhoto(app: App, cookie: string, projectId: string, opts: { id?: string; image?: Buffer; meta?: object } = {}) {
  const id = opts.id ?? randomUUID();
  const image = opts.image ?? fakeJpeg();
  const body = multipart({ caption: 'East wall framing', tag: 'Framing', sha256: sha(image), ...opts.meta }, image, fakeJpeg(200));
  return app.inject({ method: 'PUT', url: `/api/projects/${projectId}/photos/${id}`, headers: { ...H, cookie, 'content-type': body.contentType }, payload: body.payload })
    .then((res) => ({ res, id, image }));
}

/** Multipart body with a JSON "meta" field and any named files. */
export function multipartFiles(meta: object, files: Record<string, { buf: Buffer; type?: string; name?: string }>) {
  const boundary = '----jobsite' + randomBytes(8).toString('hex');
  const parts: Buffer[] = [Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="meta"\r\n\r\n${JSON.stringify(meta)}\r\n`)];
  for (const [name, f] of Object.entries(files)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${f.name ?? name}"\r\nContent-Type: ${f.type ?? 'application/octet-stream'}\r\n\r\n`), f.buf, Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}
export function put(app: App, cookie: string, url: string, meta: object, files: Record<string, { buf: Buffer; type?: string; name?: string }>) {
  const b = multipartFiles(meta, files);
  return app.inject({ method: 'PUT', url, headers: { ...H, cookie, 'content-type': b.contentType }, payload: b.payload });
}
export const fakePdf = (size = 1000) => Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(size)]);
export const fakeHeic = (size = 3000) => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), randomBytes(size)]);

/** Invite someone into the owner's company and accept as them. */
export async function inviteAs(app: App, owner: string, role: 'owner' | 'office' | 'field') {
  const email = `${role}-${randomBytes(3).toString('hex')}@example.test`;
  const inv = (await api(app, owner).post('/api/invites', { email, role })).json().invite;
  const token = inv.link.split('#')[1];
  const acc = await app.inject({ method: 'POST', url: '/api/auth/accept-invite', headers: H, payload: { token, name: `Test ${role}`, password: 'crew password 123' } });
  if (acc.statusCode !== 200) throw new Error(`accept ${acc.statusCode} ${acc.body}`);
  return { cookie: cookieFrom(acc), email, userId: (await api(app, cookieFrom(acc)).get('/api/me')).json().user.id as string };
}

/** Open a signed file link the way a browser would: through the app (local storage) or the storage service (S3). */
export async function openFile(app: App, url: string) {
  if (!/^https?:/.test(url)) {
    const r = await app.inject({ method: 'GET', url });
    return { statusCode: r.statusCode, rawPayload: r.rawPayload, headers: r.headers as Record<string, string | undefined> };
  }
  const r = await fetch(url);
  return { statusCode: r.status, rawPayload: Buffer.from(await r.arrayBuffer()), headers: Object.fromEntries(r.headers) as Record<string, string | undefined> };
}

/** A signed link with its signature altered, for either storage driver. */
export const forgeSignature = (url: string) => url.replace(/s=[^&]+/, 's=forged').replace(/X-Amz-Signature=[0-9a-f]+/, `X-Amz-Signature=${'0'.repeat(64)}`);
