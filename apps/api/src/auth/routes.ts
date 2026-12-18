import { assertSeatAvailable } from '../lib/plan.js';
import { createHmac, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { acceptInviteSchema, loginSchema, signupSchema } from '@jobsite/shared';
import { z } from 'zod';
import { emailAllowed, type Config } from '../config.js';
import type { Db } from '../db/pool.js';
import { withTx } from '../db/pool.js';
import { conflict, HttpError, parse, requireAuth } from '../lib/http.js';
import { burnPasswordCheck, createSession, destroySession, hashPassword, sha256, verifyPassword } from './session.js';
import { workosRoutes } from './workos-routes.js';

/**
 * Key that locks a person's captures while they wait on a device. Derived, not stored, so the
 * same person gets the same key back on any sign-in and can unlock what they left waiting.
 */
export const deviceKeyFor = (secret: string, userId: string, companyId: string) =>
  createHmac('sha256', secret).update(`outbox:v1:${userId}:${companyId}`).digest('base64url');

export interface DeviceKeys { id: string; secret: string; previous: { id: string; secret: string }[] }

export function authRoutes(app: FastifyInstance, db: Db, cfg: Config, authPerMinute = 10, keys: DeviceKeys = { id: 'k1', secret: '', previous: [] }) {
  const secureCookies = cfg.publicOrigin.startsWith('https://');
  // Tight per-IP limit on sign-in endpoints to slow password guessing.
  const strict = { config: { rateLimit: { max: authPerMinute, timeWindow: '1 minute' } } };
  const managed = cfg.auth.mode === 'workos' ? workosRoutes(app, db, cfg as Config & { auth: { mode: 'workos' } }, authPerMinute) : null;
  // With managed sign-in, passwords are never accepted here.
  const passwordsOnly = async () => { if (managed) throw new HttpError(404, 'Sign in with the button on the sign-in page', 'password_signin_disabled'); };

  /** What the sign-in pages should offer. Public. */
  app.get('/api/auth/config', async () => ({
    mode: cfg.auth.mode, deployEnv: cfg.deployEnv, openSignup: cfg.allowedEmails === null,
  }));

  app.post('/api/auth/signup', { ...strict, preHandler: passwordsOnly }, async (req, reply) => {
    const b = parse(signupSchema, req.body);
    if (!emailAllowed(cfg.allowedEmails, b.email)) throw new HttpError(403, 'This test version is open to invited companies only.', 'not_allowed');
    const userId = randomUUID(), companyId = randomUUID();
    const pw = await hashPassword(b.password);
    try {
      await withTx(db, { userId, companyId }, async (tx) => {
        await tx.query('INSERT INTO users(id, email, name, password_hash) VALUES ($1,$2,$3,$4)', [userId, b.email, b.name, pw]);
        const plan = b.plan ?? 'team';
        if (!(await tx.query('SELECT 1 FROM plans WHERE id = $1 AND active', [plan])).rowCount) throw new HttpError(400, 'Choose one of the listed plans', 'invalid');
        await tx.query('INSERT INTO companies(id, name, kind, plan_id) VALUES ($1,$2,$3,$4)', [companyId, b.companyName, b.companyKind, plan]);
        await tx.query(`INSERT INTO memberships(company_id, user_id, role) VALUES ($1,$2,'owner')`, [companyId, userId]);
      });
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw conflict('An account with that email already exists. Try signing in.', 'email_taken');
      throw e;
    }
    await createSession(db, userId, companyId, req, reply, secureCookies);
    return reply.status(201).send({ ok: true });
  });

  app.post('/api/auth/login', { ...strict, preHandler: passwordsOnly }, async (req, reply) => {
    const b = parse(loginSchema, req.body);
    const bad = () => new HttpError(401, 'Email or password is incorrect', 'bad_credentials');
    const u = (await db.query<{ id: string; password_hash: string | null; disabled_at: Date | null }>(
      'SELECT id, password_hash, disabled_at FROM users WHERE email = $1', [b.email])).rows[0];
    if (!u) { await burnPasswordCheck(b.password); throw bad(); }
    if (!(await verifyPassword(u.password_hash, b.password)) || u.disabled_at) throw bad();
    const m = await withTx(db, { userId: u.id, companyId: null }, async (tx) =>
      (await tx.query<{ company_id: string }>(
        `SELECT company_id FROM memberships WHERE user_id = $1 AND removed_at IS NULL ORDER BY created_at LIMIT 1`, [u.id])).rows[0]);
    if (!m) throw new HttpError(403, 'This account is not part of any company', 'no_company');
    await createSession(db, u.id, m.company_id, req, reply, secureCookies);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const providerSession = await destroySession(db, req, reply);
    // Also end the WorkOS session, so the next person on a shared phone has to sign in themselves.
    return { ok: true, redirect: managed && providerSession ? managed.logoutUrl(providerSession) : null };
  });

  app.get('/api/me', async (req) => {
    const a = requireAuth(req);
    return withTx(db, a, async (tx) => {
      const r = (await tx.query(
        `SELECT u.id, u.name, u.email, c.id AS cid, c.name AS cname, c.kind FROM users u, companies c WHERE u.id = $1 AND c.id = $2`,
        [a.userId, a.companyId])).rows[0];
      return {
        user: { id: r.id, name: r.name, email: r.email }, company: { id: r.cid, name: r.cname, kind: r.kind }, role: a.role,
        permissions: [...a.perms],
        deviceKey: deviceKeyFor(keys.secret, a.userId, a.companyId), deviceKeyId: keys.id,
        deviceKeysPrevious: keys.previous.map((k) => ({ id: k.id, key: deviceKeyFor(k.secret, a.userId, a.companyId) })),
      };
    });
  });

  // Invite links: the owner copies the link and sends it themselves (no email vendor yet).
  app.get('/api/invites/lookup', strict, async (req) => {
    const token = parse(z.object({ token: z.string().min(20).max(200) }), req.query).token;
    const h = sha256(token);
    const inv = await withTx(db, { userId: null, companyId: null, inviteTokenHash: h }, async (tx) =>
      (await tx.query(`SELECT i.email, i.role, c.name AS company FROM invites i JOIN companies c ON c.id = i.company_id
        WHERE i.token_hash = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()`, [h])).rows[0]);
    if (!inv) throw new HttpError(404, 'This invite link is invalid or has expired. Ask for a new one.', 'invite_invalid');
    const existing = (await db.query('SELECT 1 FROM users WHERE email = $1', [inv.email])).rowCount;
    return { email: inv.email, role: inv.role, company: inv.company, hasAccount: Boolean(existing) };
  });

  app.post('/api/auth/accept-invite', { ...strict, preHandler: passwordsOnly }, async (req, reply) => {
    const b = parse(acceptInviteSchema, req.body);
    const h = sha256(b.token);
    const inv = await withTx(db, { userId: null, companyId: null, inviteTokenHash: h }, async (tx) =>
      (await tx.query<{ id: string; company_id: string; email: string; role: string }>(
        `SELECT id, company_id, email, role FROM invites WHERE token_hash = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()`,
        [h])).rows[0]);
    if (!inv) throw new HttpError(404, 'This invite link is invalid or has expired. Ask for a new one.', 'invite_invalid');

    let user = (await db.query<{ id: string; password_hash: string | null }>('SELECT id, password_hash FROM users WHERE email = $1', [inv.email])).rows[0];
    if (user) {
      // Existing account: prove it is theirs before joining another company.
      if (!(await verifyPassword(user.password_hash, b.password))) throw new HttpError(401, 'That password does not match the existing account for this email', 'bad_credentials');
    } else {
      user = { id: randomUUID(), password_hash: await hashPassword(b.password) };
    }
    const uid = user.id, ph = user.password_hash;
    await withTx(db, { userId: uid, companyId: inv.company_id, inviteTokenHash: h }, async (tx) => {
      await assertSeatAvailable(tx, false);
      await tx.query('INSERT INTO users(id, email, name, password_hash) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING', [uid, inv.email, b.name, ph]);
      await tx.query(`INSERT INTO memberships(company_id, user_id, role) VALUES ($1,$2,$3)
        ON CONFLICT (company_id, user_id) DO UPDATE SET role = EXCLUDED.role, removed_at = NULL`, [inv.company_id, uid, inv.role]);
      const r = await tx.query('UPDATE invites SET accepted_at = now() WHERE id = $1 AND accepted_at IS NULL', [inv.id]);
      if (r.rowCount !== 1) throw conflict('This invite was already used');
    });
    await createSession(db, uid, inv.company_id, req, reply, secureCookies);
    return { ok: true };
  });
}
