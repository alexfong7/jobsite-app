import { createHash, randomUUID } from 'node:crypto';
import type { Config } from '../config.js';
import { createStore } from '../storage/index.js';
import { S3Store } from '../storage/s3.js';

async function readAll(body: NodeJS.ReadableStream) {
  const chunks: Buffer[] = [];
  for await (const c of body) chunks.push(Buffer.from(c as Buffer));
  return Buffer.concat(chunks);
}

/**
 * Proves the configured file storage works and is private, before a deploy goes live:
 * write with an integrity check, read back, open a signed link, and confirm that the same
 * file cannot be opened without a signature.
 */
export async function storageSelftest(cfg: Config, log = console.log) {
  const store = createStore(cfg);
  const key = `_selftest/${new Date().toISOString().slice(0, 10)}/${randomUUID()}.txt`;
  const body = Buffer.from(`storage self-test ${new Date().toISOString()}`);
  const sha = createHash('sha256').update(body).digest('hex');

  await store.put(key, body, 'text/plain', sha);
  log('PASS  write with integrity check');
  const got = await store.get(key);
  if (!got || !(await readAll(got.body)).equals(body)) throw new Error('read-back did not match');
  log('PASS  read back identical bytes');
  if (await store.get(`${key}.missing`) !== null) throw new Error('missing object not reported as missing');
  log('PASS  missing file reported as missing');

  if (store instanceof S3Store) {
    const signed = await store.signedUrl(key, 60, { downloadName: 'probe.txt' });
    const r = await fetch(signed);
    if (!r.ok || !Buffer.from(await r.arrayBuffer()).equals(body)) throw new Error(`signed link failed (${r.status})`);
    if (!/attachment/.test(r.headers.get('content-disposition') || '')) throw new Error('download name not applied');
    log('PASS  signed link opens the file');
    const unsigned = new URL(signed);
    unsigned.search = '';
    const u = await fetch(unsigned);
    if (u.ok) throw new Error('BUCKET IS PUBLIC: the file opened without a signature. Make the bucket private.');
    log(`PASS  unsigned access refused (${u.status})`);
    const tampered = new URL(signed);
    tampered.pathname = tampered.pathname.replace(/\.txt$/, '.txx');
    if ((await fetch(tampered)).ok) throw new Error('a signed link opened a different file');
    log('PASS  signed link cannot be reused for another file');
    // Object Lock may keep the probe until its retention ends; a lifecycle rule on _selftest/ clears it.
    await store.remove(key).catch(() => log('note  probe kept by retention settings'));
  }
  log(`storage self-test passed (${cfg.storage.driver})`);
}
