import { BrowserWindow, ipcMain } from 'electron';
import { AuditService } from '../audit/auditService';
import type { AuditRunOptions } from '../audit/types';

export interface AuditIpcContext {
  getMainWindow: () => BrowserWindow | null;
}

export function registerAuditIpc(ctx: AuditIpcContext): () => void {
  const service = new AuditService((event) => {
    const win = ctx.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('audit:progress', event);
    }
  });

  ipcMain.handle('audit:detect', async (_event, cwd: string) => service.detect(cwd));
  ipcMain.handle('audit:run', async (_event, opts: AuditRunOptions) => service.run(opts));
  ipcMain.handle('audit:cancel', async (_event, repoRoot: string) => {
    service.cancel(repoRoot);
  });
  ipcMain.handle('audit:getCached', async (_event, cwd: string) => service.getCached(cwd));

  return () => {
    service.cancelAll();
  };
}
