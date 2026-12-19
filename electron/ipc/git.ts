import { ipcMain } from 'electron';
import { getGitChanges, getGitFileDiff } from '../gitService';

export function registerGitIpc(): void {
  ipcMain.handle('git:changes', async (_event, cwd: string) => getGitChanges(cwd));
  ipcMain.handle(
    'git:fileDiff',
    async (_event, { repoRoot, relPath, status }: { repoRoot: string; relPath: string; status: string }) =>
      getGitFileDiff(repoRoot, relPath, status)
  );
}
