import { ipcMain } from 'electron';
import { fetchGitHubData } from '../githubService';

export function registerGitHubIpc(): void {
  ipcMain.handle('gh:fetch', async (_event, cwd: string) => fetchGitHubData(cwd));
}
