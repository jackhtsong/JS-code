import { TaskQueue } from '../tasks/taskQueue';
import { TaskDispatcher } from '../tasks/taskDispatcher';
import { join } from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import type { DevServerManager } from '../devServers';
import { OverseerTools, type RunningAgentSummary } from '../mcp/overseerTools';
import { TeamService } from '../mcp/team';
import type { PtyManager } from '../ptyManager';
import { loadSettings, saveDevServerCommand } from './settings';

export interface OverseerIpcContext {
  getMainWindow: () => BrowserWindow | null;
}

export interface OverseerIpcHandle {
  overseerTools: OverseerTools;
  team: TeamService;
  dispatcher: TaskDispatcher;
}

export function registerOverseerIpc(
  ctx: OverseerIpcContext,
  ptyManager: PtyManager,
  devServerManager: DevServerManager,
  getChatTranscript: (agentId: string) => string | undefined,
  abortTask: (id: string) => void
): OverseerIpcHandle {
  let runningAgents: RunningAgentSummary[] = [];

  ipcMain.on('overseer:syncAgents', (_event, agents: RunningAgentSummary[]) => {
    runningAgents = Array.isArray(agents) ? agents : [];
    team.sync();
    dispatcher.resume();
  });
  ipcMain.handle('team:answer', (_event, agentId: string, approved: boolean) => team.answer(agentId, approved));

  const send = (channel: string, payload: unknown): boolean => {
    const win = ctx.getMainWindow();
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return false;
    win.webContents.send(channel, payload);
    return true;
  };

  const dispatcher: TaskDispatcher = new TaskDispatcher(
    new TaskQueue(join(app.getPath('userData'), 'overseer-tasks.sqlite')),
    cwd => overseerTools.permitted(cwd),
    request => overseerTools.launchQueued(request),
    text => send('overseer:prompt', { agentId: 'overseer', text }),
  );
  const overseerTools: OverseerTools = new OverseerTools({
    dispatcher,
    abortTask,
    ptys: ptyManager,
    devServers: devServerManager,
    getPinnedRoots: () => loadSettings().pinnedRoots,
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

  const team = new TeamService({
    getRunningAgents: () => runningAgents,
    spawn: (req) => send('overseer:spawn', req),
    prompt: (req) => send('overseer:prompt', req),
    showPlans: (plans) => {
      send('team:plans', plans);
    },
  });

  return { overseerTools, team, dispatcher };
}
