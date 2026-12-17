/**
 * Loads FICTIONAL demo data into the local database, through the real API (same checks, same audit log).
 * Every company, person, address and photo here is made up. Photos are generated pictures, not real job sites.
 *
 *   npm run seed            add demo data (refuses if it is already there)
 *   npm run db:reset && npm run seed   start over
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { migrate } from './db/migrate.js';

export const DEMO_PASSWORD = 'demo-password-123';
const H = { 'x-requested-with': 'jobsite' };

// ---------- tiny PNG encoder (RGB, no dependencies) ----------
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (b: Buffer) => { let c = -1; for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w: number, h: number, px: (x: number, y: number) => [number, number, number]) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) { const [r, g, b] = px(x, y); raw[o + 1 + x * 3] = r; raw[o + 2 + x * 3] = g; raw[o + 3 + x * 3] = b; }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

type RGB = [number, number, number];
const mix = (a: RGB, b: RGB, t: number): RGB => [0, 1, 2].map((i) => Math.round(a[i]! + (b[i]! - a[i]!) * t)) as RGB;
/** A simple, obviously-generated "scene": sky, ground and a few vertical members (studs, posts or pipes). */
function scene(seed: number, w: number, h: number) {
  const palettes: { sky: [RGB, RGB]; ground: RGB; member: RGB; wall: RGB }[] = [
    { sky: [[150, 190, 225], [225, 235, 240]], ground: [120, 98, 72], member: [214, 178, 122], wall: [190, 160, 112] }, // framing
    { sky: [[120, 160, 200], [210, 220, 230]], ground: [140, 140, 136], member: [170, 170, 165], wall: [150, 150, 146] }, // concrete
    { sky: [[236, 232, 224], [236, 232, 224]], ground: [196, 186, 170], member: [242, 96, 12], wall: [226, 222, 214] },   // interior, orange conduit
    { sky: [[160, 200, 220], [230, 238, 242]], ground: [96, 120, 80], member: [60, 64, 70], wall: [176, 184, 190] },      // exterior
  ];
  const p = palettes[seed % palettes.length]!;
  const horizon = Math.round(h * (0.58 + (seed % 3) * 0.05));
  const wallTop = Math.round(h * 0.22), wallL = Math.round(w * 0.12), wallR = Math.round(w * 0.88);
  const step = Math.round(w / (8 + (seed % 5)));
  const rnd = (x: number, y: number) => ((x * 73856093) ^ (y * 19349663) ^ (seed * 83492791)) & 15;
  return png(w, h, (x, y) => {
    let c: RGB = y < horizon ? mix(p.sky[0], p.sky[1], y / horizon) : mix(p.ground, [p.ground[0] - 30, p.ground[1] - 30, p.ground[2] - 30] as RGB, (y - horizon) / (h - horizon));
    const inWall = x > wallL && x < wallR && y > wallTop && y < horizon;
    if (inWall) {
      const plate = y < wallTop + h * 0.03 || y > horizon - h * 0.03;
      const stud = (x - wallL) % step < Math.max(3, step * 0.16);
      if (plate || stud) c = p.member; else if (seed % 2) c = mix(c, p.wall, 0.35);
    }
    const n = rnd(x, y) - 8;
    return [Math.max(0, Math.min(255, c[0] + n)), Math.max(0, Math.min(255, c[1] + n)), Math.max(0, Math.min(255, c[2] + n))];
  });
}

