import { ipcMain } from 'electron';
import { getAllCliUsage } from '../usageService';

export function registerUsageIpc(): void {
  ipcMain.handle('usage:get', async (_event, force?: boolean) => getAllCliUsage(Boolean(force)));
}
