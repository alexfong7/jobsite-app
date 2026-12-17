import type { FastifyInstance } from 'fastify';
import { HttpError, notFound } from '../lib/http.js';
import { safeFileName } from '../lib/upload.js';
import type { ObjectStore } from '../storage/index.js';

/** Files for the local driver, authorised by an expiring HMAC signature (S3 uses presigned URLs instead). */
export function fileRoutes(app: FastifyInstance, store: ObjectStore) {
  app.get('/files/*', async (req, reply) => {
    if (!store.verifySignature) throw notFound();
    const key = (req.params as any)['*'] as string;
    const { e, s, dl } = req.query as { e?: string; s?: string; dl?: string };
    if (!e || !s || !store.verifySignature(key, e, s)) throw new HttpError(403, 'Link expired', 'link_expired');
    const f = await store.get(key);
    if (!f) throw notFound();
    reply.header('content-type', f.contentType).header('content-length', f.bytes)
      .header('cache-control', 'private, max-age=900, immutable').header('x-content-type-options', 'nosniff');
    // Only images and PDFs are ever stored (checked by content on upload). Images get a locked-down
    // policy; PDFs are left to the browser's own viewer, which refuses to run under a sandbox policy.
    if (f.contentType.startsWith('image/')) reply.header('content-security-policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
    if (dl) reply.header('content-disposition', `attachment; filename="${safeFileName(dl)}"`);
    return reply.send(f.body);
  });
}
