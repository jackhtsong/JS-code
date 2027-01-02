import { BrowserWindow, ipcMain } from 'electron';
import { AgentChats } from '../agentChats';
import type { PtyManager } from '../ptyManager';
import { ChatManager } from '../chat/chatManager';
import { AgentMcpConfig, ChatCliKind, ChatSendOptions } from '../chat/types';
import { OVERSEER_SYSTEM_PROMPT } from '../mcp/overseerTools';
import { loadSettings } from './settings';

export interface ChatIpcContext {
  getMainWindow: () => BrowserWindow | null;
}

export interface ChatIpcHandle {
  transcript: (id: string) => string | undefined;
  dispose: () => void;
}

export function registerChatIpc(
  ctx: ChatIpcContext,
  agentChats: AgentChats,
  ptyManager: PtyManager,
  getOverseerMcp?: () => Promise<AgentMcpConfig>
): ChatIpcHandle {
  const manager = new ChatManager((event) => {
    const win = ctx.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('chat:event', event);
    }
  }, agentChats, (id, ms) => ptyManager.waitForExit(id, ms));

  ipcMain.handle('chat:send', async (_event, opts: ChatSendOptions) => {
    if (opts.isOverseer && getOverseerMcp) {
      const mcp = await getOverseerMcp();
      const systemPrompt =
        opts.systemPrompt ?? OVERSEER_SYSTEM_PROMPT(loadSettings().pinnedRoots);
      if (opts.cliKind === 'agy') {
        // agy finds the jscode server through its workspace folder, so it starts there and
        // reaches the projects through --add-dir.
        const extraDirs = [...new Set([opts.cwd, ...(opts.extraDirs ?? [])].filter(Boolean))];
        // Plan mode makes agy write plan files instead of answering. Without a mode it asks before
        // it edits, and a headless agy denies what it cannot ask.
        return manager.send({ ...opts, cwd: mcp.agyWorkspace, extraDirs, mcp, systemPrompt, mode: undefined });
      }
      // Claude refuses MCP tools in plan mode; see its adapter for what keeps this read-only.
      const mode = opts.cliKind === 'claude' ? 'default' : opts.mode;
      return manager.send({ ...opts, mcp, systemPrompt, mode });
    }
    return manager.send(opts);
  });
  ipcMain.handle('chat:abort', (_event, id: string) => manager.abort(id));
  ipcMain.handle('chat:kill', (_event, id: string) => manager.kill(id));
  ipcMain.handle('chat:getModels', (_event, cliKind: ChatCliKind) => manager.getModels(cliKind));
  ipcMain.handle('chat:getCommands', (_event, cliKind: ChatCliKind, cwd: string) =>
    manager.getCommands(cliKind, cwd)
  );
  ipcMain.handle(
    'chat:getHistory',
    (_event, opts: { id: string; cliKind: ChatCliKind; cwd: string }) =>
      manager.getHistory(opts.id, opts.cliKind, opts.cwd)
  );

  return { transcript: (id) => manager.transcript(id), dispose: () => manager.killAll() };
}
