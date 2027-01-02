import { BrowserWindow } from 'electron';
import { registerWorkspaceIpc } from './workspaces';
import { registerSettingsIpc } from './settings';
import { registerFsIpc } from './fs';
import { registerPtyIpc } from './pty';
import { registerChatIpc } from './chat';
import { startAgentMcp } from './agentMcp';
import { registerDevServersIpc } from './devServers';
import { registerOverseerIpc } from './overseer';
import { registerGitIpc } from './git';
import { registerAuditIpc } from './audit';
import { registerGraphIpc } from './graph';
import { registerGitHubIpc } from './github';
import { registerPluginsIpc } from './plugins';
import { registerUsageIpc } from './usage';
import { registerClipboardIpc } from './clipboard';
import { registerImagesIpc } from './images';

export interface IpcContext {
  getMainWindow: () => BrowserWindow | null;
}

export interface IpcHandle {
  /** Ends what belongs to the current page (terminals, git watchers). IPC keeps working for the next one. */
  endSessions: () => void;
  /** Full shutdown, for quitting. */
  dispose: () => void;
}

export function registerAllIpc(ctx: IpcContext): IpcHandle {
  registerSettingsIpc(ctx);
  registerFsIpc(ctx, registerWorkspaceIpc());
  const pty = registerPtyIpc(ctx);
  const devServers = registerDevServersIpc(ctx);
  const overseer = registerOverseerIpc(ctx, pty.ptyManager, devServers.manager, (id) => chat.transcript(id), (id) => chat.abort(id));
  const { overseerTools, team } = overseer;
  const agentMcp = startAgentMcp(pty.ptyManager, pty.agentChats, overseerTools, team);
  const chat = registerChatIpc(ctx, pty.agentChats, pty.ptyManager, () => agentMcp.getOverseerMcp(), {
    service: team,
    queue: overseer.dispatcher.queue,
    getMcp: (paneId) => agentMcp.getTeamMcp(paneId),
  });
  const disposeGit = registerGitIpc(ctx);
  const disposeAudit = registerAuditIpc(ctx);
  const disposeGraph = registerGraphIpc(ctx);
  registerGitHubIpc();
  registerPluginsIpc();
  registerUsageIpc();
  registerClipboardIpc();
  registerImagesIpc();

  const endSessions = () => {
    overseer.dispatcher.pause();
    pty.dispose();
    chat.dispose();
    disposeGit();
    disposeAudit();
    disposeGraph();
  };
  return {
    endSessions,
    dispose: () => {
      endSessions();
      devServers.dispose();
      agentMcp.dispose();
    },
  };
}
