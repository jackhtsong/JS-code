import { BrowserWindow, ipcMain } from 'electron';
import { PtyManager } from '../ptyManager';
import { AccessDetector } from '../accessDetector';
import { AgentChats, type ChatCli } from '../agentChats';

export interface PtyIpcContext {
  getMainWindow: () => BrowserWindow | null;
}

export interface PtyIpcHandle {
  ptyManager: PtyManager;
  agentChats: AgentChats;
  dispose: () => void;
}

export function registerPtyIpc(ctx: PtyIpcContext): PtyIpcHandle {
  // Which run each terminal is on, so the renderer can drop messages from before a restart.
  const runs = new Map<string, number | undefined>();

  const agentChats = new AgentChats((id, state) => {
    if (state.idle) accessDetector.onIdle(id);
    const win = ctx.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('pty:chatState', { id, run: runs.get(id), ...state });
    }
  }, (image) => {
    const win = ctx.getMainWindow();
    if (win && !win.isDestroyed()) win.webContents.send('pty:image', image);
  });

  const accessDetector = new AccessDetector((event) => {
    const win = ctx.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('pty:access', { ...event, run: runs.get(event.id) });
    }
  });

  const ptyManager = new PtyManager(
    (id, data) => {
      accessDetector.onData(id, data);
      agentChats.onData(id, data);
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
    agentChats.onEnd(id);
  });

  // The latest create per id: one that is still waiting must not start after a kill or a newer create.
  const creating = new Map<string, symbol>();

  ipcMain.handle(
    'pty:create',
    async (
      _event,
      opts: {
        id: string;
        cwd: string;
        command?: string;
        chat?: { cli: ChatCli; resumeCommand: string };
        run?: number;
        cols?: number;
        rows?: number;
      }
    ) => {
      const token = Symbol(opts.id);
      creating.set(opts.id, token);
      try {
        // End the previous run first: its end would otherwise wipe the state set up below.
        ptyManager.kill(opts.id);
        runs.set(opts.id, opts.run);
        accessDetector.onCreate(opts.id, opts.cwd);
        // The hooks and quoting need a POSIX shell.
        const command =
          opts.command && opts.chat && process.platform !== 'win32'
            ? await agentChats.launch(
                opts.id,
                opts.chat.cli,
                opts.cwd,
                opts.command,
                opts.chat.resumeCommand,
                () => ptyManager.waitForExit(opts.id, 3000)
              )
            : opts.command;
        if (creating.get(opts.id) !== token) return { ok: true };
        await ptyManager.create({ ...opts, command });
        return { ok: true };
      } catch (err) {
        accessDetector.onEnd(opts.id);
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, error: message };
      }
    }
  );

  ipcMain.on('pty:write', (_event, { id, data }: { id: string; data: string }) => {
    agentChats.onInput(id, data, accessDetector.isAsking(id));
    accessDetector.onInput(id, data);
    ptyManager.write(id, data);
  });

  ipcMain.on('pty:resize', (_event, { id, cols, rows }: { id: string; cols: number; rows: number }) => {
    ptyManager.resize(id, cols, rows);
  });

  ipcMain.handle('pty:kill', async (_event, id: string, keepChat?: boolean) => {
    creating.delete(id);
    // First, so the renderer drops what the ending terminal still reports.
    runs.delete(id);
    ptyManager.kill(id);
    if (keepChat) agentChats.suspend(id);
    else agentChats.forget(id);
  });

  return { ptyManager, agentChats, dispose: () => ptyManager.killAll() };
}
