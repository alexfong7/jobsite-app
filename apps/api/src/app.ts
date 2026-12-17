import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import { authRoutes } from './auth/routes.js';
import { COOKIE, loadAuth } from './auth/session.js';
import type { Config } from './config.js';
import type { Db } from './db/pool.js';
import { createPool } from './db/pool.js';
import { HttpError, sendError } from './lib/http.js';
import { memberRoutes } from './routes/members.js';
import { MAX_IMAGE_BYTES, photoRoutes } from './routes/photos.js';
import { projectRoutes } from './routes/projects.js';
import type { ObjectStore } from './storage/index.js';
import { createStore } from './storage/index.js';

export async function buildApp(cfg: Config, deps: { db?: Db; store?: ObjectStore } = {}) {
  const db = deps.db ?? createPool(cfg.databaseUrl);
  const store = deps.store ?? createStore(cfg);
  const app = Fastify({
    logger: cfg.env === 'test' ? false : { level: cfg.env === 'production' ? 'info' : 'warn', redact: ['req.headers.cookie'] },
    trustProxy: cfg.env === 'production',
    bodyLimit: 256 * 1024,
  });

  await app.register(helmet, { contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'same-origin' } });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: MAX_IMAGE_BYTES } });
  await app.register(rateLimit, { max: cfg.env === 'test' ? 10_000 : 600, timeWindow: '1 minute' });

  app.decorateRequest('auth', null);
  app.addHook('onRequest', async (req) => {
    // CSRF defence for cookie auth: state-changing API calls must come from our own pages.
    // Browsers will not let another site add this custom header without a CORS preflight, which we never grant.
    if (req.url.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      if (req.headers['x-requested-with'] !== 'jobsite') throw new HttpError(403, 'Missing request header', 'csrf');
      const origin = req.headers.origin;
      if (origin && origin !== cfg.publicOrigin) throw new HttpError(403, 'Cross-site request refused', 'csrf');
    }
    if (req.url.startsWith('/api/')) req.auth = await loadAuth(db, req.cookies[COOKIE]);
  });
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
    return payload;
  });
  app.setErrorHandler((err, _req, reply) => sendError(err, reply));

  app.get('/api/health', async () => {
    await db.query('SELECT 1');
    return { ok: true };
  });
  authRoutes(app, db, cfg.env === 'production', cfg.env === 'test' ? 10_000 : 10);
  projectRoutes(app, db);
  photoRoutes(app, db, store);
  memberRoutes(app, db, cfg.publicOrigin);

  app.addHook('onClose', async () => { if (!deps.db) await db.end(); });
  return app;
}
