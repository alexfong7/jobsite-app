import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { appUrlFromAdmin, emailAllowed, loadConfig, type Config } from '../src/config.js';
import { MIGRATIONS } from '../src/db/migrate.js';
import { sessionIdFrom, openCookie, sealCookie } from '../src/auth/workos.js';
import { decryptFile, restoreDrill, restoreInto, runBackup, verifyBackup } from '../src/ops/backup.js';
import { verifySecurity } from '../src/ops/database.js';
import { FAKE_API_KEY, FAKE_CLIENT_ID, startFakeWorkos, type FakeWorkos } from './fake-workos.js';
import { H, makeApp, resetDb, testStorage, signup, TEST_ADMIN, TEST_DB, type App } from './helpers.js';

const SECRET = 'test-session-secret-0123456789abcdef0123456789';
let fake: FakeWorkos;
let app: App;
let admin: pg.Client;
let cfg: Config;

beforeAll(async () => {
  await resetDb();
  fake = await startFakeWorkos();
  process.env.NODE_ENV = 'test';
  cfg = loadConfig({
    env: 'test', databaseUrl: TEST_DB, databaseAdminUrl: TEST_ADMIN, publicOrigin: 'http://localhost:5173', sessionSecret: SECRET,
    storage: testStorage(),
    auth: { mode: 'workos', clientId: FAKE_CLIENT_ID, apiKey: FAKE_API_KEY, apiBase: fake.url },
    allowedEmails: ['@allowed.test', 'solo@elsewhere.test'],
  });
  app = await buildApp(cfg);
  admin = new pg.Client({ connectionString: TEST_ADMIN }); await admin.connect();
});
afterAll(async () => { await app.close(); await fake.close(); await admin.end(); });

/** Cookie header from every Set-Cookie of a response (name=value only), merged over an existing header. */
function cookies(res: { headers: Record<string, unknown> }, prev = '') {
  const jar = new Map(prev.split('; ').filter(Boolean).map((c) => [c.split('=')[0]!, c] as const));
  const sc = res.headers['set-cookie'];
  for (const line of (Array.isArray(sc) ? sc : sc ? [String(sc)] : [])) {
    const kv = line.split(';')[0]!; const name = kv.split('=')[0]!;
    if (kv.endsWith('=') || /Expires=Thu, 01 Jan 1970/i.test(line)) jar.delete(name); else jar.set(name, kv);
  }
  return [...jar.values()].join('; ');
}

async function start(payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/workos/start', headers: H, payload });
  return { res, url: res.statusCode === 200 ? res.json().url as string : '', jar: cookies(res) };
}
/** Runs the whole hosted sign-in: our start → (simulated) WorkOS page → our callback. */
async function signIn(who: { email: string; first?: string; last?: string; verified?: boolean }, payload: object = {}) {
  const s = await start(payload);
  expect(s.res.statusCode).toBe(200);
  const back = new URL(await fake.approve(s.url, who));
  const cb = await app.inject({ method: 'GET', url: back.pathname + back.search, headers: { cookie: s.jar } });
  return { cb, jar: cookies(cb, s.jar), location: String(cb.headers.location), authorize: new URL(s.url) };
}
async function createCompany(jar: string, companyName = 'Cedar Ridge Builders') {
  const res = await app.inject({ method: 'POST', url: '/api/auth/onboarding/company', headers: { ...H, cookie: jar }, payload: { name: 'Morgan Lee', companyName, companyKind: 'builder', plan: 'team' } });
  return { res, jar: cookies(res, jar) };
}

