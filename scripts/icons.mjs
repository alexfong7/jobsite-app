// Redraw the PNG app icons from the brand colours (packages/shared/src/brand.ts). Local only.
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../packages/shared/src/brand.ts', import.meta.url), 'utf8');
const pick = (k) => src.match(new RegExp(`${k}: '([^']+)'`))[1];
const accent = pick('accent'), glyph = pick('iconGlyph');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${accent}"/><path d="M16 50V28l16-12 16 12v22M26 50V38h12v12" fill="none" stroke="${glyph}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const b = await chromium.launch(); const p = await b.newPage();
for (const [name, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) {
  await p.setViewportSize({ width: size, height: size });
  await p.setContent(`<style>*{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  await p.screenshot({ path: new URL(`../apps/web/public/${name}`, import.meta.url).pathname });
}
await b.close(); console.log('Icons written to apps/web/public');