/** A receipt-like picture: white slip, grey text lines, a bold total line. Clearly generated. */
function receiptImage(seed: number, w = 600, h = 1000) {
  const lines = 10 + (seed % 6);
  return png(w, h, (x, y) => {
    const bg: RGB = [70 + (seed * 13) % 40, 64, 58];
    const left = w * 0.12, right = w * 0.88;
    if (x < left || x > right || y < h * 0.04 || y > h * 0.96) return bg;
    const row = Math.floor((y - h * 0.1) / (h * 0.05));
    const inRow = ((y - h * 0.1) % (h * 0.05)) < h * 0.018;
    const len = 0.35 + ((row * 37 + seed * 11) % 50) / 100;
    if (row === 0 && inRow && x < left + (right - left) * 0.6) return [40, 40, 40];
    if (row > 1 && row < lines && inRow && x < left + (right - left) * len) return [140, 140, 140];
    if (row > 1 && row < lines && inRow && x > right - (right - left) * 0.18) return [120, 120, 120];
    if (row === lines + 1 && inRow) return [30, 30, 30];
    return [250, 249, 246];
  });
}

/** Minimal one-page PDF with a few lines of text, marked as fictional. */
function pdf(title: string, lines: string[]) {
  const esc = (t: string) => t.replace(/[\\()]/g, (c) => '\\' + c);
  const text = ['BT', '/F1 22 Tf', '72 740 Td', `(${esc(title)}) Tj`, '/F1 11 Tf', '0 -28 Td',
    ...lines.flatMap((l) => [`(${esc(l)}) Tj`, '0 -16 Td']), '0 -24 Td', '(FICTIONAL DEMO DOCUMENT - not a real plan, permit or contract.) Tj', 'ET'].join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

// ---------- the demo ----------
const daysAgo = (d: number, hour = 9) => { const t = new Date(); t.setDate(t.getDate() - d); t.setHours(hour, 15 + d % 40, 0, 0); return t; };
const isoDate = (d: Date) => d.toISOString().slice(0, 10);

const RIDGELINE_PROJECTS = [
  { name: 'Alder Street ADU', client: 'Dana Holloway', address: '1418 Alder St (fictional)', type: 'ADU', status: 'active', start: 41, phase: 'Framing',
    photos: [['Site', 'Lot cleared, layout strings up'], ['Foundation', 'Footing forms ready for inspection'], ['Foundation', 'Slab poured, curing'], ['Framing', 'East wall framed'], ['Framing', 'Ridge beam set'], ['Electrical', 'Panel location marked for electrician']] },
  { name: 'Marsh Kitchen Remodel', client: 'Priya and Tom Marsh', address: '82 Willow Ct (fictional)', type: 'Remodel', status: 'active', start: 23, phase: 'Rough-in',
    photos: [['Damage', 'Water damage found under sink, owner notified'], ['Plumbing', 'New supply lines roughed in'], ['Electrical', 'Under-cabinet lighting boxes'], ['Drywall', 'Ceiling patched']] },
  { name: 'Oakview Primary Bath', client: 'Luis Ortega', address: '305 Oakview Dr (fictional)', type: 'Remodel', status: 'active', start: 12, phase: 'Tile',
    photos: [['Plumbing', 'Shower valve set at 48 in'], ['Tile', 'Waterproofing membrane done'], ['Tile', 'Floor tile layout dry-fit']] },
  { name: 'Hillcrest Addition', client: 'Grace Whitfield', address: '9 Hillcrest Rd (fictional)', type: 'Addition', status: 'pre', start: -14, phase: 'Permits',
    photos: [['Site', 'Existing rear elevation before work']] },
  { name: 'Cedar Lane Garage Conversion', client: 'Ben Archer', address: '57 Cedar Ln (fictional)', type: 'Conversion', status: 'active', start: 120, phase: 'Complete', archive: true,
    photos: [['Finish', 'Final walkthrough'], ['Exterior', 'New window and siding patch']] },
] as const;

async function main() {
  const cfg = loadConfig();
  if (cfg.env === 'production') throw new Error('Refusing to load demo data in production.');
  await migrate(cfg.databaseAdminUrl, () => {});
  const app = await buildApp(cfg);
  const origin = { origin: cfg.publicOrigin };

  const call = async (cookie: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: object, ok = [200, 201]) => {
    const res = await app.inject({ method, url, headers: { ...H, ...origin, cookie }, payload: payload as any });
    if (!ok.includes(res.statusCode)) throw new Error(`${method} ${url} -> ${res.statusCode} ${res.body}`);
    return res.json();
  };
  const sid = (res: { headers: Record<string, unknown> }) => { const sc = res.headers['set-cookie']; return String(Array.isArray(sc) ? sc[0] : sc).split(';')[0]!; };

  async function signup(companyName: string, companyKind: string, name: string, email: string, plan = 'team') {
    const res = await app.inject({ method: 'POST', url: '/api/auth/signup', headers: { ...H, ...origin }, payload: { companyName, companyKind, name, email, password: DEMO_PASSWORD, plan } });
    if (res.statusCode === 409) { console.log(`Demo data is already loaded (${email} exists). Run "npm run db:reset" first to start over.`); await app.close(); process.exit(0); }
    if (res.statusCode !== 201) throw new Error(`signup ${res.statusCode} ${res.body}`);
    return sid(res);
  }
  async function invite(owner: string, email: string, role: string, name: string) {
    const { invite } = await call(owner, 'POST', '/api/invites', { email, role });
    const token = String(invite.link).split('#')[1];
    const res = await app.inject({ method: 'POST', url: '/api/auth/accept-invite', headers: { ...H, ...origin }, payload: { token, name, password: DEMO_PASSWORD } });
    if (res.statusCode !== 201 && res.statusCode !== 200) throw new Error(`accept ${res.statusCode} ${res.body}`);
    return sid(res);
  }
  let seed = 0;
  async function putFiles(cookie: string, url: string, meta: object, files: Record<string, Buffer>) {
    const b = '----seed' + randomBytes(8).toString('hex');
    const body = Buffer.concat([
      Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="meta"\r\n\r\n${JSON.stringify(meta)}\r\n`),
      ...Object.entries(files).flatMap(([name, buf]) => [Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${name}"; filename="${name}"\r\n\r\n`), buf, Buffer.from('\r\n')]),
      Buffer.from(`--${b}--\r\n`),
    ]);
    const res = await app.inject({ method: 'PUT', url, headers: { ...H, ...origin, cookie, 'content-type': `multipart/form-data; boundary=${b}` }, payload: body });
    if (res.statusCode !== 201 && res.statusCode !== 200) throw new Error(`PUT ${url} ${res.statusCode} ${res.body}`);
    return res.json();
  }
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  async function photo(cookie: string, projectId: string, tag: string, caption: string, takenAt: Date) {
    // Original kept as-is, plus a preview and a thumbnail, exactly like the phone sends.
    const image = scene(seed, 1600, 1200), preview = scene(seed, 1200, 900), thumb = scene(seed++, 320, 240);
    const meta = { caption, tag, takenAt: takenAt.toISOString(), sha256: sha(image), width: 1600, height: 1200 };
    await putFiles(cookie, `/api/projects/${projectId}/photos/${randomUUID()}`, meta, { image, preview, thumb });
  }
  let rseed = 0;
  async function receipt(cookie: string, meta: Record<string, unknown>) {
    const image = receiptImage(rseed), preview = receiptImage(rseed, 480, 800), thumb = receiptImage(rseed++, 120, 200);
    return (await putFiles(cookie, `/api/receipts/${randomUUID()}`, { ...meta, sha256: sha(image) }, { image, preview, thumb })).receipt;
  }
  async function doc(cookie: string, projectId: string, title: string, category: string, lines: string[]) {
    const file = pdf(title, lines);
    await putFiles(cookie, `/api/projects/${projectId}/documents/${randomUUID()}`, { title, category, fileName: `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.pdf`, sha256: sha(file) }, { file });
  }
  const ids: Record<string, string> = {};

  // Company 1: a small general contractor with all three roles.
  const jordan = await signup('Ridgeline Builders', 'general_contractor', 'Jordan Reyes', 'jordan@ridgeline.example');
  const kim = await invite(jordan, 'kim@ridgeline.example', 'office', 'Kim Tanaka');
  const mateo = await invite(jordan, 'mateo@ridgeline.example', 'field', 'Mateo Silva');
  await call(jordan, 'POST', '/api/invites', { email: 'casey@ridgeline.example', role: 'field' }); // left pending on purpose

  for (const p of RIDGELINE_PROJECTS) {
    const { project } = await call(kim, 'POST', '/api/projects', { id: randomUUID(), name: p.name, client: p.client, address: p.address, type: p.type, status: p.status, startDate: isoDate(daysAgo(p.start)) });
    await call(kim, 'PATCH', `/api/projects/${project.id}`, { phase: p.phase, version: project.version });
    let d = Math.max(p.start, 1);
    for (const [i, [tag, caption]] of p.photos.entries()) {
      d = Math.max(0, d - Math.ceil(Math.max(p.start, 1) / (p.photos.length + 1)));
      await photo(i % 2 ? kim : mateo, project.id, tag, caption, daysAgo(d, 8 + i));
    }
    ids[p.name] = project.id; // Cedar Lane is archived further down, after its receipts are in
  }

  const me = async (cookie: string) => (await call(cookie, 'GET', '/api/me')).user.id as string;
  const mateoId = await me(mateo), kimId = await me(kim);
  const alder = ids['Alder Street ADU']!, marsh = ids['Marsh Kitchen Remodel']!, oak = ids['Oakview Primary Bath']!, hill = ids['Hillcrest Addition']!, cedar = ids['Cedar Lane Garage Conversion']!;

  // Receipts: some captured in the field and waiting for review, some already reviewed by the office.
  const rc = [
    [mateo, alder, 'Valley Lumber', 1843_70, 'Materials', 3, true], [mateo, alder, 'Northside Fasteners', 212_45, 'Materials', 9, true],
    [mateo, marsh, 'Hillside Plumbing Supply', 389_12, 'Materials', 4, false], [mateo, oak, 'Tile Depot', 1260_00, 'Materials', 2, false],
    [kim, null, 'City Permit Office', 450_00, 'Permits & fees', 12, true], [mateo, alder, 'Quick Fuel', 86_30, 'Fuel', 1, false],
    [mateo, oak, 'Valley Equipment Rental', 295_00, 'Equipment rental', 6, true], [mateo, marsh, '', null, 'Materials', 0, false],
    [kim, cedar, 'County Transfer Station', 140_00, 'Disposal', 40, true],
  ] as const;
  for (const [who, pid, vendor, cents, category, ago, reviewed] of rc) {
    const r = await receipt(who, { projectId: pid, vendor, amountCents: cents, category, receiptDate: isoDate(daysAgo(ago)), paymentMethod: who === kim ? 'Company account' : 'Company card' });
    if (reviewed) await call(kim, 'PATCH', `/api/receipts/${r.id}`, { status: 'reviewed', version: r.version });
  }
  await call(jordan, 'POST', `/api/projects/${cedar}/archive`);

  // Incoming invoices from suppliers and subcontractors.
  const due = (d: number) => isoDate(daysAgo(-d));
  const inv = [
    ['Summit Drywall', 'SD-1042', alder, 6400_00, -25, -5, 'approved'], ['Valley Lumber', 'VL-88213', alder, 4212_18, -20, 10, 'received'],
    ['Hillside Plumbing Supply', 'HPS-5531', marsh, 1890_40, -12, 18, 'received'], ['Brightline Electric', 'BE-0207', marsh, 3150_00, -30, -2, 'disputed'],
    ['Tile Depot', 'TD-4410', oak, 2280_00, -40, -10, 'paid'], ['Valley Equipment Rental', 'VER-771', oak, 590_00, -8, 4, 'received'],
  ] as const;
  for (const [vendor, num, pid, cents, issued, dueIn, status] of inv) {
    const id = randomUUID();
    const { invoice } = await call(kim, 'POST', '/api/invoices', { id, vendor, invoiceNumber: num, projectId: pid, amountCents: cents, invoiceDate: isoDate(daysAgo(-issued)), dueDate: due(dueIn) });
    const file = pdf(`Invoice ${num}`, [`From: ${vendor} (fictional)`, 'To: Ridgeline Builders (fictional)', `Amount: $${(cents / 100).toFixed(2)}`]);
    await putFiles(kim, `/api/invoices/${id}/file`, { fileName: `${num}.pdf`, sha256: sha(file) }, { file });
    let v = invoice.version + 1;
    if (status === 'paid') { await call(kim, 'PATCH', `/api/invoices/${id}`, { status: 'approved', version: v++ }); }
    if (status !== 'received') await call(kim, 'PATCH', `/api/invoices/${id}`, { status, version: v, ...(status === 'disputed' ? { notes: 'Billed for 3 days, crew on site 2 days. Asked for a revised invoice.' } : {}) });
  }

  // Schedule: last week, this week and the next three, so the month view and lookahead have content.
  const sch = [
    [alder, 'Roof sheathing', -6, -4, 'Framing crew', mateoId, 'done'], [alder, 'Rough electrical', -1, 2, 'Brightline Electric', null, 'in_progress'],
    [alder, 'Rough plumbing', 1, 3, 'Hillside Plumbing', null, 'planned'],
    [alder, 'Insulation', 7, 8, 'Warmline Insulation', null, 'planned'], [alder, 'Drywall hang', 9, 13, 'Summit Drywall', null, 'planned'],
    [marsh, 'Cabinet delivery', 0, 0, 'Supplier', mateoId, 'planned'], [marsh, 'Cabinet install', 1, 4, 'Finish crew', mateoId, 'planned'],
    [marsh, 'Countertop template', 6, 6, 'Stoneworks', null, 'planned'], [marsh, 'Countertop install', 14, 14, 'Stoneworks', null, 'planned'],
    [oak, 'Tile floor', -2, 1, 'Tile crew', mateoId, 'in_progress'], [oak, 'Shower glass measure', 3, 3, 'Clearview Glass', null, 'planned'],
    [oak, 'Fixtures and trim', 8, 10, 'Hillside Plumbing', null, 'planned'], [hill, 'Permit pickup', 5, 5, '', kimId, 'planned'],
    [hill, 'Excavation', 16, 18, 'Groundworks', null, 'planned'],
  ] as const;
  for (const [pid, title, s0, s1, crew, who, status] of sch) {
    await call(kim, 'POST', '/api/schedule', { id: randomUUID(), projectId: pid, title, startDate: isoDate(daysAgo(-s0)), endDate: isoDate(daysAgo(-s1)), crew, assigneeId: who, status });
  }

  // Project documents.
  await doc(kim, alder, 'Permit set rev B', 'Permits', ['Building permit BP-0000 (fictional)', 'Detached ADU, 600 sq ft']);
  await doc(kim, alder, 'Floor plan A1', 'Plans', ['Sheet A1 - floor plan', 'Scale 1/4" = 1\'-0"']);
  await doc(kim, alder, 'Owner agreement', 'Contracts', ['Agreement between Dana Holloway and Ridgeline Builders (both fictional)']);
  await doc(kim, marsh, 'Cabinet selections', 'Specs & selections', ['Shaker, painted white', 'Hardware: brushed brass']);
  await doc(kim, oak, 'Tile layout', 'Plans', ['Floor: 12x24 porcelain, 1/3 offset', 'Shower: 3x12 vertical stack']);

  // Inspections: start from the free templates, then record what happened, like a real job.
  const templates = (await call(kim, 'GET', '/api/inspection-templates')).starter as { id: string; items: unknown[] }[];
  async function applyTemplate(cookie: string, projectId: string, templateId: string) {
    const t = templates.find((x) => x.id === templateId)!;
    return (await call(cookie, 'POST', `/api/projects/${projectId}/inspections/apply-template`, { templateId, ids: t.items.map(() => randomUUID()) })).inspections as { id: string; name: string; version: number }[];
  }
  const city = { inspectorOrg: 'City Building Dept. (fictional)', inspectorContact: 'Inspection line 555-0100' };
  const find = (list: { id: string; name: string; version: number }[], name: string) => list.find((x) => x.name.startsWith(name))!;
  const setI = async (cookie: string, i: { id: string; version: number }, body: object) => (await call(cookie, 'PATCH', `/api/inspections/${i.id}`, { ...body, version: i.version })).inspection;
  const result = async (cookie: string, id: string, ago: number, res: string, inspectorName: string, notes = '', corrections: string[] = []) =>
    (await call(cookie, 'POST', `/api/inspections/${id}/results`, { id: randomUUID(), inspectedOn: isoDate(daysAgo(ago)), result: res, inspectorName, notes, corrections: corrections.map((text, n) => ({ id: `c${n + 1}`, text, done: false })) })).inspection;

  let adu = await applyTemplate(kim, alder, 'starter-adu');
  for (const [name, ago, who] of [['Pre-construction', 40, 'Kim Tanaka'], ['Setbacks', 34, 'R. Alvarez'], ['Footing', 28, 'R. Alvarez'], ['Under-slab', 24, 'R. Alvarez']] as const) {
    const i = find(adu, name);
    await setI(kim, i, { ...(name === 'Pre-construction' ? {} : city), responsibleId: kimId });
    await result(kim, i.id, ago, 'pass', who, name === 'Footing' ? 'Rebar spacing OK. Hold-downs placed per plan.' : '');
  }
  // Framing: scheduled in four days, Kim responsible, Mateo meets the inspector.
  await setI(kim, find(adu, 'Framing'), { ...city, scheduledDate: isoDate(daysAgo(-4)), scheduledWindow: 'AM', responsibleId: mateoId, reference: 'Request #48213 (fictional)' });
  // Rough electrical failed with corrections; the reinspection is booked.
  let re = find(adu, 'Rough electrical');
  re = await setI(kim, re, { ...city, responsibleId: kimId });
  const failed = await result(mateo, re.id, 2, 'fail', 'R. Alvarez', 'Two items to fix before cover.', ['Add nail plates where cable is within 1-1/4" of stud face (kitchen wall)', 'Label sub-panel circuits']);
  await call(mateo, 'PATCH', `/api/inspection-results/${failed.results[0].id}`, { corrections: [{ id: 'c1', text: failed.results[0].corrections[0].text, done: true }, { id: 'c2', text: failed.results[0].corrections[1].text, done: false }], version: failed.results[0].version });
  await setI(kim, { id: re.id, version: (await call(kim, 'GET', `/api/projects/${alder}/inspections`)).inspections.find((x: any) => x.id === re.id).version }, { scheduledDate: isoDate(daysAgo(-1)), scheduledWindow: '8-10 am' });
  // A special inspection and an internal QC walk the company added itself.
  await call(kim, 'POST', `/api/projects/${alder}/inspections`, { id: randomUUID(), name: 'Structural steel beam connection', kind: 'special', inspectorOrg: 'Coastline Testing Lab (fictional)', scheduledDate: isoDate(daysAgo(-6)), responsibleId: kimId });
  // Attach the footing inspection card (PDF) and a photo to their inspections.
  const footing = find(adu, 'Footing');
  const card = pdf('Inspection record - footing', ['Result: APPROVED', 'Inspector: R. Alvarez (fictional)', 'FICTIONAL DEMO DOCUMENT']);
  await putFiles(kim, `/api/inspections/${footing.id}/files/${randomUUID()}`, { kind: 'report', fileName: 'footing-inspection-card.pdf', sha256: sha(card) }, { file: card });
  const nailPhoto = scene(seed++, 1200, 900);
  await putFiles(mateo, `/api/inspections/${re.id}/files/${randomUUID()}`, { kind: 'photo', fileName: 'nail-plates-installed.png', sha256: sha(nailPhoto) }, { file: nailPhoto, preview: scene(seed - 1, 800, 600) });
  // Save the ADU list as the company's own template.
  await call(kim, 'POST', `/api/projects/${alder}/inspections/save-template`, { id: randomUUID(), name: 'Ridgeline ADU standard', description: 'Our usual ADU sequence, with the steel beam special inspection.' });

  const rem = await applyTemplate(kim, marsh, 'starter-remodel');
  await result(kim, find(rem, 'Demolition').id, 18, 'pass', 'Kim Tanaka');
  await result(kim, find(rem, 'Rough plumbing').id, 9, 'pass', 'D. Chen');
  await result(kim, find(rem, 'Rough electrical').id, 9, 'partial', 'D. Chen', 'Kitchen approved; laundry circuit to be re-inspected.', ['Laundry circuit: GFCI protection']);
  await setI(kim, find(rem, 'Insulation'), { ...city, scheduledDate: isoDate(daysAgo(-2)), responsibleId: mateoId });
  adu = [];

  // One person's permissions adjusted: Mateo is a lead carpenter and may change the schedule.
  await call(jordan, 'PUT', `/api/members/${mateoId}/permissions`, { grant: ['schedule.manage'] });

  // Company 2: a subcontractor, to show that companies never see each other's data.
  const sam = await signup('Brightline Electric', 'subcontractor', 'Sam Okafor', 'sam@brightline.example', 'solo');
  const { project: bp } = await call(sam, 'POST', '/api/projects', { id: randomUUID(), name: 'Pine Ridge Panel Upgrade', client: 'Morgan Lee', address: '12 Pine Ridge Way (fictional)', type: 'Repair / service', status: 'active', startDate: isoDate(daysAgo(5)) });
  await photo(sam, bp.id, 'Electrical', 'Old 100 A panel before swap', daysAgo(4));
  // A specialty subcontractor runs its own company: its own jobs, schedule, receipts and bills.
  await call(sam, 'POST', '/api/schedule', { id: randomUUID(), projectId: bp.id, title: 'Utility disconnect and panel swap', startDate: isoDate(daysAgo(-2)), endDate: isoDate(daysAgo(-2)), crew: 'Sam + apprentice' });
  await receipt(sam, { projectId: bp.id, vendor: 'Pacific Electric Supply', amountCents: 1124_60, category: 'Materials', receiptDate: isoDate(daysAgo(3)) });
  const el = (await call(sam, 'POST', `/api/projects/${bp.id}/inspections/apply-template`, { templateId: 'starter-electrical', ids: templates.find((t) => t.id === 'starter-electrical')!.items.map(() => randomUUID()) })).inspections;
  await call(sam, 'PATCH', `/api/inspections/${el.find((x: any) => x.name.startsWith('Service')).id}`, { scheduledDate: isoDate(daysAgo(-3)), inspectorOrg: 'County Electrical (fictional)', version: 1 });
  await call(sam, 'POST', '/api/invoices', { id: randomUUID(), vendor: 'Pacific Electric Supply', invoiceNumber: 'PES-30092', projectId: bp.id, amountCents: 2240_00, dueDate: isoDate(daysAgo(-20)) });

  await app.close();
  console.log(`
Demo data loaded. All of it is fictional.
  Password for every demo account: ${DEMO_PASSWORD}
  Ridgeline Builders  owner  jordan@ridgeline.example
                      office kim@ridgeline.example
                      field  mateo@ridgeline.example
  Brightline Electric owner  sam@brightline.example   (separate company, Solo plan)
`);
}

main().catch((e) => { console.error(e); process.exit(1); });
