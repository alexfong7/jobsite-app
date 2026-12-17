import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Permission, Role } from '@jobsite/shared';
import { z } from 'zod';
import type { RequestContext } from '../db/pool.js';

export class HttpError extends Error {
  constructor(public status: number, message: string, public code = 'error') { super(message); }
}
export const notFound = (what = 'Not found') => new HttpError(404, what, 'not_found');
export const forbidden = (what = 'You do not have permission to do that') => new HttpError(403, what, 'forbidden');
export const conflict = (what: string, code = 'conflict') => new HttpError(409, what, code);

export interface AuthedContext extends RequestContext {
  userId: string;
  companyId: string;
  role: Role;
  /** This person's permissions in this company: role defaults plus company adjustments. */
  perms: ReadonlySet<Permission>;
  sessionId: string;
}

declare module 'fastify' {
  interface FastifyRequest { auth: AuthedContext | null }
}

export function requireAuth(req: FastifyRequest): AuthedContext {
  if (!req.auth) throw new HttpError(401, 'Please sign in', 'unauthenticated');
  return req.auth;
}
export function requirePerm(req: FastifyRequest, p: Permission): AuthedContext {
  const a = requireAuth(req);
  if (!a.perms.has(p)) throw forbidden();
  return a;
}

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const first = r.error.issues[0];
    throw new HttpError(400, first ? `${first.path.join('.') || 'input'}: ${first.message}` : 'Invalid input', 'invalid');
  }
  return r.data;
}

export const uuidParam = (v: unknown) => parse(z.uuid(), v);

export function sendError(err: unknown, reply: FastifyReply) {
  if (err instanceof HttpError) return reply.status(err.status).send({ error: err.code, message: err.message });
  const e = err as { statusCode?: number; code?: string; message?: string };
  if (e.statusCode && e.statusCode < 500) return reply.status(e.statusCode).send({ error: e.code || 'error', message: e.message });
  reply.log.error(err);
  return reply.status(500).send({ error: 'server_error', message: 'Something went wrong. Please try again.' });
}
