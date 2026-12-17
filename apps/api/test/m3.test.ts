import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  api, fakeHeic, fakeJpeg, fakePdf, H, inviteAs, makeApp, newProject, put, resetDb, sha, signup, TEST_DB, type App,
} from './helpers.js';

let app: App;
beforeAll(async () => { await resetDb(); app = await makeApp(); });
afterAll(async () => { await app.close(); });

const jpeg = (n = 800) => ({ buf: fakeJpeg(n), type: 'image/jpeg' });
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (d: number) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);

describe('photos keep the original file', () => {
  it('stores the original byte for byte, with a separate preview and thumbnail', async () => {
    const { cookie } = await signup(app);
    const p = await newProject(app, cookie);
    const original = fakeHeic(20_000), preview = fakeJpeg(3000), thumb = fakeJpeg(300);
    const id = randomUUID();
    const res = await put(app, cookie, `/api/projects/${p.id}/photos/${id}`, { tag: 'Framing', sha256: sha(original) },
      { image: { buf: original }, preview: { buf: preview }, thumb: { buf: thumb } });
    expect(res.statusCode).toBe(201);
    const photo = res.json().photo;
    expect(photo.originalType).toBe('image/heic');
    expect(photo.bytes).toBe(original.length);
    const o = await app.inject({ method: 'GET', url: photo.originalUrl });
    expect(o.rawPayload.equals(original)).toBe(true);
    expect(o.headers['content-disposition']).toMatch(/attachment; filename="photo-.*\.heic"/);
    expect((await app.inject({ method: 'GET', url: photo.url })).rawPayload.equals(preview)).toBe(true);
    expect((await app.inject({ method: 'GET', url: photo.thumbUrl })).rawPayload.equals(thumb)).toBe(true);
  });

  it('refuses a preview a browser cannot show', async () => {
    const { cookie } = await signup(app);
    const p = await newProject(app, cookie);
    const original = fakeJpeg(2000);
    const res = await put(app, cookie, `/api/projects/${p.id}/photos/${randomUUID()}`, { sha256: sha(original) },
      { image: { buf: original }, preview: { buf: fakeHeic() }, thumb: { buf: fakeJpeg(100) } });
    expect(res.statusCode).toBe(415);
  });
});

describe('permissions are data, not hard-coded roles', () => {
  it('returns the resolved permissions and a stable per-person device key', async () => {
    const owner = await signup(app);
    const me1 = (await api(app, owner.cookie).get('/api/me')).json();
    expect(me1.permissions).toContain('member.manage');
    expect(me1.deviceKey).toMatch(/^[\w-]{43}$/);
    const again = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email: owner.email, password: 'correct horse battery' } });
    const me2 = (await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: String(again.headers['set-cookie']).split(';')[0] } })).json();
    expect(me2.deviceKey).toBe(me1.deviceKey); // the same person can unlock what they left waiting
    const field = await inviteAs(app, owner.cookie, 'field');
    const fme = (await api(app, field.cookie).get('/api/me')).json();
    expect(fme.deviceKey).not.toBe(me1.deviceKey);
    expect(fme.permissions).not.toContain('invoice.view');
  });

  it('lets an owner grant field staff access to archived projects, and nobody else change permissions', async () => {
    const owner = (await signup(app)).cookie;
    const p = await newProject(app, owner, 'Old Job');
    await api(app, owner).post(`/api/projects/${p.id}/archive`);
    const field = (await inviteAs(app, owner, 'field')).cookie;
    const office = (await inviteAs(app, owner, 'office')).cookie;
    expect((await api(app, field).get(`/api/projects/${p.id}`)).statusCode).toBe(404); // restricted by default

    expect((await api(app, office).raw({ method: 'PUT', url: '/api/company/permissions', headers: { ...H, cookie: office }, payload: {} })).statusCode).toBe(403);
    const set = await api(app, owner).raw({ method: 'PUT', url: '/api/company/permissions', headers: { ...H, cookie: owner },
      payload: { field: { grant: ['project.view.archived'] }, owner: { revoke: ['member.manage'] } } });
    expect(set.statusCode).toBe(200);
    expect(set.json().resolved.owner).toContain('member.manage'); // owners cannot lock themselves out
    expect((await api(app, field).get(`/api/projects/${p.id}`)).statusCode).toBe(200);
    const bad = await api(app, owner).raw({ method: 'PUT', url: '/api/company/permissions', headers: { ...H, cookie: owner }, payload: { field: { grant: ['launch.rockets'] } } });
    expect(bad.statusCode).toBe(400);
    const log = (await api(app, owner).get('/api/audit')).json().entries;
    expect(log[0].summary).toBe('Changed role permissions');
  });
});

