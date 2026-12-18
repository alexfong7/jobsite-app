// Bundles the API and the ops tool into dist/ for the container image. Native and optional
// modules stay external and are installed in the image. Migrations are copied alongside.
import { build } from 'esbuild';
import { cpSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, 'dist');
rmSync(out, { recursive: true, force: true });
await build({
  entryPoints: { server: resolve(root, 'src/server.ts'), ops: resolve(root, 'src/ops/cli.ts') },
  outdir: out,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  splitting: true,
  chunkNames: 'chunks/[name]-[hash]',
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  external: ['@node-rs/argon2', 'pg-native'],
  // Some CommonJS dependencies call require(); give ESM output a real one.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
cpSync(resolve(root, 'migrations'), resolve(out, 'migrations'), { recursive: true });
console.log('bundled to', out);
