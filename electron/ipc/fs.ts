import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import * as path from 'path';
import * as fs from 'fs/promises';
import * as os from 'os';

export interface FsIpcContext {
  getMainWindow: () => BrowserWindow | null;
}

function resolveUserDir(dirPath: string): string {
  const trimmed = (dirPath || '').trim();
  let expanded = trimmed;
  if (trimmed === '~') expanded = os.homedir();
  else if (trimmed.startsWith('~/')) expanded = path.join(os.homedir(), trimmed.slice(2));
  if (!path.isAbsolute(expanded)) {
    throw new Error('Parent directory must be an absolute path (e.g. /Users/you/projects or ~/projects).');
  }
  return path.resolve(expanded);
}

/** Where a new folder goes. Rejects a name that would land anywhere but directly inside the parent. */
export function resolveNewFolder(parentPath: string, folderName: string): { path: string; name: string } {
  const name = folderName.trim();
  if (!name) {
    throw new Error('Folder name cannot be empty');
  }
  if (name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
    throw new Error('Invalid folder name');
  }
  return { path: path.join(resolveUserDir(parentPath), name), name };
}

/** Last queued write per file. Overlapping fs.writeFile calls can interleave and corrupt the file. */
const pendingWrites = new Map<string, Promise<void>>();

export function writeFileInOrder(filePath: string, content: string): Promise<void> {
  const key = path.resolve(filePath);
  const previous = pendingWrites.get(key) ?? Promise.resolve();
  const write = previous.catch(() => undefined).then(() => fs.writeFile(filePath, content, 'utf-8'));
  pendingWrites.set(key, write);
  const forget = () => {
    if (pendingWrites.get(key) === write) pendingWrites.delete(key);
  };
  write.then(forget, forget);
  return write;
}

export function registerFsIpc(ctx: FsIpcContext, pathChanged?: (oldPath: string, newPath?: string) => void): void {
  ipcMain.handle('fs:getHomeDir', () => os.homedir());

  ipcMain.handle('fs:pickDirectory', async () => {
    const win = ctx.getMainWindow();
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory', 'createDirectory'],
      title: 'Pin Folder to Sidebar',
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('fs:readDir', async (_event, dirPath: string, showHidden = false) => {
    try {
      const entries = await fs.readdir(dirPath, { withFileTypes: true });
      const filtered = entries
        .filter((entry) => {
          if (entry.name === '.DS_Store') return false;
          if (!showHidden && entry.name.startsWith('.')) return false;
          return true;
        })
        .map((entry) => ({
          name: entry.name,
          path: path.join(dirPath, entry.name),
          isDirectory: entry.isDirectory(),
        }));

      // Folders first, then files, alphabetical case-insensitive
      filtered.sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
        return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      });

      return filtered;
    } catch (err) {
      console.error('readDir failed:', dirPath, err);
      return [];
    }
  });

  ipcMain.handle('fs:createDir', async (_event, parentPath: string, folderName: string) => {
    const folder = resolveNewFolder(parentPath, folderName);
    await fs.mkdir(folder.path, { recursive: true });
    return folder;
  });

  ipcMain.handle('fs:createFile', async (_event, parentPath: string, fileName: string) => {
    const cleanName = fileName.trim();
    if (!cleanName) {
      throw new Error('File name cannot be empty');
    }
    if (cleanName.includes('/') || cleanName.includes('\\') || cleanName === '.' || cleanName === '..') {
      throw new Error('Invalid file name');
    }
    const fullPath = path.join(resolveUserDir(parentPath), cleanName);
    try {
      await fs.access(fullPath);
    } catch {
      await fs.writeFile(fullPath, '', 'utf-8');
    }
    return { path: fullPath, name: cleanName };
  });

  ipcMain.handle('fs:rename', async (_event, oldPath: string, newName: string) => {
    const cleanName = newName.trim();
    if (!cleanName || cleanName.includes('/') || cleanName.includes('\\') || cleanName === '.' || cleanName === '..') {
      throw new Error('Invalid name');
    }
    const newPath = path.join(path.dirname(oldPath), cleanName);
    if (newPath !== oldPath) {
      // fs.rename silently replaces an existing target; refuse instead (a case-only rename is fine).
      const caseOnly = newPath.toLowerCase() === oldPath.toLowerCase();
      if (!caseOnly) {
        let exists = false;
        try {
          await fs.lstat(newPath);
          exists = true;
        } catch {
          exists = false;
        }
        if (exists) {
          throw new Error(`"${cleanName}" already exists in this folder.`);
        }
      }
      await fs.rename(oldPath, newPath);
      pathChanged?.(oldPath, newPath);
    }
    return { path: newPath, name: cleanName };
  });

  ipcMain.handle('fs:trash', async (_event, targetPath: string) => {
    await shell.trashItem(targetPath);
    pathChanged?.(targetPath);
  });

  ipcMain.handle('fs:openExternal', async (_event, filePath: string) => {
    return shell.openPath(filePath);
  });

  ipcMain.handle('fs:readFile', async (_event, filePath: string) => {
    try {
      const stat = await fs.stat(filePath);
      if (stat.size > 2 * 1024 * 1024) {
        return { ok: false, error: 'File is larger than 2 MB. Right-click to open externally.' };
      }
      const buf = await fs.readFile(filePath);
      // Simple binary check (null byte in first 8KB)
      const checkLen = Math.min(buf.length, 8192);
      for (let i = 0; i < checkLen; i++) {
        if (buf[i] === 0) {
          return { ok: false, error: 'Binary file cannot be edited as text. Right-click to open externally.' };
        }
      }
      // Refuse text that is not valid UTF-8: decoding it lossily and saving would corrupt the file.
      let content: string;
      try {
        content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf);
      } catch {
        return {
          ok: false,
          error: 'File is not valid UTF-8 text and cannot be edited safely. Right-click to open externally.',
        };
      }
      return { ok: true, content };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to read file' };
    }
  });

  ipcMain.handle('fs:writeFile', async (_event, filePath: string, content: string) => {
    try {
      await writeFileInOrder(filePath, content);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to save file' };
    }
  });

  ipcMain.handle('fs:revealInFinder', async (_event, targetPath: string) => {
    shell.showItemInFolder(targetPath);
  });

  ipcMain.handle('url:openExternal', async (_event, url: string) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      await shell.openExternal(url);
    }
  });
}
