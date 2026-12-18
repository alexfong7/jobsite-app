import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, cookieFrom, fakeJpeg, H, makeApp, newProject, resetDb, signup, TEST_DB, uploadPhoto, type App, openFile, forgeSignature } from './helpers.js';

let app: App;
beforeAll(async () => { await resetDb(); app = await makeApp(); });
afterAll(async () => { await app.close(); });

describe('accounts and sessions', () => {
  it('signs up an owner and returns their company and role', async () => {
    const { cookie } = await signup(app, 'Ridgeline Builders');
    const me = (await api(app, cookie).get('/api/me')).json();
    expect(me.company.name).toBe('Ridgeline Builders');
    expect(me.role).toBe('owner');
  });

  it('refuses a duplicate email, wrong passwords, and requests without a session', async () => {
    const { email } = await signup(app);
    const dup = await app.inject({ method: 'POST', url: '/api/auth/signup', headers: H, payload: { companyName: 'Other Co', companyKind: 'builder', name: 'X', email, password: 'another long password' } });
    expect(dup.statusCode).toBe(409);
    const bad = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email, password: 'wrong password here' } });
    expect(bad.statusCode).toBe(401);
    const unknown = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email: 'nobody@example.test', password: 'whatever12345' } });
    expect(unknown.statusCode).toBe(401);
    expect(bad.json().message).toBe(unknown.json().message); // no account enumeration
    expect((await app.inject({ method: 'GET', url: '/api/projects' })).statusCode).toBe(401);
  });

  it('logs out by deleting the session server-side', async () => {
    const { cookie } = await signup(app);
    await api(app, cookie).post('/api/auth/logout');
    expect((await api(app, cookie).get('/api/me')).statusCode).toBe(401);
  });

  it('blocks state-changing requests without the CSRF header or from another origin', async () => {
    const { cookie } = await signup(app);
    const noHeader = await app.inject({ method: 'POST', url: '/api/projects', headers: { cookie }, payload: { id: randomUUID(), name: 'X' } });
    expect(noHeader.statusCode).toBe(403);
    const evil = await app.inject({ method: 'POST', url: '/api/projects', headers: { ...H, cookie, origin: 'https://evil.example' }, payload: { id: randomUUID(), name: 'X' } });
    expect(evil.statusCode).toBe(403);
  });
});

describe('projects', () => {
  it('creates idempotently from a client id', async () => {
    const { cookie } = await signup(app);
    const id = randomUUID();
    const a = await api(app, cookie).post('/api/projects', { id, name: 'Marsh Kitchen Remodel' });
    const b = await api(app, cookie).post('/api/projects', { id, name: 'Marsh Kitchen Remodel' });
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(200);
    const list = (await api(app, cookie).get('/api/projects')).json().projects;
    expect(list.filter((p: any) => p.id === id)).toHaveLength(1);
  });

  it('refuses a stale edit instead of overwriting it', async () => {
    const { cookie } = await signup(app);
    const p = await newProject(app, cookie);
    const first = await api(app, cookie).patch(`/api/projects/${p.id}`, { phase: 'Framing', version: p.version });
    expect(first.statusCode).toBe(200);
    expect(first.json().project.version).toBe(p.version + 1);
    const stale = await api(app, cookie).patch(`/api/projects/${p.id}`, { phase: 'Drywall', version: p.version });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toBe('stale');
  });

  it('archives and restores, hides archived from the default list, and blocks edits while archived', async () => {
    const { cookie } = await signup(app);
    const p = await newProject(app, cookie);
    const c = api(app, cookie);
    expect((await c.post(`/api/projects/${p.id}/archive`)).json().project.status).toBe('archived');
    expect((await c.get('/api/projects')).json().projects.map((x: any) => x.id)).not.toContain(p.id);
    expect((await c.get('/api/projects?status=archived')).json().projects.map((x: any) => x.id)).toContain(p.id);
    expect((await c.patch(`/api/projects/${p.id}`, { name: 'New', version: 2 })).statusCode).toBe(409);
    expect((await c.post(`/api/projects/${p.id}/restore`)).json().project.status).toBe('active');
  });
});

