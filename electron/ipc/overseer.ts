import { BrowserWindow, ipcMain } from 'electron';
import type { DevServerManager } from '../devServers';
import { OverseerTools, type RunningAgentSummary } from '../mcp/overseerTools';
import type { PtyManager } from '../ptyManager';
import { loadSettings, saveDevServerCommand } from './settings';

export interface OverseerIpcContext {
  getMainWindow: () => BrowserWindow | null;
}

export interface OverseerIpcHandle {
  overseerTools: OverseerTools;
}

export function registerOverseerIpc(
  ctx: OverseerIpcContext,
  ptyManager: PtyManager,
  devServerManager: DevServerManager,
  getChatTranscript: (agentId: string) => string | undefined
): OverseerIpcHandle {
  let runningAgents: RunningAgentSummary[] = [];

  ipcMain.on('overseer:syncAgents', (_event, agents: RunningAgentSummary[]) => {
    runningAgents = Array.isArray(agents) ? agents : [];
  });

  const send = (channel: string, payload: unknown): boolean => {
    const win = ctx.getMainWindow();
    if (!win || win.isDestroyed()) return false;
    win.webContents.send(channel, payload);
    return true;
  };

  const overseerTools = new OverseerTools({
    ptys: ptyManager,
    devServers: devServerManager,
    getPinnedRoots: () => loadSettings().pinnedRoots,
    getAttachedFolders: () => loadSettings().attachedFolders,
    getRunningAgents: () => runningAgents,
    getAgentRoles: () => loadSettings().agentRoles,
    getChatTranscript,
    saveDevServerCommand: (projectRoot, entry) => {
      saveDevServerCommand(projectRoot, entry);
    },
    sink: {
      spawn: (req) => send('overseer:spawn', req),
      prompt: (req) => send('overseer:prompt', req),
      close: (agentId) => send('overseer:close', { agentId }),
    },
  });

  return { overseerTools };
}
