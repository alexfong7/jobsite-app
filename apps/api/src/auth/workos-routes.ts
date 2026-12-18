import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { emailAllowed, type Config } from '../config.js';
import type { Db, Tx } from '../db/pool.js';
import { withTx } from '../db/pool.js';
import { conflict, HttpError, parse } from '../lib/http.js';
import { assertSeatAvailable } from '../lib/plan.js';
import { createSession, sha256 } from './session.js';
import { openCookie, pkce, safeEqual, sealCookie, Workos, type WorkosAuth } from './workos.js';

const SIGNIN_COOKIE = 'bt_signin';
const ONBOARD_COOKIE = 'bt_onboard';
const SIGNIN_PATH = '/api/auth/workos';
const ONBOARD_PATH = '/api/auth';

interface SigninState { state: string; verifier: string; inviteHash?: string }
interface Onboarding { subject: string; email: string; name: string; sid: string | null }

const startSchema = z.object({
  intent: z.enum(['sign-in', 'sign-up']).optional(),
  invite: z.string().min(20).max(200).optional(),
});
const companySchema = z.object({
  name: z.string().trim().min(1).max(120),
  companyName: z.string().trim().min(2).max(120),
  companyKind: z.enum(['general_contractor', 'builder', 'subcontractor']),
  plan: z.string().max(40).optional(),
});

const findInvite = (db: Db, hash: string) => withTx(db, { userId: null, companyId: null, inviteTokenHash: hash }, async (tx) =>
  (await tx.query<{ id: string; company_id: string; email: string; role: string }>(
    `SELECT id, company_id, email, role FROM invites WHERE token_hash = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()`,
    [hash])).rows[0]);

/**
 * Hosted sign-in through WorkOS AuthKit. WorkOS proves who someone is (email verified, password or
 * passkey, MFA if they turn it on); our database decides which company they may see.
 */