describe('configuration', () => {
  it('derives the app connection from the owner URL without breaking special characters', () => {
    const url = appUrlFromAdmin('postgres://owner:x@db.internal:5432/bt?sslmode=require', 'aB+/c=d:e@f%g');
    const u = new URL(url);
    expect(u.username).toBe('jobsite_app');
    expect(decodeURIComponent(u.password)).toBe('aB+/c=d:e@f%g');
    expect(u.pathname).toBe('/bt');
  });
  it('matches allowed emails and domains', () => {
    expect(emailAllowed(['@allowed.test'], 'A@Allowed.Test')).toBe(true);
    expect(emailAllowed(['@allowed.test'], 'a@notallowed.test')).toBe(false);
    expect(emailAllowed(null, 'anyone@x.test')).toBe(true);
  });
  it('refuses unsafe hosted settings', () => {
    const env = { ...process.env };
    try {
      Object.assign(process.env, {
        NODE_ENV: 'production', DEPLOY_ENV: 'staging', AUTH_MODE: 'local', STORAGE_DRIVER: 'local',
        PUBLIC_ORIGIN: 'https://bt-staging.example', DATABASE_ADMIN_URL: TEST_ADMIN, DATABASE_URL: TEST_DB,
      });
      expect(() => loadConfig()).toThrow();
    } finally { process.env = env; }
  });
  it('signs cookies so they cannot be altered, reused for another purpose or kept past expiry', () => {
    const v = sealCookie(SECRET, 'signin', { state: 'abc' }, 60);
    expect(openCookie<{ state: string }>(SECRET, 'signin', v)?.state).toBe('abc');
    expect(openCookie(SECRET, 'onboard', v)).toBeNull();
    expect(openCookie('another-secret-another-secret-0000', 'signin', v)).toBeNull();
    const [body, mac] = v.split('.');
    const forged = Buffer.from(JSON.stringify({ state: 'abc', p: 'signin', exp: 9999999999 })).toString('base64url');
    expect(openCookie(SECRET, 'signin', `${forged}.${mac}`)).toBeNull();
    expect(openCookie(SECRET, 'signin', sealCookie(SECRET, 'signin', {}, -1))).toBeNull();
    expect(body).toBeTruthy();
  });
  it('reads the provider session id from the access token', () => {
    const t = `x.${Buffer.from(JSON.stringify({ sid: 'session_1' })).toString('base64url')}.y`;
    expect(sessionIdFrom(t)).toBe('session_1');
    expect(sessionIdFrom('garbage')).toBeNull();
  });
});

