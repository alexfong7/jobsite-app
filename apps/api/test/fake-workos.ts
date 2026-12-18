/**
 * SIMULATED WorkOS for tests and the local staging rehearsal. It implements the three AuthKit
 * endpoints the app uses, and enforces what the real service does: client id, API key, PKCE,
 * redirect URI and single-use codes. Its sign-in "page" is a plain form, not WorkOS's.
 *
 * Run standalone: npx tsx apps/api/test/fake-workos.ts  (FAKE_WORKOS_PORT, default 8790)
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';

export const FAKE_CLIENT_ID = 'client_fake_rehearsal';
export const FAKE_API_KEY = 'sk_test_fake_rehearsal_key_000000000000';

interface Pending { email: string; first: string; last: string; verified: boolean; challenge: string; redirectUri: string; used: boolean }

export interface FakeWorkos {
  url: string;
  close(): Promise<void>;
  logouts: string[];
  /** Simulates a person finishing the hosted sign-in page. Returns where WorkOS would send the browser. */
  approve(authorizeUrl: string, who: { email: string; first?: string; last?: string; verified?: boolean }): Promise<string>;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const subjectFor = (email: string) => `user_${createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0, 24)}`;
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

async function body(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export async function startFakeWorkos(port = 0, opts: { clientId?: string; apiKey?: string } = {}): Promise<FakeWorkos> {
  const clientId = opts.clientId ?? FAKE_CLIENT_ID;
  const apiKey = opts.apiKey ?? FAKE_API_KEY;
  const codes = new Map<string, Pending>();
  const logouts: string[] = [];

  const issue = (q: URLSearchParams, who: { email: string; first?: string; last?: string; verified?: boolean }) => {
    if (q.get('client_id') !== clientId) throw new Error('unknown client_id');
    if (q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge')) throw new Error('PKCE required');
    const code = randomBytes(16).toString('hex');
    codes.set(code, {
      email: who.email.toLowerCase(), first: who.first ?? '', last: who.last ?? '', verified: who.verified ?? true,
      challenge: q.get('code_challenge')!, redirectUri: q.get('redirect_uri')!, used: false,
    });
    const back = new URL(q.get('redirect_uri')!);
    back.searchParams.set('code', code);
    back.searchParams.set('state', q.get('state') ?? '');
    return back.toString();
  };

  const server: Server = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    try {
      if (req.method === 'GET' && u.pathname === '/user_management/authorize') {
        const hint = u.searchParams.get('login_hint') ?? '';
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Simulated sign-in</title>
<body style="font-family:system-ui;max-width:420px;margin:40px auto;padding:0 16px">
<p style="background:#fff3cd;padding:8px;border-radius:6px"><b>SIMULATED sign-in service</b> for testing. On staging this is the real WorkOS page.</p>
<h1>Sign in (${esc(u.searchParams.get('screen_hint') ?? 'sign-in')})</h1>
<form method="post" action="/fake/approve?${esc(u.searchParams.toString())}">
<label>Email <input name="email" type="email" required value="${esc(hint)}"></label><br><br>
<label>First name <input name="first" value="Test"></label><br><br>
<label>Last name <input name="last" value="Person"></label><br><br>
<label><input type="checkbox" name="verified" checked> Email verified</label><br><br>
<button>Continue</button></form>`);
        return;
      }
      if (req.method === 'POST' && u.pathname === '/fake/approve') {
        const f = new URLSearchParams(await body(req));
        const to = issue(u.searchParams, { email: f.get('email') ?? '', first: f.get('first') ?? '', last: f.get('last') ?? '', verified: f.get('verified') === 'on' });
        res.writeHead(303, { location: to }); res.end();
        return;
      }
      if (req.method === 'POST' && u.pathname === '/user_management/authenticate') {
        const b = JSON.parse(await body(req)) as Record<string, string>;
        const p = codes.get(b.code ?? '');
        const deny = (why: string) => { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'invalid_grant', error_description: why })); };
        if (req.headers.authorization !== `Bearer ${apiKey}` || b.client_secret !== apiKey) return deny('bad API key');
        if (b.client_id !== clientId) return deny('bad client');
        if (b.grant_type !== 'authorization_code') return deny('bad grant');
        if (!p || p.used) return deny('code invalid or already used');
        p.used = true;
        if (createHash('sha256').update(b.code_verifier ?? '').digest('base64url') !== p.challenge) return deny('PKCE verifier mismatch');
        const sid = `session_${randomBytes(8).toString('hex')}`;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          user: { object: 'user', id: subjectFor(p.email), email: p.email, email_verified: p.verified, first_name: p.first || null, last_name: p.last || null },
          organization_id: null,
          access_token: `${b64({ alg: 'none' })}.${b64({ sid, sub: subjectFor(p.email) })}.x`,
          refresh_token: randomBytes(8).toString('hex'),
          authentication_method: 'Password',
        }));
        return;
      }
      if (req.method === 'GET' && u.pathname === '/user_management/sessions/logout') {
        logouts.push(u.searchParams.get('session_id') ?? '');
        res.writeHead(302, { location: u.searchParams.get('return_to') ?? '/' }); res.end();
        return;
      }
      res.writeHead(404); res.end('not found');
    } catch (e) {
      res.writeHead(400, { 'content-type': 'text/plain' }); res.end((e as Error).message);
    }
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  const addr = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${addr.port}`,
    logouts,
    close: () => new Promise((r) => server.close(() => r())),
    approve: async (authorizeUrl, who) => issue(new URL(authorizeUrl).searchParams, who),
  };
}

if (/fake-workos\.[tj]s$/.test(process.argv[1] ?? '')) {
  const f = await startFakeWorkos(Number(process.env.FAKE_WORKOS_PORT || 8790));
  console.log(`SIMULATED WorkOS listening on ${f.url} (client id ${FAKE_CLIENT_ID})`);
}