export function workosRoutes(app: FastifyInstance, db: Db, cfg: Config & { auth: { mode: 'workos' } }, authPerMinute: number) {
  const secure = cfg.publicOrigin.startsWith('https://');
  const workos = new Workos({ ...cfg.auth, redirectUri: `${cfg.publicOrigin}${SIGNIN_PATH}/callback` });
  const strict = { config: { rateLimit: { max: authPerMinute, timeWindow: '1 minute' } } };
  const fail = (reply: FastifyReply, code: string) => reply.redirect(`/login?error=${code}`, 303);

  // Step 1 (from our page, via fetch so nothing secret sits in a URL): remember state + PKCE, return the WorkOS link.
  app.post(`${SIGNIN_PATH}/start`, strict, async (req, reply) => {
    const b = parse(startSchema, req.body ?? {});
    const { verifier, challenge } = pkce();
    const state = randomBytes(24).toString('base64url');
    let loginHint: string | undefined;
    let screenHint = b.intent;
    let inviteHash: string | undefined;
    if (b.invite) {
      inviteHash = sha256(b.invite);
      const inv = await findInvite(db, inviteHash);
      if (!inv) throw new HttpError(404, 'This invite link is invalid or has expired. Ask for a new one.', 'invite_invalid');
      loginHint = inv.email;
      const known = (await db.query('SELECT 1 FROM users WHERE email = $1', [inv.email])).rowCount;
      screenHint = known ? 'sign-in' : 'sign-up';
    }
    reply.setCookie(SIGNIN_COOKIE, sealCookie(cfg.sessionSecret, 'signin', { state, verifier, inviteHash } satisfies SigninState, 600), {
      httpOnly: true, secure, sameSite: 'lax', path: SIGNIN_PATH, maxAge: 600,
    });
    return { url: workos.authorizeUrl({ state, codeChallenge: challenge, screenHint, loginHint }) };
  });

  // Step 2: WorkOS sends the browser back here with a one-time code.
  app.get(`${SIGNIN_PATH}/callback`, strict, async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const st = openCookie<SigninState>(cfg.sessionSecret, 'signin', req.cookies[SIGNIN_COOKIE]);
    reply.clearCookie(SIGNIN_COOKIE, { path: SIGNIN_PATH });
    if (q.error) return fail(reply, 'cancelled');
    // A missing cookie usually means the sign-in finished in a different browser than it started in.
    if (!st) return fail(reply, 'expired');
    if (!q.state || !q.code || q.code.length > 500 || !safeEqual(q.state, st.state)) return fail(reply, 'signin_failed');

    let auth: WorkosAuth;
    try {
      auth = await workos.authenticate(q.code, st.verifier, { ip: req.ip, userAgent: String(req.headers['user-agent'] || '') });
    } catch (e) {
      req.log.warn({ err: (e as Error).message }, 'workos authenticate failed');
      return fail(reply, 'signin_failed');
    }
    if (!auth.user.email_verified) return fail(reply, 'unverified');
    const email = auth.user.email.toLowerCase();
    const name = [auth.user.first_name, auth.user.last_name].filter(Boolean).join(' ').trim();

    const user = await linkIdentity(db, auth.user.id, email);
    if (user?.disabled) return fail(reply, 'disabled');

    if (st.inviteHash) {
      const inv = await findInvite(db, st.inviteHash);
      if (!inv) return fail(reply, 'invite_invalid');
      // The invite was sent to one address; only that verified address can use it.
      if (inv.email.toLowerCase() !== email) return fail(reply, 'invite_mismatch');
      const userId = user?.id ?? randomUUID();
      try {
        await withTx(db, { userId, companyId: inv.company_id, inviteTokenHash: st.inviteHash }, async (tx) => {
          await assertSeatAvailable(tx, false);
          if (!user) await createUser(tx, userId, email, name || email.split('@')[0]!, auth.user.id);
          await tx.query(`INSERT INTO memberships(company_id, user_id, role) VALUES ($1,$2,$3)
            ON CONFLICT (company_id, user_id) DO UPDATE SET role = EXCLUDED.role, removed_at = NULL`, [inv.company_id, userId, inv.role]);
          const r = await tx.query('UPDATE invites SET accepted_at = now() WHERE id = $1 AND accepted_at IS NULL', [inv.id]);
          if (r.rowCount !== 1) throw conflict('This invite was already used');
        });
      } catch (e) {
        if (e instanceof HttpError && e.code === 'user_limit') return fail(reply, 'user_limit');
        throw e;
      }
      await createSession(db, userId, inv.company_id, req, reply, secure, auth.sessionId);
      return reply.redirect('/', 303);
    }

    const companyId = user ? await firstCompany(db, user.id) : null;
    if (user && companyId) {
      await createSession(db, user.id, companyId, req, reply, secure, auth.sessionId);
      return reply.redirect('/', 303);
    }
    // Signed in, but not part of a company yet: create one (if allowed) or ask for an invite.
    reply.setCookie(ONBOARD_COOKIE, sealCookie(cfg.sessionSecret, 'onboard', { subject: auth.user.id, email, name, sid: auth.sessionId } satisfies Onboarding, 1800), {
      httpOnly: true, secure, sameSite: 'lax', path: ONBOARD_PATH, maxAge: 1800,
    });
    return reply.redirect('/welcome', 303);
  });

  const onboarding = (req: FastifyRequest) => {
    const o = openCookie<Onboarding>(cfg.sessionSecret, 'onboard', req.cookies[ONBOARD_COOKIE]);
    if (!o) throw new HttpError(401, 'Your sign-in has expired. Please sign in again.', 'expired');
    return o;
  };

  app.get('/api/auth/onboarding', async (req) => {
    const o = onboarding(req);
    return { email: o.email, name: o.name, canCreateCompany: emailAllowed(cfg.allowedEmails, o.email) };
  });

  app.post('/api/auth/onboarding/company', strict, async (req, reply) => {
    const o = onboarding(req);
    const b = parse(companySchema, req.body);
    if (!emailAllowed(cfg.allowedEmails, o.email)) throw new HttpError(403, 'This test version is open to invited companies only. Ask your company owner for an invite link.', 'not_allowed');
    const existing = await linkIdentity(db, o.subject, o.email);
    if (existing?.disabled) throw new HttpError(403, 'This account is disabled', 'disabled');
    const userId = existing?.id ?? randomUUID();
    const companyId = randomUUID();
    await withTx(db, { userId, companyId }, async (tx) => {
      if (!existing) await createUser(tx, userId, o.email, b.name, o.subject);
      const plan = b.plan ?? 'team';
      if (!(await tx.query('SELECT 1 FROM plans WHERE id = $1 AND active', [plan])).rowCount) throw new HttpError(400, 'Choose one of the listed plans', 'invalid');
      await tx.query('INSERT INTO companies(id, name, kind, plan_id) VALUES ($1,$2,$3,$4)', [companyId, b.companyName, b.companyKind, plan]);
      await tx.query(`INSERT INTO memberships(company_id, user_id, role) VALUES ($1,$2,'owner')`, [companyId, userId]);
    });
    reply.clearCookie(ONBOARD_COOKIE, { path: ONBOARD_PATH });
    await createSession(db, userId, companyId, req, reply, secure, o.sid);
    return reply.status(201).send({ ok: true });
  });

  /** Leaving onboarding without a company: end the WorkOS session too. */
  app.post('/api/auth/onboarding/cancel', async (req, reply) => {
    const o = openCookie<Onboarding>(cfg.sessionSecret, 'onboard', req.cookies[ONBOARD_COOKIE]);
    reply.clearCookie(ONBOARD_COOKIE, { path: ONBOARD_PATH });
    return { ok: true, redirect: o?.sid ? workos.logoutUrl(o.sid, `${cfg.publicOrigin}/login`) : null };
  });

  return { logoutUrl: (sid: string) => workos.logoutUrl(sid, `${cfg.publicOrigin}/login`) };
}

