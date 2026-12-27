import { BrowserWindow, ipcMain } from 'electron';
import { GraphService } from '../graph/graphService';
import type { GraphBuildOptions } from '../graph/types';

export interface GraphIpcContext {
  getMainWindow: () => BrowserWindow | null;
}

export function registerGraphIpc(ctx: GraphIpcContext): () => void {
  const service = new GraphService((event) => {
    const win = ctx.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('graph:progress', event);
    }
  });

  ipcMain.handle('graph:build', async (_event, opts: GraphBuildOptions) => service.build(opts));
  ipcMain.handle('graph:cancel', async (_event, rootDir: string) => {
    service.cancel(rootDir);
  });
  ipcMain.handle('graph:getCached', async (_event, rootDir: string) => service.getCached(rootDir));

  return () => {
    service.cancelAll();
  };
}
