import { BrowserWindow, ipcMain } from 'electron';
import { cancelAllAudits, cancelAudit, detectAudit, getCachedAudit, runAudit } from '../audit/auditService';
import type { AuditProgressEvent, AuditRunOptions } from '../audit/types';

export interface AuditIpcContext {
  getMainWindow: () => BrowserWindow | null;
}

export function registerAuditIpc(ctx: AuditIpcContext): () => void {
  const sendProgress = (event: AuditProgressEvent) => {
    const win = ctx.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('audit:progress', event);
    }
  };

  ipcMain.handle('audit:detect', async (_event, cwd: string) => detectAudit(cwd));
  ipcMain.handle('audit:run', async (_event, opts: AuditRunOptions) => runAudit(opts, sendProgress));
  ipcMain.handle('audit:cancel', async (_event, repoRoot: string) => cancelAudit(repoRoot));
  ipcMain.handle('audit:getCached', async (_event, cwd: string) => getCachedAudit(cwd));

  return cancelAllAudits;
}
