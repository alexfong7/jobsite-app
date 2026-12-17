import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STARTER_TEMPLATES } from '@jobsite/shared';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { jpegHasGps, stripLocation } from '../src/lib/exif.js';
import {
  api, cookieFrom, fakeJpeg, fakePdf, H, inviteAs, makeApp, newProject, put, resetDb, sha, signup, TEST_ADMIN, TEST_DB, type App,
} from './helpers.js';

let app: App;
let admin: pg.Client;
beforeAll(async () => {
  await resetDb(); app = await makeApp();
  admin = new pg.Client({ connectionString: TEST_ADMIN }); await admin.connect();
});
afterAll(async () => { await app.close(); await admin.end(); });

const addDays = (d: number) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
const putJson = (cookie: string, url: string, payload: unknown) => app.inject({ method: 'PUT', url, headers: { ...H, cookie }, payload: payload as any });
/** Admin SQL as one company: row-level security is forced even for the table owner. */
async function asCompany(cid: string, sql: string, args: unknown[] = []) {
  await admin.query('BEGIN');
  try {
    await admin.query(`SELECT set_config('app.company_id', $1, true)`, [cid]);
    const r = await admin.query(sql, args);
    await admin.query('COMMIT');
    return r;
  } catch (e) { await admin.query('ROLLBACK'); throw e; }
}
const companyOf = async (cookie: string) => (await api(app, cookie).get('/api/me')).json().company.id as string;

async function signupPlan(plan: string, companyName = 'Brightline Electric') {
  const email = `solo-${randomBytes(3).toString('hex')}@example.test`;
  const res = await app.inject({ method: 'POST', url: '/api/auth/signup', headers: H, payload: { companyName, companyKind: 'subcontractor', name: 'Priya Natarajan', email, password: 'correct horse battery', plan } });
  return res;
}

/** A small, real JPEG header with an EXIF block holding a GPS directory (latitude ref + latitude). */
function jpegWithGps(): Buffer {
  const t = Buffer.alloc(80); // TIFF, little-endian
  t.write('II', 0, 'latin1'); t.writeUInt16LE(42, 2); t.writeUInt32LE(8, 4);
  t.writeUInt16LE(1, 8);                                   // IFD0: one entry
  t.writeUInt16LE(0x8825, 10); t.writeUInt16LE(4, 12); t.writeUInt32LE(1, 14); t.writeUInt32LE(26, 18); // GPSInfo -> 26
  t.writeUInt32LE(0, 22);                                  // no next IFD
  t.writeUInt16LE(2, 26);                                  // GPS IFD: two entries
  t.writeUInt16LE(1, 28); t.writeUInt16LE(2, 30); t.writeUInt32LE(2, 32); t.write('N\0', 36, 'latin1');          // GPSLatitudeRef "N"
  t.writeUInt16LE(2, 40); t.writeUInt16LE(5, 42); t.writeUInt32LE(3, 44); t.writeUInt32LE(56, 48);              // GPSLatitude -> 56
  t.writeUInt32LE(0, 52);
  for (const [i, v] of [37, 1, 46, 1, 30, 1].entries()) t.writeUInt32LE(v, 56 + i * 4);                       // 37° 46' 30"
  const exif = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), t]);
  const app1 = Buffer.alloc(4); app1[0] = 0xff; app1[1] = 0xe1; app1.writeUInt16BE(exif.length + 2, 2);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, exif, Buffer.from([0xff, 0xda, 0, 2]), randomBytes(500), Buffer.from([0xff, 0xd9])]);
}

describe('location removal (unit)', () => {
  it('blanks GPS in a JPEG without touching the original buffer or the picture data', () => {
    const src = jpegWithGps();
    const before = Buffer.from(src);
    expect(jpegHasGps(src)).toBe(true);
    const out = stripLocation(src, 'image/jpeg');
    expect(out.changed).toBe(true);
    expect(jpegHasGps(out.bytes)).toBe(false);
    expect(out.bytes.length).toBe(src.length);
    expect(src.equals(before)).toBe(true);
    expect(out.bytes.includes(Buffer.from([37, 0, 0, 0, 1, 0, 0, 0, 46]))).toBe(false); // the coordinates are gone
    expect(out.bytes.subarray(-502).equals(src.subarray(-502))).toBe(true);
  });

  it('drops EXIF chunks from PNG and WebP, and leaves files without location alone', () => {
    const chunk = (type: string, data: Buffer) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); return b; };
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', Buffer.alloc(13)), chunk('eXIf', Buffer.from('MM\0*gps')), chunk('IEND', Buffer.alloc(0))]);
    const p = stripLocation(png, 'image/png');
    expect(p.changed).toBe(true);
    expect(p.bytes.includes(Buffer.from('eXIf'))).toBe(false);
    const riff = (chunks: Buffer[]) => { const body = Buffer.concat(chunks); const h = Buffer.alloc(12); h.write('RIFF', 0, 'latin1'); h.writeUInt32LE(body.length + 4, 4); h.write('WEBP', 8, 'latin1'); return Buffer.concat([h, body]); };
    const wchunk = (type: string, data: Buffer) => { const h = Buffer.alloc(8); h.write(type, 0, 'latin1'); h.writeUInt32LE(data.length, 4); return Buffer.concat([h, data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]); };
    const webp = riff([wchunk('VP8X', Buffer.from([0x08, 0, 0, 0, 0, 0, 0, 0, 0, 0])), wchunk('VP8 ', Buffer.alloc(10)), wchunk('EXIF', Buffer.from('gps-here'))]);
    const w = stripLocation(webp, 'image/webp');
    expect(w.changed).toBe(true);
    expect(w.bytes.includes(Buffer.from('gps-here'))).toBe(false);
    expect(w.bytes.readUInt32LE(4)).toBe(w.bytes.length - 8);
    const plain = fakeJpeg(400);
    expect(stripLocation(plain, 'image/jpeg').changed).toBe(false);
  });
});