describe('company separation', () => {
  it('never shows, changes, or accepts data across companies', async () => {
    const A = await signup(app, 'Ridgeline Builders');
    const B = await signup(app, 'Brightline Electric');
    const pa = await newProject(app, A.cookie, 'Alder Street ADU');
    const b = api(app, B.cookie);
    expect((await b.get(`/api/projects/${pa.id}`)).statusCode).toBe(404);
    expect((await b.get('/api/projects?status=all')).json().projects).toHaveLength(0);
    expect((await b.patch(`/api/projects/${pa.id}`, { name: 'Hijack', version: 1 })).statusCode).toBe(404);
    expect((await b.post(`/api/projects/${pa.id}/archive`)).statusCode).toBe(404);
    expect((await b.get(`/api/projects/${pa.id}/photos`)).statusCode).toBe(404);
    expect((await uploadPhoto(app, B.cookie, pa.id)).res.statusCode).toBe(404);
    // Reusing another company's project id is refused, not merged.
    expect((await b.post('/api/projects', { id: pa.id, name: 'Collision' })).statusCode).toBe(409);
    // A's photo cannot be edited or deleted by B.
    const { id: photoId } = await uploadPhoto(app, A.cookie, pa.id);
    expect((await b.patch(`/api/photos/${photoId}`, { caption: 'x' })).statusCode).toBe(404);
    expect((await b.del(`/api/photos/${photoId}`)).statusCode).toBe(404);
  });

  it('enforces separation in the database itself (row-level security)', async () => {
    const A = await signup(app, 'Company A');
    await newProject(app, A.cookie);
    const c = new pg.Client({ connectionString: TEST_DB }); // the app's own non-owner role
    await c.connect();
    try {
      expect((await c.query('SELECT count(*)::int AS n FROM projects')).rows[0].n).toBe(0); // no context: nothing
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.company_id', $1, true)`, [randomUUID()]);
      expect((await c.query('SELECT count(*)::int AS n FROM projects')).rows[0].n).toBe(0); // wrong company: nothing
      await c.query('ROLLBACK');
      await expect(c.query('DELETE FROM projects')).rejects.toThrow(/permission denied/); // no hard deletes
      await expect(c.query('UPDATE audit_log SET action = $1', ['x'])).rejects.toThrow(/permission denied/); // append-only
      await expect(c.query('DELETE FROM audit_log')).rejects.toThrow(/permission denied/);
    } finally {
      await c.end();
    }
  });
});

describe('photos', () => {
  it('accepts an upload once and treats retries as the same photo', async () => {
    const { cookie } = await signup(app);
    const p = await newProject(app, cookie);
    const first = await uploadPhoto(app, cookie, p.id);
    expect(first.res.statusCode).toBe(201);
    const retry = await uploadPhoto(app, cookie, p.id, { id: first.id, image: first.image });
    expect(retry.res.statusCode).toBe(200);
    expect(retry.res.json().duplicate).toBe(true);
    const list = (await api(app, cookie).get(`/api/projects/${p.id}/photos`)).json();
    expect(list.photos).toHaveLength(1);
    // A different image under the same id is a conflict, never an overwrite.
    expect((await uploadPhoto(app, cookie, p.id, { id: first.id })).res.statusCode).toBe(409);
  });

  it('rejects corrupted, non-image, and archived-project uploads', async () => {
    const { cookie } = await signup(app);
    const p = await newProject(app, cookie);
    const corrupt = await uploadPhoto(app, cookie, p.id, { meta: { sha256: 'a'.repeat(64) } });
    expect(corrupt.res.statusCode).toBe(422);
    const notImage = Buffer.from('<html>not a photo</html>');
    const bad = await uploadPhoto(app, cookie, p.id, { image: notImage });
    expect(bad.res.statusCode).toBe(415);
    await api(app, cookie).post(`/api/projects/${p.id}/archive`);
    expect((await uploadPhoto(app, cookie, p.id)).res.statusCode).toBe(409);
  });

  it('serves files only through unexpired signed links', async () => {
    const { cookie } = await signup(app);
    const p = await newProject(app, cookie);
    const { image } = await uploadPhoto(app, cookie, p.id, { image: fakeJpeg(5000) });
    const photo = (await api(app, cookie).get(`/api/projects/${p.id}/photos`)).json().photos[0];
    const ok = await openFile(app, photo.originalUrl);
    expect(ok.statusCode).toBe(200);
    expect(ok.rawPayload.equals(image)).toBe(true);
    expect([400, 403]).toContain((await openFile(app, forgeSignature(photo.originalUrl))).statusCode);
    // Expired: local links carry e=<expiry>; S3 links carry their signing time and lifetime.
    const expired = photo.originalUrl.replace(/e=\d+/, 'e=1').replace(/X-Amz-Date=\d{8}T\d{6}Z/, 'X-Amz-Date=20200101T000000Z');
    expect([400, 403]).toContain((await openFile(app, expired)).statusCode);
  });

  it('searches captions and filters by tag', async () => {
    const { cookie } = await signup(app);
    const p = await newProject(app, cookie);
    await uploadPhoto(app, cookie, p.id, { meta: { caption: 'Rough plumbing at bathroom', tag: 'Plumbing' } });
    await uploadPhoto(app, cookie, p.id, { meta: { caption: 'Window headers installed', tag: 'Framing' } });
    const c = api(app, cookie);
    expect((await c.get(`/api/projects/${p.id}/photos?q=plumbing`)).json().photos).toHaveLength(1);
    expect((await c.get(`/api/projects/${p.id}/photos?tag=Framing`)).json().photos[0].caption).toBe('Window headers installed');
  });

  it('soft-deletes and restores', async () => {
    const { cookie } = await signup(app);
    const p = await newProject(app, cookie);
    const { id } = await uploadPhoto(app, cookie, p.id);
    const c = api(app, cookie);
    expect((await c.del(`/api/photos/${id}`)).statusCode).toBe(200);
    expect((await c.get(`/api/projects/${p.id}/photos`)).json().photos).toHaveLength(0);
    expect((await c.post(`/api/photos/${id}/restore`)).statusCode).toBe(200);
    expect((await c.get(`/api/projects/${p.id}/photos`)).json().photos).toHaveLength(1);
  });
});

