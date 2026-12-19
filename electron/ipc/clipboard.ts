import { clipboard, ipcMain } from 'electron';
import * as path from 'path';
import * as fs from 'fs/promises';
import * as os from 'os';

export function registerClipboardIpc(): void {
  ipcMain.handle('clipboard:write', async (_event, text: string) => {
    clipboard.writeText(text);
  });

  ipcMain.handle('clipboard:read', async () => {
    return clipboard.readText();
  });

  // Save a clipboard image (e.g. a screenshot) to a temp PNG so agent CLIs can attach it by path.
  ipcMain.handle('clipboard:saveImage', async (): Promise<string | null> => {
    const image = clipboard.readImage();
    if (image.isEmpty()) return null;
    const dir = path.join(os.tmpdir(), 'js-code-images');
    await fs.mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filePath = path.join(dir, `paste-${stamp}.png`);
    await fs.writeFile(filePath, image.toPNG());
    return filePath;
  });
}