describe('invitations', () => {
  it('are single-use and can be revoked before use', async () => {
    const owner = (await signup(app)).cookie;
    const inv = (await api(app, owner).post('/api/invites', { email: 'casey@example.test', role: 'field' })).json().invite;
    const token = inv.link.split('#')[1];
    expect((await api(app, owner).del(`/api/invites/${inv.id}`)).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/api/invites/lookup?token=${token}` })).statusCode).toBe(404);
    const acc = await app.inject({ method: 'POST', url: '/api/auth/accept-invite', headers: H, payload: { token, name: 'Casey', password: 'long enough pw' } });
    expect(acc.statusCode).toBe(404);
  });
});

describe('receipts', () => {
  async function uploadReceipt(cookie: string, meta: Record<string, unknown> = {}, id = randomUUID(), image = fakeJpeg(1500)) {
    const res = await put(app, cookie, `/api/receipts/${id}`, { sha256: sha(image), ...meta }, { image: { buf: image }, preview: jpeg(500), thumb: jpeg(100) });
    return { res, id, image };
  }

  it('field staff capture receipts and see only their own; the office reviews and locks them', async () => {
    const owner = (await signup(app)).cookie;
    const p = await newProject(app, owner);
    const field = await inviteAs(app, owner, 'field');
    const office = (await inviteAs(app, owner, 'office')).cookie;

    const r1 = await uploadReceipt(field.cookie, { projectId: p.id, vendor: 'Valley Lumber', amountCents: 18_437, category: 'Materials' });
    expect(r1.res.statusCode).toBe(201);
    const retry = await uploadReceipt(field.cookie, { projectId: p.id }, r1.id, r1.image);
    expect(retry.res.statusCode).toBe(200);
    expect(retry.res.json().duplicate).toBe(true);
    await uploadReceipt(office, { vendor: 'Office Depot-ish' });

    expect((await api(app, field.cookie).get('/api/receipts')).json().receipts).toHaveLength(1);
    expect((await api(app, office).get('/api/receipts')).json().receipts).toHaveLength(2);
    expect((await api(app, office).get(`/api/receipts?projectId=${p.id}`)).json().receipts).toHaveLength(1);

    let rec = (await api(app, field.cookie).get(`/api/receipts/${r1.id}`)).json().receipt;
    const fix = await api(app, field.cookie).patch(`/api/receipts/${r1.id}`, { amountCents: 18_473, version: rec.version });
    expect(fix.statusCode).toBe(200);
    expect((await api(app, field.cookie).patch(`/api/receipts/${r1.id}`, { status: 'reviewed', version: fix.json().receipt.version })).statusCode).toBe(403);

    rec = fix.json().receipt;
    const rev = await api(app, office).patch(`/api/receipts/${r1.id}`, { status: 'reviewed', taxCents: 1400, version: rec.version });
    expect(rev.statusCode).toBe(200);
    expect(rev.json().receipt).toMatchObject({ status: 'reviewed', reviewedBy: { name: 'Test office' }, taxCents: 1400 });
    expect((await api(app, field.cookie).patch(`/api/receipts/${r1.id}`, { notes: 'x', version: rev.json().receipt.version })).statusCode).toBe(403);
    expect((await api(app, field.cookie).del(`/api/receipts/${r1.id}`)).statusCode).toBe(403);
    expect((await api(app, office).patch(`/api/receipts/${r1.id}`, { notes: 'x', version: rec.version })).statusCode).toBe(409); // stale

    const log = (await api(app, owner).get('/api/audit')).json().entries.map((e: { summary: string }) => e.summary);
    expect(log).toContain('Reviewed receipt "Valley Lumber" $184.73');
  });

  it('keeps the original picture and checks its fingerprint', async () => {
    const { cookie } = await signup(app);
    const image = fakeJpeg(4000);
    const bad = await put(app, cookie, `/api/receipts/${randomUUID()}`, { sha256: sha(fakeJpeg(10)) }, { image: { buf: image }, thumb: jpeg(50) });
    expect(bad.statusCode).toBe(422);
    const { res } = await uploadReceipt(cookie, {}, randomUUID(), image);
    const r = res.json().receipt;
    expect((await app.inject({ method: 'GET', url: r.originalUrl })).rawPayload.equals(image)).toBe(true);
    expect(r.status).toBe('needs_review');
  });

  it('cannot be filed against another company\'s project', async () => {
    const a = (await signup(app, 'Company A')).cookie;
    const b = (await signup(app, 'Company B')).cookie;
    const pa = await newProject(app, a);
    expect((await uploadReceipt(b, { projectId: pa.id })).res.statusCode).toBe(404);
    const ra = await uploadReceipt(a, { projectId: pa.id });
    expect((await api(app, b).get(`/api/receipts/${ra.id}`)).statusCode).toBe(404);
  });

  it('can be removed and restored by the person who took it, before review', async () => {
    const { cookie } = await signup(app);
    const { id } = await uploadReceipt(cookie);
    expect((await api(app, cookie).del(`/api/receipts/${id}`)).statusCode).toBe(200);
    expect((await api(app, cookie).get('/api/receipts')).json().receipts).toHaveLength(0);
    expect((await api(app, cookie).post(`/api/receipts/${id}/restore`)).statusCode).toBe(200);
  });
});

describe('incoming invoices', () => {
  it('are tracked from received to paid, never entered twice, and hidden from field staff', async () => {
    const owner = (await signup(app)).cookie;
    const field = (await inviteAs(app, owner, 'field')).cookie;
    const p = await newProject(app, owner);
    const o = api(app, owner);
    expect((await api(app, field).get('/api/invoices')).statusCode).toBe(403);

    const id = randomUUID();
    const body = { id, projectId: p.id, vendor: 'Summit Drywall', invoiceNumber: 'INV-1042', amountCents: 640_000, invoiceDate: addDays(-40), dueDate: addDays(-10) };
    expect((await o.post('/api/invoices', body)).statusCode).toBe(201);
    expect((await o.post('/api/invoices', body)).statusCode).toBe(200); // retry: same record
    const dup = await o.post('/api/invoices', { ...body, id: randomUUID(), vendor: 'summit drywall', invoiceNumber: 'inv-1042' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toBe('duplicate_invoice');

    expect((await o.get('/api/invoices?status=overdue')).json().invoices).toHaveLength(1);
    let inv = (await o.get(`/api/invoices/${id}`)).json().invoice;
    const approved = await o.patch(`/api/invoices/${id}`, { status: 'approved', version: inv.version });
    inv = approved.json().invoice;
    const paid = await o.patch(`/api/invoices/${id}`, { status: 'paid', version: inv.version });
    expect(paid.json().invoice).toMatchObject({ status: 'paid', paidDate: today() });
    expect((await o.get('/api/invoices?status=open')).json().invoices).toHaveLength(0);
    expect((await o.patch(`/api/invoices/${id}`, { notes: 'late', version: inv.version })).statusCode).toBe(409);

    const log = (await o.get('/api/audit')).json().entries.map((e: { summary: string }) => e.summary);
    expect(log).toContain('Invoice "Summit Drywall #INV-1042" $6400.00: approved → paid');
  });

  it('allows a voided invoice number to be entered again', async () => {
    const owner = (await signup(app)).cookie;
    const o = api(app, owner);
    const id = randomUUID();
    await o.post('/api/invoices', { id, vendor: 'Ace Rentals', invoiceNumber: '77', amountCents: 100 });
    const inv = (await o.get(`/api/invoices/${id}`)).json().invoice;
    await o.patch(`/api/invoices/${id}`, { status: 'void', version: inv.version });
    expect((await o.post('/api/invoices', { id: randomUUID(), vendor: 'Ace Rentals', invoiceNumber: '77', amountCents: 120 })).statusCode).toBe(201);
  });

  it('accepts a PDF or photo attachment, checked by content', async () => {
    const owner = (await signup(app)).cookie;
    const id = randomUUID();
    await api(app, owner).post('/api/invoices', { id, vendor: 'Pacific Electric Supply', amountCents: 5000 });
    const pdf = fakePdf(4000);
    const ok = await put(app, owner, `/api/invoices/${id}/file`, { fileName: 'invoice 5531.pdf', sha256: sha(pdf) }, { file: { buf: pdf, type: 'application/pdf' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().invoice.file).toMatchObject({ name: 'invoice 5531.pdf', type: 'application/pdf', bytes: pdf.length });
    expect((await app.inject({ method: 'GET', url: ok.json().invoice.file.url })).rawPayload.equals(pdf)).toBe(true);
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    const bad = await put(app, owner, `/api/invoices/${id}/file`, { fileName: 'x.pdf', sha256: sha(html) }, { file: { buf: html, type: 'application/pdf' } });
    expect(bad.statusCode).toBe(415);
  });
});

describe('schedule', () => {
  it('office plans work; field sees it; dates and people are checked', async () => {
    const owner = (await signup(app)).cookie;
    const other = await signup(app, 'Another Co');
    const otherId = (await api(app, other.cookie).get('/api/me')).json().user.id;
    const field = await inviteAs(app, owner, 'field');
    const p = await newProject(app, owner);
    const o = api(app, owner);
    const item = { id: randomUUID(), projectId: p.id, title: 'Frame walls', startDate: addDays(1), endDate: addDays(3), crew: 'Framing crew', assigneeId: field.userId };
    expect((await o.post('/api/schedule', item)).statusCode).toBe(201);
    expect((await o.post('/api/schedule', { ...item, id: randomUUID(), endDate: addDays(0) })).statusCode).toBe(400);
    expect((await o.post('/api/schedule', { ...item, id: randomUUID(), assigneeId: otherId })).statusCode).toBe(400);
    expect((await api(app, field.cookie).post('/api/schedule', { ...item, id: randomUUID() })).statusCode).toBe(403);

    const week = (await api(app, field.cookie).get(`/api/schedule?from=${addDays(2)}&to=${addDays(8)}`)).json().items;
    expect(week).toHaveLength(1); // overlaps the range even though it starts before it
    expect(week[0]).toMatchObject({ title: 'Frame walls', assignee: { name: 'Test field' } });
    expect((await api(app, field.cookie).get(`/api/schedule?from=${addDays(4)}&to=${addDays(8)}`)).json().items).toHaveLength(0);
    expect((await api(app, field.cookie).get(`/api/schedule?from=${addDays(0)}&to=${addDays(8)}&mine=1`)).json().items).toHaveLength(1);

    const moved = await o.patch(`/api/schedule/${item.id}`, { startDate: addDays(5), endDate: addDays(6), version: week[0].version });
    expect(moved.statusCode).toBe(200);
    expect((await o.patch(`/api/schedule/${item.id}`, { endDate: addDays(4), version: moved.json().item.version })).statusCode).toBe(400);

    await o.post(`/api/projects/${p.id}/archive`);
    expect((await api(app, field.cookie).get(`/api/schedule?from=${addDays(0)}&to=${addDays(30)}`)).json().items).toHaveLength(0);
    expect((await o.get(`/api/schedule?from=${addDays(0)}&to=${addDays(30)}`)).json().items).toHaveLength(1);
  });
});

describe('project documents', () => {
  it('office uploads plans and permits; field can open them but not change them', async () => {
    const owner = (await signup(app)).cookie;
    const field = (await inviteAs(app, owner, 'field')).cookie;
    const p = await newProject(app, owner);
    const pdf = fakePdf(9000), id = randomUUID();
    const meta = { title: 'Permit set rev B', category: 'Permits', fileName: 'permit-set-revB.pdf', sha256: sha(pdf) };
    const up = await put(app, owner, `/api/projects/${p.id}/documents/${id}`, meta, { file: { buf: pdf } });
    expect(up.statusCode).toBe(201);
    expect((await put(app, owner, `/api/projects/${p.id}/documents/${id}`, meta, { file: { buf: pdf } })).statusCode).toBe(200);
    expect((await put(app, field, `/api/projects/${p.id}/documents/${randomUUID()}`, meta, { file: { buf: pdf } })).statusCode).toBe(403);
    const docs = (await api(app, field).get(`/api/projects/${p.id}/documents`)).json().documents;
    expect(docs).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: docs[0].url })).rawPayload.equals(pdf)).toBe(true);
    expect((await api(app, field).del(`/api/documents/${id}`)).statusCode).toBe(403);
    expect((await api(app, owner).del(`/api/documents/${id}`)).statusCode).toBe(200);
    expect((await api(app, field).get(`/api/projects/${p.id}/documents`)).json().documents).toHaveLength(0);
  });
});

describe('the database itself keeps companies apart in the new tables', () => {
  it('shows nothing without a company context and refuses cross-company links', async () => {
    const a = (await signup(app, 'Tenant A')).cookie;
    const b = (await signup(app, 'Tenant B')).cookie;
    const pa = await newProject(app, a);
    const meB = (await api(app, b).get('/api/me')).json();
    await api(app, a).post('/api/invoices', { id: randomUUID(), vendor: 'V', amountCents: 1, projectId: pa.id });
    const c = new pg.Client({ connectionString: TEST_DB });
    await c.connect();
    try {
      for (const t of ['receipts', 'invoices', 'schedule_items', 'documents']) {
        expect((await c.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n).toBe(0);
      }
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`, [meB.company.id, meB.user.id]);
      // Company B tries to attach its invoice to Company A's project: the composite key refuses it.
      await expect(c.query(`INSERT INTO invoices(id, company_id, project_id, created_by, vendor, amount_cents) VALUES ($1,$2,$3,$4,'x',1)`,
        [randomUUID(), meB.company.id, pa.id, meB.user.id])).rejects.toThrow(/foreign key/);
      await c.query('ROLLBACK');
      await expect(c.query('DELETE FROM receipts')).rejects.toThrow(/permission denied/);
    } finally { await c.end(); }
  });
});