describe('roles, invites and the audit log', () => {
  async function invite(owner: string, role: 'office' | 'field') {
    const email = `${role}-${randomUUID().slice(0, 6)}@example.test`;
    const inv = (await api(app, owner).post('/api/invites', { email, role })).json().invite;
    const token = inv.link.split('#')[1];
    const look = await app.inject({ method: 'GET', url: `/api/invites/lookup?token=${token}` });
    expect(look.json()).toMatchObject({ email, role, hasAccount: false });
    const acc = await app.inject({ method: 'POST', url: '/api/auth/accept-invite', headers: H, payload: { token, name: `Test ${role}`, password: 'field crew password' } });
    expect(acc.statusCode).toBe(200);
    // the link works once
    const again = await app.inject({ method: 'POST', url: '/api/auth/accept-invite', headers: H, payload: { token, name: 'x', password: 'field crew password' } });
    expect(again.statusCode).toBe(404);
    return { cookie: cookieFrom(acc), email };
  }

  it('limits field staff to viewing projects and managing their own photos', async () => {
    const owner = (await signup(app)).cookie;
    const p = await newProject(app, owner);
    const ownerPhoto = await uploadPhoto(app, owner, p.id);
    const field = (await invite(owner, 'field')).cookie;
    const f = api(app, field);
    expect((await f.get('/api/me')).json().role).toBe('field');
    expect((await f.post('/api/projects', { id: randomUUID(), name: 'Nope' })).statusCode).toBe(403);
    expect((await f.post(`/api/projects/${p.id}/archive`)).statusCode).toBe(403);
    expect((await f.get('/api/audit')).statusCode).toBe(403);
    const mine = await uploadPhoto(app, field, p.id);
    expect(mine.res.statusCode).toBe(201);
    expect((await f.del(`/api/photos/${ownerPhoto.id}`)).statusCode).toBe(403);
    expect((await f.del(`/api/photos/${mine.id}`)).statusCode).toBe(200);
  });

  it('lets office staff run projects but not manage the team', async () => {
    const owner = (await signup(app)).cookie;
    const office = (await invite(owner, 'office')).cookie;
    const o = api(app, office);
    expect((await o.post('/api/projects', { id: randomUUID(), name: 'Oakview Bath' })).statusCode).toBe(201);
    expect((await o.post('/api/invites', { email: 'x@example.test', role: 'field' })).statusCode).toBe(403);
  });

  it('cuts off a removed member immediately and protects the last owner', async () => {
    const ownerS = await signup(app);
    const owner = ownerS.cookie;
    const fieldS = await invite(owner, 'field');
    const members = (await api(app, owner).get('/api/members')).json().members;
    const fieldMember = members.find((m: any) => m.email === fieldS.email);
    const me = members.find((m: any) => m.role === 'owner');
    expect((await api(app, owner).post(`/api/members/${fieldMember.userId}/remove`)).statusCode).toBe(200);
    expect((await api(app, fieldS.cookie).get('/api/projects')).statusCode).toBe(401);
    expect((await api(app, owner).patch(`/api/members/${me.userId}`, { role: 'office' })).json().error).toBe('last_owner');
  });

  it('records who did what, in order', async () => {
    const owner = (await signup(app)).cookie;
    const p = await newProject(app, owner, 'Hillcrest Addition');
    await api(app, owner).patch(`/api/projects/${p.id}`, { phase: 'Permit review', version: p.version });
    await uploadPhoto(app, owner, p.id, { meta: { caption: 'Existing rear yard', tag: 'Site' } });
    await api(app, owner).post(`/api/projects/${p.id}/archive`);
    const log = (await api(app, owner).get('/api/audit')).json().entries.map((e: any) => e.summary);
    expect(log.slice(0, 4)).toEqual([
      'Archived project "Hillcrest Addition"',
      'Added photo "Existing rear yard"',
      'Edited project "Hillcrest Addition" (phase)',
      'Created project "Hillcrest Addition"',
    ]);
    const actor = (await api(app, owner).get('/api/audit')).json().entries[0].actor;
    expect(actor).toBe('Jordan Reyes');
  });
});
