import { clipboard, ipcMain } from 'electron';
import * as path from 'path';
import * as fs from 'fs/promises';
import * as os from 'os';

// Images pasted or dropped into terminals are staged here so agent CLIs can attach them by path.
const TEMP_IMAGE_DIR = path.join(os.tmpdir(), 'js-code-images');

function stampedPath(prefix: string, name: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const rand = Math.random().toString(36).slice(2, 8);
  return path.join(TEMP_IMAGE_DIR, `${prefix}-${stamp}-${rand}-${name}`);
}

// Called once on app start: staged images are only needed while a CLI reads them on paste.
export async function cleanupTempImages(): Promise<void> {
  await fs.rm(TEMP_IMAGE_DIR, { recursive: true, force: true }).catch((err) => {
    console.error('Failed to clean up temp images:', err);
  });
}

/** Paths of the files copied in Finder, which macOS lists in an XML property list. */
function copiedFiles(): string[] {
  if (process.platform !== 'darwin') return [];
  const plist = clipboard.read('NSFilenamesPboardType');
  return Array.from(plist.matchAll(/<string>([^<]*)<\/string>/g), ([, name]) =>
    name.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  );
}

export function registerClipboardIpc(): void {
  ipcMain.handle('clipboard:write', async (_event, text: string) => {
    clipboard.writeText(text);
  });

  ipcMain.handle('clipboard:read', async () => {
    return clipboard.readText();
  });

  ipcMain.handle('clipboard:readFiles', async () => copiedFiles());

  // Save a clipboard image (e.g. a screenshot) to a temp PNG so agent CLIs can attach it by path.
  ipcMain.handle('clipboard:saveImage', async (): Promise<string | null> => {
    const image = clipboard.readImage();
    if (image.isEmpty()) return null;
    await fs.mkdir(TEMP_IMAGE_DIR, { recursive: true });
    const filePath = stampedPath('paste', 'image.png');
    await fs.writeFile(filePath, image.toPNG());
    return filePath;
  });

  // Save a dropped image's bytes to a stable temp file. Drops from the macOS screenshot thumbnail
  // point at a file that is moved away right after the drop, and Claude Code only attaches a
  // pasted path if the file still exists when it reads it.
  ipcMain.handle(
    'clipboard:saveDroppedImage',
    async (_event, name: string, data: Uint8Array): Promise<string> => {
      await fs.mkdir(TEMP_IMAGE_DIR, { recursive: true });
      const safeName = path.basename(name || 'image').replace(/[^\w.-]+/g, '_') || 'image';
      const filePath = stampedPath('drop', safeName);
      await fs.writeFile(filePath, data);
      return filePath;
    }
  );
}
