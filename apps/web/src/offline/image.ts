/**
 * Prepare a photo on the phone before it is queued. The original file is kept exactly as the
 * camera made it. Beside it we make a compressed preview for browsing (a 4 MB camera file gives
 * a preview of roughly 0.5 MB) and a small thumbnail, and fingerprint the original so the server
 * can prove nothing was corrupted on the way.
 */
export const MAX_EDGE = 2400;
export const THUMB_EDGE = 480;

export async function sha256Hex(blob: Blob): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function draw(bitmap: ImageBitmap, maxEdge: number, quality: number) {
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale)), h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas not available');
  ctx.drawImage(bitmap, 0, 0, w, h);
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  return { blob, w, h };
}

export async function preparePhoto(file: File) {
  // imageOrientation 'from-image' applies the camera's EXIF rotation, so photos are upright.
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const preview = await draw(bitmap, MAX_EDGE, 0.82);
    const thumb = await draw(bitmap, THUMB_EDGE, 0.7);
    return {
      original: file as Blob, preview: preview.blob, thumb: thumb.blob,
      width: bitmap.width, height: bitmap.height, sha256: await sha256Hex(file),
      takenAt: file.lastModified ? new Date(file.lastModified).toISOString() : null,
    };
  } finally {
    bitmap.close();
  }
}