describe('plans and user limits (configurable, billing simulated)', () => {
  it('publishes the approved catalogue from data', async () => {
    const plans = (await app.inject({ method: 'GET', url: '/api/plans' })).json().plans;
    expect(plans.map((p: any) => [p.id, p.priceCents, p.maxUsers, p.storageBytes])).toEqual([['solo', 3500, 1, 50e9], ['team', 6000, 5, 100e9]]);
    const { cookie } = await signup(app);
    const plan = (await api(app, cookie).get('/api/plan')).json();
    expect(plan.simulated).toBe(true);
    expect(plan.current.plan.id).toBe('team');
    expect(plan.catalog.storageAddons.map((a: any) => [a.id, a.bytes, a.priceCents])).toEqual([['extra_50', 50e9, 300], ['extra_100', 100e9, 500], ['extra_250', 250e9, 1000]]);
    expect(plan.catalog.featureAddons.map((f: any) => f.id).sort()).toEqual(['ai_receipts', 'premium_templates']);
    // A price change is a data change, not a code change.
    await admin.query(`UPDATE plans SET price_cents = 3600 WHERE id = 'solo'`);
    expect((await app.inject({ method: 'GET', url: '/api/plans' })).json().plans[0].priceCents).toBe(3600);
    await admin.query(`UPDATE plans SET price_cents = 3500 WHERE id = 'solo'`);
  });

  it('Solo is one person: inviting is refused', async () => {
    const res = await signupPlan('solo');
    expect(res.statusCode).toBe(201);
    const c = api(app, cookieFrom(res));
    expect((await c.get('/api/plan')).json().current.plan.id).toBe('solo');
    const inv = await c.post('/api/invites', { email: 'helper@example.test', role: 'field' });
    expect(inv.statusCode).toBe(409);
    expect(inv.json().error).toBe('user_limit');
    expect((await signupPlan('enterprise')).statusCode).toBe(400);
  });

  it('Team allows five people, counting pending invites, and checks again when an invite is accepted', async () => {
    const owner = await signup(app);
    const c = api(app, owner.cookie);
    const links: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await c.post('/api/invites', { email: `crew${i}-${randomBytes(2).toString('hex')}@example.test`, role: 'field' });
      expect(r.statusCode).toBe(201);
      links.push(r.json().invite.link.split('#')[1]);
    }
    const fifth = await c.post('/api/invites', { email: 'one-too-many@example.test', role: 'field' });
    expect(fifth.statusCode).toBe(409);
    expect(fifth.json().error).toBe('user_limit');
    // Shrinking the limit underneath pending invites: accepting is refused, not silently over the limit.
    await admin.query(`UPDATE plans SET max_users = 2 WHERE id = 'team'`);
    try {
      const ok = await app.inject({ method: 'POST', url: '/api/auth/accept-invite', headers: H, payload: { token: links[0], name: 'Crew A', password: 'crew password 123' } });
      expect(ok.statusCode).toBe(200);
      const no = await app.inject({ method: 'POST', url: '/api/auth/accept-invite', headers: H, payload: { token: links[1], name: 'Crew B', password: 'crew password 123' } });
      expect(no.statusCode).toBe(409);
      expect(no.json().error).toBe('user_limit');
    } finally { await admin.query(`UPDATE plans SET max_users = 5 WHERE id = 'team'`); }
  });

  it('changes plan and extra storage (simulated), refuses a plan smaller than the team, and only owners may do it', async () => {
    const owner = await signup(app);
    const office = await inviteAs(app, owner.cookie, 'office');
    expect((await putJson(office.cookie, '/api/plan', { planId: 'team' })).statusCode).toBe(403);
    const small = await putJson(owner.cookie, '/api/plan', { planId: 'solo' });
    expect(small.statusCode).toBe(409);
    expect(small.json().error).toBe('user_limit');
    const r = await putJson(owner.cookie, '/api/plan', { planId: 'team', storageAddons: { extra_100: 1, extra_250: 2 } });
    expect(r.statusCode).toBe(200);
    expect(r.json().simulated).toBe(true);
    expect(r.json().current.allowanceBytes).toBe(100e9 + 100e9 + 500e9);
    expect(r.json().current.monthlyCents).toBe(6000 + 500 + 2000);
    expect((await putJson(owner.cookie, '/api/plan', { planId: 'team', storageAddons: { extra_999: 1 } })).statusCode).toBe(400);
    const audit = (await api(app, owner.cookie).get('/api/audit')).json().entries;
    expect(audit.some((e: any) => /extra storage \(simulated, no charge\)/.test(e.summary))).toBe(true);
  });
});

