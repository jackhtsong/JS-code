import { BrowserWindow, ipcMain } from 'electron';
import { cloneRepo, getGitChanges, getGitFileDiff } from '../gitService';
import { GitWatcher } from '../gitWatcher';
import { parseSource } from '../pluginsService';
import { resolveNewFolder } from './fs';

export interface GitIpcContext {
  getMainWindow: () => BrowserWindow | null;
}

function parseCloneUrl(input: string): { repoUrl: string; ref?: string } {
  const url = input.trim();
  return /^ssh:\/\/\S+$/.test(url) ? { repoUrl: url.replace(/\/+$/, '') } : parseSource(url);
}

function repoName(repoUrl: string): string {
  return (repoUrl.split(/[/:]/).pop() ?? '').replace(/\.git$/, '');
}

export function registerGitIpc(ctx: GitIpcContext): () => void {
  const gitWatcher = new GitWatcher(() => {
    const win = ctx.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('git:changed');
    }
  });

  let activeClone: AbortController | null = null;
  const cancelClone = () => activeClone?.abort();

  ipcMain.handle(
    'git:clone',
    async (_event, { url, parentDir, folderName }: { url: string; parentDir: string; folderName: string }) => {
      cancelClone();
      const clone = new AbortController();
      activeClone = clone;
      try {
        const source = parseCloneUrl(url);
        const folder = resolveNewFolder(parentDir, folderName.trim() || repoName(source.repoUrl));
        await cloneRepo(source, folder.path, clone.signal);
        return { ok: true, ...folder };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to clone the repo' };
      } finally {
        if (activeClone === clone) activeClone = null;
      }
    }
  );
  ipcMain.handle('git:cancelClone', cancelClone);
  ipcMain.handle('git:changes', async (_event, cwd: string) => getGitChanges(cwd));
  ipcMain.handle(
    'git:fileDiff',
    async (_event, { repoRoot, relPath, status }: { repoRoot: string; relPath: string; status: string }) =>
      getGitFileDiff(repoRoot, relPath, status)
  );
  ipcMain.handle('git:watchRoots', async (_event, roots: string[]) => gitWatcher.setRoots(roots));

  return () => {
    cancelClone();
    gitWatcher.dispose();
  };
}
