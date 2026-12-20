import { BrowserWindow, ipcMain } from 'electron';
import { OverlordService } from '../overlordService';
import type { PtyManager } from '../ptyManager';

export interface OverlordIpcContext {
  getMainWindow: () => BrowserWindow | null;
}

export function registerOverlordIpc(ctx: OverlordIpcContext, ptyManager: PtyManager): () => void {
  const send = (channel: string, payload: unknown): boolean => {
    const win = ctx.getMainWindow();
    if (!win || win.isDestroyed()) return false;
    win.webContents.send(channel, payload);
    return true;
  };
  const service = new OverlordService(ptyManager, {
    spawn: (req) => send('overlord:spawn', req),
    close: (agentId) => {
      send('overlord:close', { agentId });
    },
  });

  ipcMain.handle('overlord:register', (_event, opts: { overlordId: string; root: string }) =>
    service.register(opts)
  );
  ipcMain.handle('overlord:unregister', (_event, overlordId: string) => {
    service.unregister(overlordId);
  });

  return () => service.dispose();
}
