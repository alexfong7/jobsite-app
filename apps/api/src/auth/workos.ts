import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/*
 * WorkOS AuthKit over plain HTTPS (hosted sign-in pages, OAuth 2.0 authorization code + PKCE).
 * No SDK: three endpoints, easy to swap for another OpenID-style provider later.
 * apiBase is configurable so tests and the local rehearsal can use a stand-in server.
 */

export interface WorkosUser {
  id: string; email: string; email_verified: boolean;
  first_name?: string | null; last_name?: string | null;
}
export interface WorkosAuth { user: WorkosUser; sessionId: string | null; organizationId: string | null }

export class Workos {
  constructor(private o: { clientId: string; apiKey: string; apiBase: string; redirectUri: string }) {}

  authorizeUrl(p: { state: string; codeChallenge: string; screenHint?: 'sign-in' | 'sign-up'; loginHint?: string }) {
    const u = new URL('/user_management/authorize', this.o.apiBase);
    u.searchParams.set('client_id', this.o.clientId);
    u.searchParams.set('redirect_uri', this.o.redirectUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('provider', 'authkit');
    u.searchParams.set('state', p.state);
    u.searchParams.set('code_challenge', p.codeChallenge);
    u.searchParams.set('code_challenge_method', 'S256');
    if (p.screenHint) u.searchParams.set('screen_hint', p.screenHint);
    if (p.loginHint) u.searchParams.set('login_hint', p.loginHint);
    return u.toString();
  }

  /** Exchange the one-time code for the signed-in user. Server to server, authenticated with the API key. */
  async authenticate(code: string, codeVerifier: string, meta: { ip: string; userAgent: string }): Promise<WorkosAuth> {
    const r = await fetch(new URL('/user_management/authenticate', this.o.apiBase), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.o.apiKey}` },
      body: JSON.stringify({
        grant_type: 'authorization_code', client_id: this.o.clientId, client_secret: this.o.apiKey,
        code, code_verifier: codeVerifier, ip_address: meta.ip, user_agent: meta.userAgent.slice(0, 300),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`WorkOS authenticate failed (${r.status})`);
    const b = await r.json() as { user?: WorkosUser; access_token?: string; organization_id?: string | null };
    if (!b.user?.id || !b.user.email) throw new Error('WorkOS returned no user');
    return { user: b.user, sessionId: sessionIdFrom(b.access_token), organizationId: b.organization_id ?? null };
  }

  logoutUrl(sessionId: string, returnTo: string) {
    const u = new URL('/user_management/sessions/logout', this.o.apiBase);
    u.searchParams.set('session_id', sessionId);
    u.searchParams.set('return_to', returnTo);
    return u.toString();
  }
}

/**
 * The provider session id is the `sid` claim of the access token. The token came straight from
 * WorkOS over TLS in answer to our authenticated request, so reading the claim needs no signature check;
 * it is only used to end that session at sign-out, never to grant access.
 */
export function sessionIdFrom(accessToken: string | undefined) {
  try {
    const payload = JSON.parse(Buffer.from(accessToken!.split('.')[1]!, 'base64url').toString('utf8')) as { sid?: unknown };
    return typeof payload.sid === 'string' && payload.sid.length <= 200 ? payload.sid : null;
  } catch { return null; }
}

export const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

/** Small tamper-proof, expiring cookie values (sign-in state, onboarding). HMAC-SHA256 with SESSION_SECRET. */
export function sealCookie(secret: string, purpose: string, data: object, ttlSeconds: number) {
  const body = Buffer.from(JSON.stringify({ ...data, p: purpose, exp: Math.floor(Date.now() / 1000) + ttlSeconds })).toString('base64url');
  const mac = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${mac}`;
}

export function openCookie<T>(secret: string, purpose: string, value: string | undefined): T | null {
  if (!value || value.length > 4000) return null;
  const [body, mac] = value.split('.');
  if (!body || !mac) return null;
  const want = createHmac('sha256', secret).update(body).digest();
  const got = Buffer.from(mac, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const d = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { p?: string; exp?: number };
    if (d.p !== purpose || !d.exp || d.exp < Date.now() / 1000) return null;
    return d as T;
  } catch { return null; }
}

export const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a); const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