/**
 * Find our user for a WorkOS account: by the linked identity, else by the same verified email
 * (then link it). Returns null for someone we have never seen.
 */
async function linkIdentity(db: Db, subject: string, email: string) {
  return withTx(db, { userId: null, companyId: null }, async (tx) => {
    let u = (await tx.query<{ id: string; disabled_at: Date | null }>(
      `SELECT u.id, u.disabled_at FROM user_identities i JOIN users u ON u.id = i.user_id WHERE i.provider = 'workos' AND i.subject = $1`, [subject])).rows[0];
    if (u) {
      await tx.query(`UPDATE user_identities SET email = $2, last_sign_in_at = now() WHERE provider = 'workos' AND subject = $1`, [subject, email]);
    } else {
      u = (await tx.query<{ id: string; disabled_at: Date | null }>('SELECT id, disabled_at FROM users WHERE email = $1', [email])).rows[0];
      if (u) await tx.query(`INSERT INTO user_identities(provider, subject, user_id, email) VALUES ('workos', $1, $2, $3) ON CONFLICT DO NOTHING`, [subject, u.id, email]);
    }
    return u ? { id: u.id, disabled: Boolean(u.disabled_at) } : null;
  });
}

async function createUser(tx: Tx, id: string, email: string, name: string, subject: string) {
  try {
    await tx.query('INSERT INTO users(id, email, name, password_hash) VALUES ($1,$2,$3,NULL)', [id, email, name.slice(0, 120)]);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw conflict('An account with that email already exists. Sign in again.', 'email_taken');
    throw e;
  }
  await tx.query(`INSERT INTO user_identities(provider, subject, user_id, email) VALUES ('workos', $1, $2, $3)`, [subject, id, email]);
}

async function firstCompany(db: Db, userId: string) {
  return withTx(db, { userId, companyId: null }, async (tx) =>
    (await tx.query<{ company_id: string }>(
      `SELECT company_id FROM memberships WHERE user_id = $1 AND removed_at IS NULL ORDER BY created_at LIMIT 1`, [userId])).rows[0]?.company_id ?? null);
}
