import { BrowserWindow, ipcMain } from 'electron';
import { getGitChanges, getGitFileDiff } from '../gitService';
import { GitWatcher } from '../gitWatcher';

export interface GitIpcContext {
  getMainWindow: () => BrowserWindow | null;
}

export function registerGitIpc(ctx: GitIpcContext): () => void {
  const gitWatcher = new GitWatcher(() => {
    const win = ctx.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('git:changed');
    }
  });

  ipcMain.handle('git:changes', async (_event, cwd: string) => getGitChanges(cwd));
  ipcMain.handle(
    'git:fileDiff',
    async (_event, { repoRoot, relPath, status }: { repoRoot: string; relPath: string; status: string }) =>
      getGitFileDiff(repoRoot, relPath, status)
  );
  ipcMain.handle('git:watchRoots', async (_event, roots: string[]) => gitWatcher.setRoots(roots));

  return () => {
    gitWatcher.dispose();
  };
}