describe('storage usage and alerts', () => {
  it('counts originals only, includes archived projects, and stops counting removed files', async () => {
    const { cookie } = await signup(app);
    const c = api(app, cookie);
    const p1 = await newProject(app, cookie, 'Alder Street ADU');
    const p2 = await newProject(app, cookie, 'Marsh Avenue remodel');
    const original = fakeJpeg(10_000), preview = fakeJpeg(3000), thumb = fakeJpeg(500);
    const ph = randomUUID();
    expect((await put(app, cookie, `/api/projects/${p1.id}/photos/${ph}`, { sha256: sha(original) }, { image: { buf: original }, preview: { buf: preview }, thumb: { buf: thumb } })).statusCode).toBe(201);
    const doc = fakePdf(20_000);
    expect((await put(app, cookie, `/api/projects/${p2.id}/documents/${randomUUID()}`, { title: 'Permit set', category: 'Permits', fileName: 'permit-set.pdf', sha256: sha(doc) }, { file: { buf: doc, type: 'application/pdf' } })).statusCode).toBe(201);
    let u = (await c.get('/api/storage')).json().usage;
    expect(u.usedBytes).toBe(original.length + doc.length); // no previews, no thumbnails
    expect(u.categories.find((x: any) => x.category === 'photos').bytes).toBe(original.length);
    expect(u.projects.find((x: any) => x.id === p2.id).bytes).toBe(doc.length);

    expect((await c.post(`/api/projects/${p2.id}/archive`)).statusCode).toBe(200);
    u = (await c.get('/api/storage')).json().usage;
    expect(u.usedBytes).toBe(original.length + doc.length);
    expect(u.projects.find((x: any) => x.id === p2.id).status).toBe('archived');

    expect((await c.del(`/api/photos/${ph}`)).statusCode).toBe(200);
    u = (await c.get('/api/storage')).json().usage;
    expect(u.usedBytes).toBe(doc.length);
  });

  it('notifies at 80%, 95% and 100%, never blocks or deletes, and alerts again after usage falls and rises', async () => {
    await admin.query(`INSERT INTO plans(id, name, price_cents, max_users, storage_bytes, active, sort) VALUES ('test_tiny', 'Tiny (test)', 0, 5, 10000, false, 99) ON CONFLICT DO NOTHING`);
    const owner = await signup(app);
    const field = await inviteAs(app, owner.cookie, 'field');
    const cid = await companyOf(owner.cookie);
    expect((await asCompany(cid, `UPDATE companies SET plan_id = 'test_tiny' WHERE id = $1`, [cid])).rowCount).toBe(1);
    const p = await newProject(app, owner.cookie);
    const up = (n: number) => { const b = fakeJpeg(n - 4); return put(app, owner.cookie, `/api/projects/${p.id}/photos/${randomUUID()}`, { sha256: sha(b) }, { image: { buf: b }, thumb: { buf: fakeJpeg(50) } }); };
    const notes = async (cookie = owner.cookie) => (await api(app, cookie).get('/api/notifications')).json().notifications;

    expect((await up(7000)).statusCode).toBe(201);
    expect(await notes()).toEqual([]);
    const r80 = await up(1500);                 // 85%
    expect(r80.statusCode).toBe(201);
    expect((await notes()).map((n: any) => n.kind)).toEqual(['storage.80']);
    expect(await notes(field.cookie)).toEqual([]); // field staff do not see plan matters
    const big = await up(1200);                 // 97%
    expect(big.statusCode).toBe(201);
    expect((await notes()).map((n: any) => n.kind)).toEqual(['storage.95']); // the 80% alert is superseded
    const over = await up(2000);                // 117%: still accepted, nothing deleted
    expect(over.statusCode).toBe(201);
    expect((await notes()).map((n: any) => n.kind)).toEqual(['storage.100']);
    expect((await api(app, owner.cookie).get(`/api/projects/${p.id}/photos`)).json().photos).toHaveLength(4);

    // Dismiss, free space, then cross again: a new alert arrives.
    const id = (await notes())[0].id;
    expect((await api(app, owner.cookie).post(`/api/notifications/${id}/dismiss`)).statusCode).toBe(200);
    expect(await notes()).toEqual([]);
    expect((await api(app, field.cookie).post(`/api/notifications/${id}/dismiss`)).statusCode).toBe(404);
    expect((await api(app, owner.cookie).del(`/api/photos/${over.json().photo.id}`)).statusCode).toBe(200);
    expect((await api(app, owner.cookie).del(`/api/photos/${big.json().photo.id}`)).statusCode).toBe(200); // 85%
    const lvl = (await asCompany(cid, 'SELECT storage_alert_level FROM companies WHERE id = $1', [cid])).rows[0].storage_alert_level;
    expect(lvl).toBe(80);
    expect((await up(1200)).statusCode).toBe(201);
    expect((await notes()).map((n: any) => n.kind)).toEqual(['storage.95']);
  });
});

