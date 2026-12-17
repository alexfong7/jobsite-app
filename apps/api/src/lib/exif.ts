/*
 * Location removal for files leaving the company (exports, external sharing). Originals in
 * storage are never changed: this works on a copy.
 *
 *  - JPEG: the GPS block inside EXIF is blanked in place (every GPS tag and the values it points
 *    to are zeroed and the GPS pointer is cleared). Orientation, date and camera stay intact.
 *  - PNG: eXIf chunks are dropped (they are the only place PNG keeps EXIF).
 *  - WebP: the EXIF and XMP chunks are dropped and the header flags/size are fixed.
 *  - XMP (Adobe) blocks in JPEG can also carry location: they are dropped.
 *  - HEIC and anything else: not edited. Callers send the JPEG preview instead (made in the
 *    browser, which carries no metadata) and say so.
 */

export type StripOutcome = { bytes: Buffer; changed: boolean; method: 'jpeg' | 'png' | 'webp' | 'none' };

export function stripLocation(input: Buffer, contentType: string): StripOutcome {
  if (contentType === 'image/jpeg') return { ...stripJpeg(input), method: 'jpeg' };
  if (contentType === 'image/png') return { ...stripPng(input), method: 'png' };
  if (contentType === 'image/webp') return { ...stripWebp(input), method: 'webp' };
  return { bytes: input, changed: false, method: 'none' };
}

/** True when the type can be cleaned in place; otherwise use a preview. */
export const canStrip = (contentType: string) => ['image/jpeg', 'image/png', 'image/webp'].includes(contentType);

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

function stripJpeg(src: Buffer): { bytes: Buffer; changed: boolean } {
  if (src.length < 4 || src[0] !== 0xff || src[1] !== 0xd8) return { bytes: src, changed: false };
  const out = Buffer.from(src); // copy: never touch the caller's buffer
  const drop: [number, number][] = [];
  let changed = false;
  let i = 2;
  while (i + 4 <= out.length && out[i] === 0xff) {
    const marker = out[i + 1]!;
    if (marker === 0xda || marker === 0xd9) break; // start of image data / end
    if (marker >= 0xd0 && marker <= 0xd7) { i += 2; continue; }
    const len = out.readUInt16BE(i + 2);
    const start = i + 4, end = i + 2 + len;
    if (end > out.length) break;
    if (marker === 0xe1) {
      const head = out.subarray(start, Math.min(end, start + 29)).toString('latin1');
      if (head.startsWith('Exif\0\0')) { if (blankGps(out, start + 6, end)) changed = true; }
      else if (head.startsWith('http://ns.adobe.com/xap/1.0/')) drop.push([i, end]);
    }
    i = end;
  }
  if (!drop.length) return { bytes: out, changed };
  const parts: Buffer[] = []; let pos = 0;
  for (const [a, b] of drop) { parts.push(out.subarray(pos, a)); pos = b; }
  parts.push(out.subarray(pos));
  return { bytes: Buffer.concat(parts), changed: true };
}

/** tiff = offset of the TIFF header inside buf; limit = end of the EXIF segment. */
function blankGps(buf: Buffer, tiff: number, limit: number): boolean {
  if (tiff + 8 > limit) return false;
  const le = buf.toString('latin1', tiff, tiff + 2) === 'II';
  const u16 = (o: number) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const u32 = (o: number) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  const w32 = (o: number, v: number) => (le ? buf.writeUInt32LE(v, o) : buf.writeUInt32BE(v, o));
  const ifd0 = tiff + u32(tiff + 4);
  if (ifd0 + 2 > limit) return false;
  const n = u16(ifd0);
  for (let k = 0; k < n; k++) {
    const e = ifd0 + 2 + k * 12;
    if (e + 12 > limit) return false;
    if (u16(e) !== 0x8825) continue; // GPSInfo pointer
    const gps = tiff + u32(e + 8);
    if (gps + 2 <= limit) {
      const gn = u16(gps);
      for (let g = 0; g < gn; g++) {
        const ge = gps + 2 + g * 12;
        if (ge + 12 > limit) break;
        const size = (TYPE_SIZE[u16(ge + 2)] ?? 1) * u32(ge + 4);
        if (size > 4) { const v = tiff + u32(ge + 8); if (v + size <= limit) buf.fill(0, v, v + size); }
        buf.fill(0, ge, ge + 12);
      }
      // Keep a valid, empty GPS directory: zero entries, no next directory.
      if (gps + 2 <= limit) (le ? buf.writeUInt16LE(0, gps) : buf.writeUInt16BE(0, gps));
      const next = gps + 2 + gn * 12;
      if (next + 4 <= limit) buf.fill(0, next, next + 4);
    }
    w32(e + 8, 0);
    return true;
  }
  return false;
}

