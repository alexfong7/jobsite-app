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

  const call = async (cookie: string, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object, ok = [200, 201]) => {
    const res = await app.inject({ method, url, headers: { ...H, ...origin, cookie }, payload: payload as any });
    if (!ok.includes(res.statusCode)) throw new Error(`${method} ${url} -> ${res.statusCode} ${res.body}`);
    return res.json();
  };
  const sid = (res: { headers: Record<string, unknown> }) => { const sc = res.headers['set-cookie']; return String(Array.isArray(sc) ? sc[0] : sc).split(';')[0]!; };

  async function signup(companyName: string, companyKind: string, name: string, email: string) {
    const res = await app.inject({ method: 'POST', url: '/api/auth/signup', headers: { ...H, ...origin }, payload: { companyName, companyKind, name, email, password: DEMO_PASSWORD } });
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
  async function photo(cookie: string, projectId: string, tag: string, caption: string, takenAt: Date) {
    const image = scene(seed, 1200, 900), thumb = scene(seed++, 320, 240);
    const meta = { caption, tag, takenAt: takenAt.toISOString(), sha256: createHash('sha256').update(image).digest('hex'), width: 1200, height: 900 };
    const b = '----seed' + randomBytes(8).toString('hex');
    const body = Buffer.concat([
      Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="meta"\r\n\r\n${JSON.stringify(meta)}\r\n`),
      Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="image"; filename="image.png"\r\nContent-Type: image/png\r\n\r\n`), image, Buffer.from('\r\n'),
      Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="thumb"; filename="thumb.png"\r\nContent-Type: image/png\r\n\r\n`), thumb, Buffer.from('\r\n'),
      Buffer.from(`--${b}--\r\n`),
    ]);
    const res = await app.inject({ method: 'PUT', url: `/api/projects/${projectId}/photos/${randomUUID()}`, headers: { ...H, ...origin, cookie, 'content-type': `multipart/form-data; boundary=${b}` }, payload: body });
    if (res.statusCode !== 201) throw new Error(`photo ${res.statusCode} ${res.body}`);
  }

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
    if ('archive' in p && p.archive) await call(jordan, 'POST', `/api/projects/${project.id}/archive`);
  }

  // Company 2: a subcontractor, to show that companies never see each other's data.
  const sam = await signup('Brightline Electric', 'subcontractor', 'Sam Okafor', 'sam@brightline.example');
  const { project: bp } = await call(sam, 'POST', '/api/projects', { id: randomUUID(), name: 'Pine Ridge Panel Upgrade', client: 'Morgan Lee', address: '12 Pine Ridge Way (fictional)', type: 'Repair / service', status: 'active', startDate: isoDate(daysAgo(5)) });
  await photo(sam, bp.id, 'Electrical', 'Old 100 A panel before swap', daysAgo(4));

  await app.close();
  console.log(`
Demo data loaded. All of it is fictional.
  Password for every demo account: ${DEMO_PASSWORD}
  Ridgeline Builders  owner  jordan@ridgeline.example
                      office kim@ridgeline.example
                      field  mateo@ridgeline.example
  Brightline Electric owner  sam@brightline.example   (separate company)
`);
}

main().catch((e) => { console.error(e); process.exit(1); });
