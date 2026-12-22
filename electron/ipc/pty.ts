import { BrowserWindow, ipcMain } from 'electron';
import { PtyManager } from '../ptyManager';
import { AccessDetector } from '../accessDetector';

export interface PtyIpcContext {
  getMainWindow: () => BrowserWindow | null;
}

export function registerPtyIpc(ctx: PtyIpcContext): { ptyManager: PtyManager; dispose: () => void } {
  const accessDetector = new AccessDetector((event) => {
    const win = ctx.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('pty:access', event);
    }
  });

  const ptyManager = new PtyManager(
    (id, data) => {
      accessDetector.onData(id, data);
      const win = ctx.getMainWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send('pty:data', { id, data });
      }
    },
    (id, exitCode, signal, run) => {
      const win = ctx.getMainWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send('pty:exit', { id, exitCode, signal, run });
      }
    }
  );

  ptyManager.onEnd((id) => {
    accessDetector.onEnd(id);
  });

  ipcMain.handle(
    'pty:create',
    async (
      _event,
      opts: { id: string; cwd: string; command?: string; run?: number; cols?: number; rows?: number }
    ) => {
      try {
        accessDetector.onCreate(opts.id, opts.cwd);
        await ptyManager.create(opts);
        return { ok: true };
      } catch (err) {
        accessDetector.onEnd(opts.id);
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, error: message };
      }
    }
  );

  ipcMain.on('pty:write', (_event, { id, data }: { id: string; data: string }) => {
    accessDetector.onInput(id, data);
    ptyManager.write(id, data);
  });

  // Approve the prompt on screen: move the highlight back to the first option, then press Enter
  // only if that approves. Returns false if nothing was approved.
  ipcMain.handle('pty:approveAccess', async (_event, id: string): Promise<boolean> => {
    const rows = accessDetector.rowsBelowFirst(id);
    if (rows === null) return false;
    const press = (key: string) => {
      accessDetector.onInput(id, key);
      ptyManager.write(id, key);
    };
    for (let i = 0; i < rows; i++) {
      press('\x1b[A');
      // Separate keystrokes, with time for the CLI to redraw its highlight.
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    if (!accessDetector.canApprove(id)) return false;
    press('\r');
    return true;
  });

  ipcMain.on('pty:resize', (_event, { id, cols, rows }: { id: string; cols: number; rows: number }) => {
    ptyManager.resize(id, cols, rows);
  });

  ipcMain.handle('pty:kill', async (_event, id: string) => {
    ptyManager.kill(id);
  });

  return { ptyManager, dispose: () => ptyManager.killAll() };
}