function stripPng(src: Buffer): { bytes: Buffer; changed: boolean } {
  const sig = '89504e470d0a1a0a';
  if (src.subarray(0, 8).toString('hex') !== sig) return { bytes: src, changed: false };
  const parts: Buffer[] = [src.subarray(0, 8)]; let i = 8, changed = false;
  while (i + 12 <= src.length) {
    const len = src.readUInt32BE(i), type = src.toString('latin1', i + 4, i + 8), end = i + 12 + len;
    if (end > src.length) { parts.push(src.subarray(i)); break; }
    if (type === 'eXIf' || (type === 'iTXt' && src.toString('latin1', i + 8, i + 8 + 17) === 'XML:com.adobe.xmp')) changed = true;
    else parts.push(src.subarray(i, end));
    i = end;
  }
  return { bytes: changed ? Buffer.concat(parts) : src, changed };
}

function stripWebp(src: Buffer): { bytes: Buffer; changed: boolean } {
  if (src.length < 12 || src.toString('latin1', 0, 4) !== 'RIFF' || src.toString('latin1', 8, 12) !== 'WEBP') return { bytes: src, changed: false };
  const parts: Buffer[] = []; let i = 12, changed = false;
  while (i + 8 <= src.length) {
    const type = src.toString('latin1', i, i + 4), len = src.readUInt32LE(i + 4), end = i + 8 + len + (len % 2);
    if (type === 'EXIF' || type === 'XMP ') changed = true;
    else parts.push(Buffer.from(src.subarray(i, Math.min(end, src.length))));
    i = end;
  }
  if (!changed) return { bytes: src, changed: false };
  const vp8x = parts.find((p) => p.toString('latin1', 0, 4) === 'VP8X');
  if (vp8x) vp8x[8] = vp8x[8]! & ~0x0c; // clear EXIF (0x08) and XMP (0x04) flags
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(12); head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(body.length + 4, 4); head.write('WEBP', 8, 'latin1');
  return { bytes: Buffer.concat([head, body]), changed: true };
}

/** For tests and checks: does this JPEG still have any GPS entries? */
export function jpegHasGps(buf: Buffer): boolean {
  let i = 2;
  while (i + 4 <= buf.length && buf[i] === 0xff) {
    const marker = buf[i + 1]!; if (marker === 0xda) break;
    const len = buf.readUInt16BE(i + 2), start = i + 4, end = i + 2 + len;
    if (marker === 0xe1 && buf.toString('latin1', start, start + 6) === 'Exif\0\0') {
      const t = start + 6, le = buf.toString('latin1', t, t + 2) === 'II';
      const u16 = (o: number) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
      const u32 = (o: number) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
      const ifd0 = t + u32(t + 4);
      for (let k = 0; k < u16(ifd0); k++) {
        const e = ifd0 + 2 + k * 12;
        if (u16(e) === 0x8825 && u32(e + 8) !== 0) { const g = t + u32(e + 8); return u16(g) > 0; }
      }
    }
    i = end;
  }
  return false;
}
