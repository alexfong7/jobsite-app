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
import { fileRoutes } from './routes/files.js';
import { MAX_ORIGINAL_BYTES, photoRoutes } from './routes/photos.js';
import { projectRoutes } from './routes/projects.js';
import { documentRoutes } from './routes/documents.js';
import { invoiceRoutes } from './routes/invoices.js';
import { receiptRoutes } from './routes/receipts.js';
import { scheduleRoutes } from './routes/schedule.js';
import { exportRoutes } from './routes/export.js';
import { inspectionRoutes } from './routes/inspections.js';
import { planRoutes } from './routes/plan.js';
import { createReceiptReader, type ReceiptReader } from './receipts/reader.js';
import type { ObjectStore } from './storage/index.js';
import { createStore } from './storage/index.js';

export async function buildApp(cfg: Config, deps: { db?: Db; store?: ObjectStore; reader?: ReceiptReader } = {}) {
  const db = deps.db ?? createPool(cfg.databaseUrl);
  const store = deps.store ?? createStore(cfg);
  const app = Fastify({
    logger: cfg.env === 'test' ? false : { level: cfg.env === 'production' ? 'info' : 'warn', redact: ['req.headers.cookie'] },
    trustProxy: cfg.env === 'production',
    bodyLimit: 256 * 1024,
  });

  await app.register(helmet, { contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'same-origin' } });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: MAX_ORIGINAL_BYTES } });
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
  authRoutes(app, db, cfg.env === 'production', cfg.env === 'test' ? 10_000 : cfg.env === 'production' ? 10 : 30 /* local dev: room for the e2e sign-ups */, { id: cfg.deviceKeyId, secret: cfg.deviceKeySecret, previous: cfg.deviceKeysPrevious });
  projectRoutes(app, db);
  photoRoutes(app, db, store);
  fileRoutes(app, store);
  receiptRoutes(app, db, store, deps.reader ?? createReceiptReader());
  invoiceRoutes(app, db, store);
  scheduleRoutes(app, db);
  documentRoutes(app, db, store);
  inspectionRoutes(app, db, store);
  planRoutes(app, db);
  exportRoutes(app, db, store);
  memberRoutes(app, db, cfg.publicOrigin);

  app.addHook('onClose', async () => { if (!deps.db) await db.end(); });
  return app;
}