describe('managed sign-in (WorkOS, simulated)', () => {
  it('tells the pages which sign-in to show and turns password sign-in off', async () => {
    expect((await app.inject({ url: '/api/auth/config' })).json()).toMatchObject({ mode: 'workos', openSignup: false });
    for (const url of ['/api/auth/signup', '/api/auth/login', '/api/auth/accept-invite']) {
      const r = await app.inject({ method: 'POST', url, headers: H, payload: { email: 'a@allowed.test', password: 'correct horse battery' } });
      expect(r.statusCode, url).toBe(404);
    }
  });

  it('sends the browser to WorkOS with state and PKCE, and keeps them in a short-lived cookie', async () => {
    const s = await start({ intent: 'sign-up' });
    const q = new URL(s.url).searchParams;
    expect(s.url.startsWith(fake.url)).toBe(true);
    expect(q.get('client_id')).toBe(FAKE_CLIENT_ID);
    expect(q.get('redirect_uri')).toBe('http://localhost:5173/api/auth/workos/callback');
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('screen_hint')).toBe('sign-up');
    expect(q.get('state')!.length).toBeGreaterThan(20);
    const set = String(s.res.headers['set-cookie']);
    expect(set).toMatch(/HttpOnly/i); expect(set).toMatch(/SameSite=Lax/i); expect(set).toMatch(/Path=\/api\/auth\/workos/);
  });

  it('new person: signs in, creates a company, lands in the app with no password stored', async () => {
    const r = await signIn({ email: 'morgan@allowed.test', first: 'Morgan', last: 'Lee' });
    expect(r.location).toBe('/welcome');
    const ob = await app.inject({ url: '/api/auth/onboarding', headers: { cookie: r.jar } });
    expect(ob.json()).toEqual({ email: 'morgan@allowed.test', name: 'Morgan Lee', canCreateCompany: true });
    const c = await createCompany(r.jar);
    expect(c.res.statusCode).toBe(201);
    const me = await app.inject({ url: '/api/me', headers: { cookie: c.jar } });
    expect(me.json()).toMatchObject({ user: { email: 'morgan@allowed.test' }, company: { name: 'Cedar Ridge Builders' }, role: 'owner' });
    const u = (await admin.query(`SELECT u.password_hash, i.subject FROM users u JOIN user_identities i ON i.user_id = u.id WHERE u.email = 'morgan@allowed.test'`)).rows[0];
    expect(u.password_hash).toBeNull();
    expect(u.subject).toMatch(/^user_/);
  });

  it('returning person goes straight in; sign-out also ends the WorkOS session', async () => {
    const r = await signIn({ email: 'MORGAN@allowed.test' });
    expect(r.location).toBe('/');
    const sid = (await admin.query(`SELECT provider_session_id FROM sessions ORDER BY created_at DESC LIMIT 1`)).rows[0].provider_session_id;
    expect(sid).toMatch(/^session_/);
    const out = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { ...H, cookie: r.jar }, payload: {} });
    const redirect = out.json().redirect as string;
    expect(redirect).toContain('/user_management/sessions/logout');
    expect(new URL(redirect).searchParams.get('session_id')).toBe(sid);
    expect(new URL(redirect).searchParams.get('return_to')).toBe('http://localhost:5173/login');
    expect((await app.inject({ url: '/api/me', headers: { cookie: r.jar } })).statusCode).toBe(401);
  });

  it('refuses unverified emails, a changed state, a reused code and a missing sign-in cookie', async () => {
    expect((await signIn({ email: 'new@allowed.test', verified: false })).location).toBe('/login?error=unverified');

    const s = await start();
    const back = new URL(await fake.approve(s.url, { email: 'morgan@allowed.test' }));
    const bad = new URL(back); bad.searchParams.set('state', 'not-the-state-we-issued-xxxxxxx');
    expect((await app.inject({ url: bad.pathname + bad.search, headers: { cookie: s.jar } })).headers.location).toBe('/login?error=signin_failed');
    expect((await app.inject({ url: back.pathname + back.search })).headers.location).toBe('/login?error=expired');
    const ok = await app.inject({ url: back.pathname + back.search, headers: { cookie: s.jar } });
    expect(ok.headers.location).toBe('/');
    // Same code again (e.g. a replayed link): WorkOS refuses it, so do we.
    expect((await app.inject({ url: back.pathname + back.search, headers: { cookie: s.jar } })).headers.location).toBe('/login?error=signin_failed');
    expect((await app.inject({ url: '/api/auth/workos/callback?error=access_denied' })).headers.location).toBe('/login?error=cancelled');
  });

  it('keeps staging closed: people outside the allowed list cannot create a company', async () => {
    const r = await signIn({ email: 'stranger@example.test' });
    expect(r.location).toBe('/welcome');
    expect((await app.inject({ url: '/api/auth/onboarding', headers: { cookie: r.jar } })).json().canCreateCompany).toBe(false);
    expect((await createCompany(r.jar)).res.statusCode).toBe(403);
    expect((await admin.query(`SELECT 1 FROM users WHERE email = 'stranger@example.test'`)).rowCount).toBe(0);
    const forged = sealCookie('wrong-secret-wrong-secret-wrong-secret', 'onboard', { subject: 'user_x', email: 'x@allowed.test', name: 'X', sid: null }, 600);
    expect((await createCompany(`bt_onboard=${forged}`)).res.statusCode).toBe(401);
  });

  it('invites: only the invited, verified email can join, with the invited role', async () => {
    const owner = await signIn({ email: 'morgan@allowed.test' });
    const inv = await app.inject({ method: 'POST', url: '/api/invites', headers: { ...H, cookie: owner.jar }, payload: { email: 'sam.field@crew.test', role: 'field' } });
    expect(inv.statusCode).toBe(201);
    const token = decodeURIComponent(new URL(inv.json().invite.link).hash.slice(1));

    const wrong = await signIn({ email: 'someone.else@crew.test' }, { invite: token });
    expect(wrong.authorize.searchParams.get('login_hint')).toBe('sam.field@crew.test');
    expect(wrong.authorize.searchParams.get('screen_hint')).toBe('sign-up');
    expect(wrong.location).toBe('/login?error=invite_mismatch');

    const right = await signIn({ email: 'sam.field@crew.test', first: 'Sam', last: 'Ortiz' }, { invite: token });
    expect(right.location).toBe('/');
    const me = (await app.inject({ url: '/api/me', headers: { cookie: right.jar } })).json();
    expect(me).toMatchObject({ user: { name: 'Sam Ortiz' }, company: { name: 'Cedar Ridge Builders' }, role: 'field' });
    // Used once only.
    expect((await start({ invite: token })).res.statusCode).toBe(404);
  });

  it('a disabled account cannot sign in', async () => {
    await admin.query(`UPDATE users SET disabled_at = now() WHERE email = 'sam.field@crew.test'`);
    expect((await signIn({ email: 'sam.field@crew.test' })).location).toBe('/login?error=disabled');
  });

  it('a person with an existing password account is linked by verified email, not duplicated', async () => {
    const local = await makeApp();
    try {
      const s = await signup(local);
      const email = s.email;
      const r = await signIn({ email });
      expect(r.location).toBe('/');
      expect(Number((await admin.query('SELECT count(*) AS n FROM users WHERE email = $1', [email])).rows[0].n)).toBe(1);
    } finally { await local.close(); }
  });
});

