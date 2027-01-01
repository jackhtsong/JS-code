import * as fs from 'fs/promises';
import * as path from 'path';

const MAX_BYTES = 25 * 1024 * 1024;

/** SVG is left out: it is text, so it opens in the editor. Keep in step with src/images.ts. */
const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

export type ImageResult = { ok: true; mime: string; data: Uint8Array } | { ok: false; error: string };

export function isImagePath(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() in MIME_BY_EXT;
}

export async function readImage(filePath: string): Promise<ImageResult> {
  const mime = MIME_BY_EXT[path.extname(filePath).toLowerCase()];
  if (!mime || !path.isAbsolute(filePath)) return { ok: false, error: 'Not an image file.' };
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return { ok: false, error: 'Not an image file.' };
    if (stat.size > MAX_BYTES) return { ok: false, error: 'Image is larger than 25 MB.' };
    return { ok: true, mime, data: await fs.readFile(filePath) };
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
    return { ok: false, error: missing ? 'This image no longer exists.' : 'Could not read this image.' };
  }
}
