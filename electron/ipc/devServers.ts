import { BrowserWindow, ipcMain, shell } from 'electron';
import { DevServerManager, type DevServerStartOptions } from '../devServers';
import { loadSettings } from './settings';

export interface DevServersIpcContext {
  getMainWindow: () => BrowserWindow | null;
}

export interface DevServersIpcHandle {
  manager: DevServerManager;
  dispose: () => void;
}

export function registerDevServersIpc(ctx: DevServersIpcContext): DevServersIpcHandle {
  const send = (channel: string, payload: unknown): void => {
    const win = ctx.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  };

  const manager = new DevServerManager({
    getPinnedRoots: () => loadSettings().pinnedRoots,
    openExternalUrl: (url) => {
      void shell.openExternal(url);
    },
    onUpdate: (servers) => send('devServers:update', servers),
    onLog: (id, chunk) => send('devServers:log', { id, chunk }),
  });

  ipcMain.handle('devServers:list', () => manager.list());
  ipcMain.handle('devServers:start', (_event, opts: DevServerStartOptions) => manager.start(opts));
  ipcMain.handle('devServers:stop', (_event, id: string) => manager.stop(id));
  ipcMain.handle('devServers:remove', (_event, id: string) => manager.remove(id));
  ipcMain.handle('devServers:restart', (_event, id: string) => manager.restart(id));
  ipcMain.handle('devServers:getLogs', (_event, id: string, lines?: number) =>
    manager.getLogs(id, lines)
  );
  ipcMain.handle('devServers:openUrl', (_event, url: string) => manager.openUrl(url));

  return {
    manager,
    dispose: () => manager.stopAll(),
  };
}