describe('database security self-check', () => {
  it('passes on a correctly set up database', async () => {
    const r = await verifySecurity(TEST_ADMIN, TEST_DB, 'off', MIGRATIONS);
    expect(r.checks.filter((c) => !c.ok)).toEqual([]);
  });

  it('fails if a company table is added without row-level security', async () => {
    await admin.query('CREATE TABLE leaky (id int, company_id uuid); GRANT SELECT ON leaky TO jobsite_app;');
    try {
      const r = await verifySecurity(TEST_ADMIN, TEST_DB, 'off');
      expect(r.ok).toBe(false);
      expect(r.checks.find((c) => !c.ok)?.detail).toContain('leaky');
    } finally { await admin.query('DROP TABLE leaky'); }
  });

  it('fails if the app is allowed to delete business records', async () => {
    await admin.query('GRANT DELETE ON projects TO jobsite_app');
    try {
      const r = await verifySecurity(TEST_ADMIN, TEST_DB, 'off');
      expect(r.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(expect.arrayContaining(['app role cannot delete or truncate business records']));
    } finally { await admin.query('REVOKE DELETE ON projects FROM jobsite_app'); }
  });
});

describe('encrypted backups and restore', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bt-backups-'));
  const quiet = () => {};
  beforeAll(() => { process.env.LOCAL_BACKUP_DIR = dir; process.env.BACKUP_ENCRYPTION_KEY = 'test-backup-key-0123456789abcdef0123456789'; });
  afterAll(() => { delete process.env.LOCAL_BACKUP_DIR; delete process.env.BACKUP_ENCRYPTION_KEY; });
  const files = () => { const out: string[] = []; const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : out.push(p); } }; walk(dir); return out; };

  it('backs up every company, encrypted, and the restore drill proves it restores', async () => {
    const m = await runBackup(cfg, quiet);
    expect(m.rowCounts.companies).toBeGreaterThanOrEqual(2);
    expect(m.migrations).toContain('004_milestone5.sql');
    const enc = files().find((f) => f.endsWith('.dump.enc'))!;
    const raw = readFileSync(enc);
    expect(raw.subarray(0, 4).toString()).toBe('BTBK');
    expect(raw.includes(Buffer.from('Cedar Ridge Builders'))).toBe(false); // nothing readable without the key
    await verifyBackup(cfg, undefined, quiet);
    await restoreDrill(cfg, quiet);
    // Owner enforcement is back on after the backup.
    const r = await verifySecurity(TEST_ADMIN, TEST_DB, 'off', MIGRATIONS);
    expect(r.ok).toBe(true);
  });

  it('refuses a backup that was altered, or opened with the wrong key', async () => {
    const enc = files().find((f) => f.endsWith('.dump.enc'))!;
    const original = readFileSync(enc);
    const altered = Buffer.from(original); altered[200] = altered[200]! ^ 1;
    writeFileSync(enc, altered);
    await expect(verifyBackup(cfg, undefined, quiet)).rejects.toThrow(/does not match its manifest/);
    writeFileSync(enc, original);
    const out = join(mkdtempSync(join(tmpdir(), 'bt-dec-')), 'x.dump');
    await expect(decryptFile('the-wrong-key-the-wrong-key-the-wrong', enc, out)).rejects.toThrow(/could not be decrypted/);
  });

  it('never restores over a database that has data', async () => {
    await expect(restoreInto(cfg, TEST_ADMIN, undefined, quiet)).rejects.toThrow(/not empty/);
  });
});
