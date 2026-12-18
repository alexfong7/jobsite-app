import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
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
import { S3Store } from './storage/s3.js';

export async function buildApp(cfg: Config, deps: { db?: Db; store?: ObjectStore; reader?: ReceiptReader } = {}) {
  const db = deps.db ?? createPool(cfg.databaseUrl, cfg.databaseSsl);
  const store = deps.store ?? createStore(cfg);
  const app = Fastify({
    logger: cfg.env === 'test' ? false : {
      level: cfg.env === 'production' ? 'info' : 'warn',
      redact: ['req.headers.cookie', 'req.headers.authorization'],
      // Query strings can hold one-time sign-in codes; logs keep the path only.
      serializers: { req: (r) => ({ method: r.method, url: String(r.url).split('?')[0], ip: r.ip }) },
    },
    trustProxy: cfg.env === 'production',
    bodyLimit: 256 * 1024,
  });

  // Signed file links point at the storage provider, so images may load from its origin; nothing else is external.
  const fileOrigin = cfg.storage.driver === 's3' ? S3Store.origin(cfg.storage) : null;
  await app.register(helmet, {
    // In development Vite injects inline scripts for hot reload, so the policy applies to the served build only.
    contentSecurityPolicy: cfg.webDist ? {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"], // brand colours are an inline <style>; no inline script is allowed
        imgSrc: ["'self'", 'data:', 'blob:', ...(fileOrigin ? [fileOrigin] : [])],
        mediaSrc: ["'self'", 'blob:', ...(fileOrigin ? [fileOrigin] : [])],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        workerSrc: ["'self'"],
        manifestSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        ...(cfg.publicOrigin.startsWith('https://') ? { upgradeInsecureRequests: [] } : {}),
      },
    } : false,
    crossOriginResourcePolicy: { policy: 'same-origin' },
    // HSTS only where the site is really served over HTTPS.
    strictTransportSecurity: cfg.publicOrigin.startsWith('https://') ? { maxAge: 31536000, includeSubDomains: false } : false,
  });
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
    // Staging and local copies must never appear in search results.
    if (cfg.deployEnv !== 'production') reply.header('x-robots-tag', 'noindex, nofollow');
    return payload;
  });
  app.setErrorHandler((err, _req, reply) => sendError(err, reply));

  app.get('/api/health', async () => {
    await db.query('SELECT 1');
    return { ok: true, env: cfg.deployEnv, version: cfg.version };
  });
  authRoutes(app, db, cfg, cfg.env === 'test' ? 10_000 : cfg.env === 'production' ? 10 : 30 /* local dev: room for the e2e sign-ups */, { id: cfg.deviceKeyId, secret: cfg.deviceKeySecret, previous: cfg.deviceKeysPrevious });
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

  if (cfg.webDist) await serveWeb(app, cfg.webDist);

  app.addHook('onClose', async () => { if (!deps.db) await db.end(); });
  return app;
}

/**
 * Hosted mode: the API also serves the built web app from the same origin, so cookies stay
 * first-party and no CORS is needed. Hashed assets are cached for a year; the shell, service
 * worker and manifest are always revalidated so a deploy reaches devices promptly.
 */
async function serveWeb(app: FastifyInstance, dir: string) {
  if (!existsSync(join(dir, 'index.html'))) throw new Error(`web build not found in ${dir}`);
  await app.register(fastifyStatic, {
    root: dir,
    wildcard: false,
    index: false,
    setHeaders(reply, path) {
      reply.header('cache-control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache');
    },
  });
  app.setNotFoundHandler((req, reply) => {
    // Unknown API or file paths stay 404s; every other GET is a page of the single-page app.
    if (req.method !== 'GET' || req.url.startsWith('/api/') || req.url.startsWith('/files/') || /\.[a-z0-9]+(\?|$)/i.test(req.url)) {
      return reply.code(404).send({ error: 'not_found', message: 'Not found' });
    }
    return reply.header('cache-control', 'no-cache').sendFile('index.html');
  });
}
