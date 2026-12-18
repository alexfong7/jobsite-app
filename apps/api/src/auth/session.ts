import { createHash, randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { resolvePermissions, type Role, type RoleOverrides, type PermissionChange } from '@jobsite/shared';
import type { Db } from '../db/pool.js';
import { withTx } from '../db/pool.js';
import type { AuthedContext } from '../lib/http.js';

/*
 * Sessions are ours whichever way a person proves who they are (password locally, WorkOS when
 * hosted): random 256-bit tokens in an httpOnly cookie, stored only as a hash. Passwords, where
 * used, are argon2id. The provider never decides company access; memberships do.
 */
export const COOKIE = 'sid';
const SESSION_DAYS = 30;

// OWASP-recommended argon2id parameters (19 MiB, 2 passes).
const ARGON = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
export const hashPassword = (pw: string) => hash(pw, ARGON);
/** False for accounts without a password (they sign in through the provider). */
export const verifyPassword = async (h: string | null, pw: string) => (h ? verify(h, pw).catch(() => false) : (await burnPasswordCheck(pw), false));
// Used when the email is unknown, so response time does not reveal which emails exist.
let dummy: Promise<string> | null = null;
export const burnPasswordCheck = async (pw: string) => { dummy ??= hashPassword('not-a-real-password'); await verifyPassword(await dummy, pw); };

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');

export async function createSession(db: Db, userId: string, companyId: string, req: FastifyRequest, reply: FastifyReply, secure: boolean, providerSessionId: string | null = null) {
  const token = newToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5);
  await withTx(db, { userId, companyId }, (tx) =>
    tx.query(`INSERT INTO sessions(id, user_id, company_id, expires_at, user_agent, ip, provider_session_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [sha256(token), userId, companyId, expires, String(req.headers['user-agent'] || '').slice(0, 300), req.ip, providerSessionId]));
  reply.setCookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure, path: '/', expires });
}

/** Ends the session. Returns the sign-in provider's session id, if any, so that session can be ended too. */
export async function destroySession(db: Db, req: FastifyRequest, reply: FastifyReply): Promise<string | null> {
  const token = req.cookies[COOKIE];
  let providerSessionId: string | null = null;
  if (token && token.length <= 100) {
    providerSessionId = await withTx(db, { userId: null, companyId: null }, async (tx) =>
      (await tx.query<{ provider_session_id: string | null }>('DELETE FROM sessions WHERE id = $1 RETURNING provider_session_id', [sha256(token)])).rows[0]?.provider_session_id ?? null);
  }
  reply.clearCookie(COOKIE, { path: '/' });
  return providerSessionId;
}

/** Resolve the cookie to user + company + current role. A removed member loses access at once. */
export async function loadAuth(db: Db, token: string | undefined): Promise<AuthedContext | null> {
  if (!token || token.length > 100) return null;
  const id = sha256(token);
  return withTx(db, { userId: null, companyId: null }, async (tx) => {
    const s = (await tx.query<{ user_id: string; company_id: string; last_seen_at: Date }>(
      `SELECT s.user_id, s.company_id, s.last_seen_at FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id = $1 AND s.expires_at > now() AND u.disabled_at IS NULL`, [id])).rows[0];
    if (!s) return null;
    await tx.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [s.user_id, s.company_id]);
    const m = (await tx.query<{ role: Role; role_permissions: RoleOverrides; permissions: PermissionChange }>(
      `SELECT m.role, m.permissions, c.role_permissions FROM memberships m JOIN companies c ON c.id = m.company_id
       WHERE m.company_id = $1 AND m.user_id = $2 AND m.removed_at IS NULL`, [s.company_id, s.user_id])).rows[0];
    if (!m) return null;
    // Sliding expiry, written at most every 10 minutes to keep reads cheap.
    if (Date.now() - s.last_seen_at.getTime() > 600_000) {
      await tx.query(`UPDATE sessions SET last_seen_at = now(), expires_at = now() + interval '${SESSION_DAYS} days' WHERE id = $1`, [id]);
    }
    return { userId: s.user_id, companyId: s.company_id, role: m.role, perms: new Set(resolvePermissions(m.role, m.role_permissions, m.permissions)), sessionId: id };
  });
}