describe('project export', () => {
  async function unzip(buf: Buffer) {
    const dir = mkdtempSync(join(tmpdir(), 'export-'));
    writeFileSync(join(dir, 'x.zip'), buf);
    execFileSync('unzip', ['-q', '-o', 'x.zip', '-d', 'out'], { cwd: dir });
    const full = execFileSync('unzip', ['-Z1', 'x.zip'], { cwd: dir }).toString().trim().split('\n');
    const root = full[0]!.split('/')[0]!;
    expect(full.every((n) => n.startsWith(`${root}/`))).toBe(true); // one folder, named for the project
    const list = full.map((n) => n.slice(root.length + 1));
    return { list, read: (name: string) => readFileSync(join(dir, 'out', root, name)) };
  }

  it('exports every original and record; removes location by default and keeps it only when asked', async () => {
    const owner = await signup(app);
    const c = api(app, owner.cookie);
    const p = await newProject(app, owner.cookie);
    const gps = jpegWithGps();
    const ph = await put(app, owner.cookie, `/api/projects/${p.id}/photos/${randomUUID()}`, { caption: '=HYPERLINK("x")', tag: 'Framing', sha256: sha(gps) }, { image: { buf: gps }, thumb: { buf: fakeJpeg(50) } });
    expect(ph.statusCode).toBe(201);
    const doc = fakePdf(3000);
    await put(app, owner.cookie, `/api/projects/${p.id}/documents/${randomUUID()}`, { title: 'Permit set', category: 'Permits', fileName: 'permit-set.pdf', sha256: sha(doc) }, { file: { buf: doc, type: 'application/pdf' } });
    const iid = randomUUID();
    await c.post(`/api/projects/${p.id}/inspections`, { id: iid, name: 'Footing', scheduledDate: addDays(2) });

    const res = await c.get(`/api/projects/${p.id}/export`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    const z = await unzip(res.rawPayload);
    for (const f of ['README.txt', 'project.json', 'photos.csv', 'documents.csv', 'inspections.csv', 'activity.csv']) expect(z.list.some((n) => n.endsWith(f))).toBe(true);
    const photoName = z.list.find((n) => n.startsWith('photos/') && n.endsWith('.jpg'))!;
    expect(jpegHasGps(z.read(photoName))).toBe(false);
    const docName = z.list.find((n) => n.startsWith('documents/'))!;
    expect(z.read(docName).equals(doc)).toBe(true);
    expect(z.read('photos.csv').toString()).toContain(`'=HYPERLINK`); // formula injection neutralised
    expect(JSON.parse(z.read('project.json').toString()).project.id).toBe(p.id);

    const kept = await unzip((await c.get(`/api/projects/${p.id}/export?location=keep`)).rawPayload);
    expect(jpegHasGps(kept.read(kept.list.find((n) => n.startsWith('photos/') && n.endsWith('.jpg'))!))).toBe(true);

    // The stored original still has its location.
    const stored = await app.inject({ method: 'GET', url: ph.json().photo.originalUrl });
    expect(jpegHasGps(stored.rawPayload)).toBe(true);
    const share = await c.get(`/api/photos/${ph.json().photo.id}/share-copy`);
    expect(share.statusCode).toBe(200);
    expect(jpegHasGps(share.rawPayload)).toBe(false);

    // Exports are recorded; Field cannot export by default.
    expect((await c.get('/api/audit')).json().entries.some((e: any) => /export/i.test(e.summary))).toBe(true);
    const field = await inviteAs(app, owner.cookie, 'field');
    expect((await api(app, field.cookie).get(`/api/projects/${p.id}/export`)).statusCode).toBe(403);
  });

  it('exports archived projects (export, then remove, frees storage)', async () => {
    const { cookie } = await signup(app);
    const p = await newProject(app, cookie);
    await api(app, cookie).post(`/api/projects/${p.id}/archive`);
    expect((await api(app, cookie).get(`/api/projects/${p.id}/export`)).statusCode).toBe(200);
  });
});

describe('inspection tracker', () => {
  it('builds a checklist from a starter template, once, then reorders with a stale check', async () => {
    const { cookie } = await signup(app);
    const c = api(app, cookie);
    const p = await newProject(app, cookie);
    const tpl = STARTER_TEMPLATES.find((t) => t.id === 'starter-adu')!;
    const ids = tpl.items.map(() => randomUUID());
    const first = await c.post(`/api/projects/${p.id}/inspections/apply-template`, { templateId: tpl.id, ids });
    expect(first.statusCode).toBe(201);
    expect(first.json().added).toBe(tpl.items.length);
    const again = await c.post(`/api/projects/${p.id}/inspections/apply-template`, { templateId: tpl.id, ids });
    expect(again.statusCode).toBe(200);
    expect(again.json().added).toBe(0);
    expect((await c.post(`/api/projects/${p.id}/inspections/apply-template`, { templateId: tpl.id, ids: ids.slice(1) })).statusCode).toBe(400);
    expect((await c.post(`/api/projects/${p.id}/inspections/apply-template`, { templateId: 'starter-nope', ids })).statusCode).toBe(404);

    const list = (await c.get(`/api/projects/${p.id}/inspections`)).json().inspections;
    expect(list.map((i: any) => i.name)).toEqual(tpl.items.map((i) => i.name));
    const reversed = [...list].reverse().map((i: any) => i.id);
    const ro = await putJson(cookie, `/api/projects/${p.id}/inspections/order`, { ids: reversed });
    expect(ro.statusCode).toBe(200);
    expect(ro.json().inspections.map((i: any) => i.id)).toEqual(reversed);
    expect((await putJson(cookie, `/api/projects/${p.id}/inspections/order`, { ids: reversed.slice(1) })).json().error).toBe('stale');
  });

  it('tracks dates, people, inspector, results, corrections and reinspections', async () => {
    const owner = await signup(app);
    const field = await inviteAs(app, owner.cookie, 'field');
    const c = api(app, owner.cookie);
    const p = await newProject(app, owner.cookie);
    const id = randomUUID();
    const created = await c.post(`/api/projects/${p.id}/inspections`, {
      id, name: 'Rough electrical', kind: 'required', scheduledDate: addDays(1), scheduledWindow: 'AM', responsibleId: field.userId,
      inspectorName: 'R. Okafor', inspectorOrg: 'City building department', reference: 'BLD-2026-0412',
    });
    expect(created.statusCode).toBe(201);
    let ins = created.json().inspection;
    expect(ins.status).toBe('scheduled');
    expect(ins.responsible.id).toBe(field.userId);

    // Field staff record a result (default), but cannot change the checklist.
    const f = api(app, field.cookie);
    expect((await f.patch(`/api/inspections/${id}`, { name: 'x', version: ins.version })).statusCode).toBe(403);
    expect((await f.post(`/api/inspections/${id}/results`, { id: randomUUID(), inspectedOn: addDays(5), result: 'pass' })).statusCode).toBe(400);
    const rid = randomUUID();
    const fail = await f.post(`/api/inspections/${id}/results`, {
      id: rid, inspectedOn: addDays(0), result: 'fail', notes: 'Two items',
      corrections: [{ id: 'c1', text: 'Add nail plates at kitchen wall', done: false }, { id: 'c2', text: 'Label panel', done: false }],
    });
    expect(fail.statusCode).toBe(201);
    ins = fail.json().inspection;
    expect(ins.status).toBe('failed');
    expect(ins.results).toHaveLength(1);
    expect(ins.results[0].attempt).toBe(1);
    // Same result sent twice (lost reply): no second visit.
    expect((await f.post(`/api/inspections/${id}/results`, { id: rid, inspectedOn: addDays(0), result: 'fail' })).json().duplicate).toBe(true);

    const res0 = ins.results[0];
    const tick = await f.patch(`/api/inspection-results/${res0.id}`, { corrections: [{ id: 'c1', text: res0.corrections[0].text, done: true }, res0.corrections[1]], version: res0.version });
    expect(tick.statusCode).toBe(200);
    expect(tick.json().inspection.results[0].corrections[0].done).toBe(true);
    expect((await f.patch(`/api/inspection-results/${res0.id}`, { notes: 'stale', version: res0.version })).json().error).toBe('stale');

    ins = tick.json().inspection;
    const re = await c.patch(`/api/inspections/${id}`, { scheduledDate: addDays(3), version: ins.version });
    expect(re.json().inspection.status).toBe('scheduled');
    const pass = await f.post(`/api/inspections/${id}/results`, { id: randomUUID(), inspectedOn: addDays(0), result: 'pass' });
    expect(pass.json().inspection.status).toBe('passed');
    expect(pass.json().inspection.results.map((r: any) => r.attempt).sort()).toEqual([1, 2]);

    // Special and internal QC inspections; "not needed".
    const qc = randomUUID();
    const q = (await c.post(`/api/projects/${p.id}/inspections`, { id: qc, name: 'Pre-drywall walk', kind: 'qc' })).json().inspection;
    expect(q.status).toBe('not_scheduled');
    const na = await c.patch(`/api/inspections/${qc}`, { notApplicable: true, version: q.version });
    expect(na.json().inspection.status).toBe('not_applicable');

    // Remove and restore.
    expect((await c.del(`/api/inspections/${qc}`)).statusCode).toBe(200);
    expect((await c.get(`/api/projects/${p.id}/inspections`)).json().inspections.map((i: any) => i.id)).not.toContain(qc);
    expect((await c.post(`/api/inspections/${qc}/restore`)).statusCode).toBe(200);
  });

  it('attaches reports and photos, counts them toward storage, and blocks changes on archived projects', async () => {
    const owner = await signup(app);
    const field = await inviteAs(app, owner.cookie, 'field');
    const c = api(app, owner.cookie);
    const p = await newProject(app, owner.cookie);
    const id = randomUUID();
    await c.post(`/api/projects/${p.id}/inspections`, { id, name: 'Footing' });
    const pdf = fakePdf(4000);
    const fid = randomUUID();
    const up = await put(app, field.cookie, `/api/inspections/${id}/files/${fid}`, { kind: 'report', fileName: 'footing-report.pdf', sha256: sha(pdf) }, { file: { buf: pdf, type: 'application/pdf' } });
    expect(up.statusCode).toBe(201);
    const file = up.json().inspection.files[0];
    expect(file.kind).toBe('report');
    expect((await app.inject({ method: 'GET', url: file.url })).rawPayload.equals(pdf)).toBe(true);
    expect((await put(app, field.cookie, `/api/inspections/${id}/files/${fid}`, { kind: 'report', fileName: 'footing-report.pdf', sha256: sha(pdf) }, { file: { buf: pdf, type: 'application/pdf' } })).json().duplicate).toBe(true);
    expect((await put(app, field.cookie, `/api/inspections/${id}/files/${randomUUID()}`, { kind: 'report', fileName: 'x.pdf', sha256: '0'.repeat(64) }, { file: { buf: pdf } })).statusCode).toBe(422);
    expect((await c.get('/api/storage')).json().usage.categories.find((x: any) => x.category === 'inspections').bytes).toBe(pdf.length);

    // Another field person cannot remove someone else's attachment.
    const field2 = await inviteAs(app, owner.cookie, 'field');
    expect((await api(app, field2.cookie).del(`/api/inspection-files/${fid}`)).statusCode).toBe(403);

    await c.post(`/api/projects/${p.id}/archive`);
    // Field staff cannot see archived projects at all; owners can, read-only.
    expect((await api(app, field.cookie).post(`/api/inspections/${id}/results`, { id: randomUUID(), inspectedOn: addDays(0), result: 'pass' })).statusCode).toBe(404);
    expect((await c.post(`/api/inspections/${id}/results`, { id: randomUUID(), inspectedOn: addDays(0), result: 'pass' })).statusCode).toBe(409);
    expect((await c.del(`/api/inspection-files/${fid}`)).statusCode).toBe(409);
    expect((await c.post(`/api/projects/${p.id}/inspections`, { id: randomUUID(), name: 'x' })).statusCode).toBe(409);
  });

  it('saves company templates, edits them with a stale check, and applies them', async () => {
    const { cookie } = await signup(app);
    const c = api(app, cookie);
    const p = await newProject(app, cookie);
    for (const name of ['Footing', 'Steel special inspection', 'Final']) await c.post(`/api/projects/${p.id}/inspections`, { id: randomUUID(), name, kind: name.startsWith('Steel') ? 'special' : 'required' });
    const tid = randomUUID();
    const saved = await c.post(`/api/projects/${p.id}/inspections/save-template`, { id: tid, name: 'Ridgeline ADU standard' });
    expect(saved.statusCode).toBe(201);
    const t = saved.json().template;
    expect(t.items.map((i: any) => i.kind)).toEqual(['required', 'special', 'required']);
    const edited = await c.patch(`/api/inspection-templates/${tid}`, { items: [...t.items, { name: 'Owner walkthrough', kind: 'qc' }], version: t.version });
    expect(edited.statusCode).toBe(200);
    expect((await c.patch(`/api/inspection-templates/${tid}`, { name: 'x', version: t.version })).json().error).toBe('stale');
    const all = (await c.get('/api/inspection-templates')).json();
    expect(all.starter.length).toBeGreaterThanOrEqual(10);
    expect(all.company.map((x: any) => x.id)).toEqual([tid]);

    const p2 = await newProject(app, cookie, 'Second ADU');
    const applied = await c.post(`/api/projects/${p2.id}/inspections/apply-template`, { templateId: tid, ids: [1, 2, 3, 4].map(() => randomUUID()) });
    expect(applied.json().inspections.map((i: any) => i.name)).toEqual(['Footing', 'Steel special inspection', 'Final', 'Owner walkthrough']);
    expect((await c.del(`/api/inspection-templates/${tid}`)).statusCode).toBe(200);
    expect((await c.get('/api/inspection-templates')).json().company).toEqual([]);

    // Templates belong to one company.
    const other = await signup(app, 'Harbor Homes');
    const p3 = await newProject(app, other.cookie);
    const t2 = randomUUID();
    await c.post('/api/inspection-templates', { id: t2, name: 'Private', items: [{ name: 'A' }] });
    expect((await api(app, other.cookie).post(`/api/projects/${p3.id}/inspections/apply-template`, { templateId: t2, ids: [randomUUID()] })).statusCode).toBe(404);
  });

  it('puts scheduled inspections on the calendar and lookahead', async () => {
    const { cookie } = await signup(app);
    const c = api(app, cookie);
    const p = await newProject(app, cookie);
    const id = randomUUID();
    await c.post(`/api/projects/${p.id}/inspections`, { id, name: 'Framing', scheduledDate: addDays(2), scheduledWindow: '8–10 AM' });
    await c.post(`/api/projects/${p.id}/inspections`, { id: randomUUID(), name: 'Final' }); // not scheduled: not on the calendar
    const s = (await c.get(`/api/schedule?from=${addDays(0)}&to=${addDays(7)}`)).json();
    expect(s.inspections.map((i: any) => [i.id, i.date, i.window, i.projectName])).toEqual([[id, addDays(2), '8–10 AM', 'Alder Street ADU']]);
  });
});

describe('permissions customised by the owner', () => {
  it('adjusts one person without changing their role, and refuses owner-only grants', async () => {
    const owner = await signup(app);
    const field = await inviteAs(app, owner.cookie, 'field');
    const office = await inviteAs(app, owner.cookie, 'office');
    const c = api(app, owner.cookie);
    expect((await api(app, field.cookie).get('/api/me')).json().permissions).not.toContain('schedule.manage');
    const r = await putJson(owner.cookie, `/api/members/${field.userId}/permissions`, { grant: ['schedule.manage'], revoke: ['photo.add'] });
    expect(r.statusCode).toBe(200);
    const me = (await api(app, field.cookie).get('/api/me')).json();
    expect(me.permissions).toContain('schedule.manage');
    expect(me.permissions).not.toContain('photo.add');
    expect(me.role).toBe('field');
    const members = (await c.get('/api/members')).json().members;
    expect(members.find((m: any) => m.userId === field.userId || m.id === field.userId).customised).toBe(true);

    for (const p of ['member.manage', 'company.settings', 'plan.manage']) {
      expect((await putJson(owner.cookie, `/api/members/${field.userId}/permissions`, { grant: [p] })).statusCode).toBe(400);
    }
    expect((await putJson(owner.cookie, `/api/members/${field.userId}/permissions`, { grant: ['not.a.permission'] })).statusCode).toBe(400);
    expect((await putJson(owner.cookie, `/api/members/${field.userId}/permissions`, { grant: ['photo.add'], revoke: ['photo.add'] })).statusCode).toBe(400);
    // Office cannot change anyone's permissions.
    expect((await putJson(office.cookie, `/api/members/${field.userId}/permissions`, {})).statusCode).toBe(403);
    // Back to role defaults.
    expect((await putJson(owner.cookie, `/api/members/${field.userId}/permissions`, {})).json().changes).toEqual({});
    expect((await api(app, field.cookie).get('/api/me')).json().permissions).toContain('photo.add');
    // Changes are in the activity log.
    expect((await c.get('/api/audit')).json().entries.some((e: any) => /permission/i.test(e.summary))).toBe(true);
  });

  it('validates company-wide role changes and keeps owners in control', async () => {
    const owner = await signup(app);
    expect((await putJson(owner.cookie, '/api/company/permissions', { office: { grant: ['plan.manage'] } })).statusCode).toBe(400);
    expect((await putJson(owner.cookie, '/api/company/permissions', { field: { grant: ['bogus'] } })).statusCode).toBe(400);
    const ok = await putJson(owner.cookie, '/api/company/permissions', { field: { revoke: ['inspection.result'] }, owner: { revoke: ['plan.manage'] } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().resolved.owner).toContain('plan.manage'); // owners cannot lock themselves out
    expect(ok.json().resolved.field).not.toContain('inspection.result');
  });
});

describe('invoice payment dates', () => {
  it('lets authorised people set and correct the paid date, within rules', async () => {
    const owner = await signup(app);
    const c = api(app, owner.cookie);
    const id = randomUUID();
    let inv = (await c.post('/api/invoices', { id, vendor: 'Valley Lumber', amountCents: 125000 })).json().invoice;
    expect((await c.patch(`/api/invoices/${id}`, { paidDate: addDays(-1), version: inv.version })).statusCode).toBe(400); // not paid yet
    inv = (await c.patch(`/api/invoices/${id}`, { status: 'paid', version: inv.version })).json().invoice;
    expect(inv.paidDate).toBe(addDays(0));
    const fixed = await c.patch(`/api/invoices/${id}`, { paidDate: addDays(-3), version: inv.version });
    expect(fixed.statusCode).toBe(200);
    inv = fixed.json().invoice;
    expect(inv.paidDate).toBe(addDays(-3));
    expect((await c.patch(`/api/invoices/${id}`, { paidDate: addDays(10), version: inv.version })).statusCode).toBe(400);
    expect((await c.patch(`/api/invoices/${id}`, { paidDate: null, version: inv.version })).statusCode).toBe(400);
    const field = await inviteAs(app, owner.cookie, 'field');
    expect((await api(app, field.cookie).patch(`/api/invoices/${id}`, { paidDate: addDays(-2), version: inv.version })).statusCode).toBe(403);
    inv = (await c.patch(`/api/invoices/${id}`, { status: 'approved', version: inv.version })).json().invoice;
    expect(inv.paidDate).toBeNull();
  });
});

describe('device key rotation (server side)', () => {
  it('serves the current key id and the previous keys, derived per person', async () => {
    const cfg = loadConfig({
      env: 'test', databaseUrl: TEST_DB, databaseAdminUrl: TEST_ADMIN, publicOrigin: 'http://localhost:5173',
      storage: { driver: 'local', dir: mkdtempSync(join(tmpdir(), 'jobsite-files-')) },
      deviceKeyId: 'k2', deviceKeySecret: 'second-secret-for-tests-0123456789abcdef', deviceKeysPrevious: [{ id: 'k1', secret: loadConfig({ env: 'test' }).deviceKeySecret }],
    });
    const rotated = await buildApp(cfg);
    try {
      const { cookie } = await signup(app);
      const before = (await api(app, cookie).get('/api/me')).json();
      expect(before.deviceKeyId).toBe('k1');
      expect(before.deviceKeysPrevious).toEqual([]);
      const after = (await rotated.inject({ method: 'GET', url: '/api/me', headers: { cookie } })).json();
      expect(after.deviceKeyId).toBe('k2');
      expect(after.deviceKey).not.toBe(before.deviceKey);
      expect(after.deviceKeysPrevious).toEqual([{ id: 'k1', key: before.deviceKey }]); // waiting captures can still be opened
    } finally { await rotated.close(); }
  });

  it('refuses a configuration that reuses the current id as a previous id', () => {
    const prev = { ...process.env };
    try {
      process.env.DEVICE_KEY_ID = 'k3'; process.env.DEVICE_KEY_PREVIOUS = 'k3:abc';
      expect(() => loadConfig({ env: 'test' })).toThrow();
    } finally { process.env = prev; }
  });
});

describe('company isolation on the new tables', () => {
  it('hides another company’s inspections, files, templates and notifications, and the app role cannot delete', async () => {
    const a = await signup(app, 'Ridgeline Builders');
    const b = await signup(app, 'Harbor Homes');
    const p = await newProject(app, a.cookie);
    const id = randomUUID();
    const ins = (await api(app, a.cookie).post(`/api/projects/${p.id}/inspections`, { id, name: 'Footing' })).json().inspection;
    const other = api(app, b.cookie);
    expect((await other.patch(`/api/inspections/${id}`, { name: 'x', version: ins.version })).statusCode).toBe(404);
    expect((await other.post(`/api/inspections/${id}/results`, { id: randomUUID(), inspectedOn: addDays(0), result: 'pass' })).statusCode).toBe(404);
    expect((await other.get(`/api/projects/${p.id}/inspections`)).statusCode).toBe(404);
    expect((await other.get(`/api/projects/${p.id}/export`)).statusCode).toBe(404);

    const c = new pg.Client({ connectionString: TEST_DB }); await c.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.company_id', $1, true)`, [await companyOf(b.cookie)]);
      for (const t of ['inspections', 'inspection_results', 'inspection_files', 'inspection_templates', 'notifications']) {
        expect((await c.query(`SELECT count(*) FROM ${t}`)).rows[0].count).toBe(0);
      }
      await expect(c.query('DELETE FROM inspections')).rejects.toThrow(/permission denied/);
      await c.query('ROLLBACK');
    } finally { await c.end(); }
  });
});
