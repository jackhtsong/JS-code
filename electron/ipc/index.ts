import { BrowserWindow } from 'electron';
import { registerSettingsIpc } from './settings';
import { registerFsIpc } from './fs';
import { registerPtyIpc } from './pty';
import { registerChatIpc } from './chat';
import { registerOverlordIpc } from './overlord';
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
  registerFsIpc(ctx);
  const pty = registerPtyIpc(ctx);
  const devServers = registerDevServersIpc(ctx);
  const overseer = registerOverseerIpc(ctx, pty.ptyManager, devServers.manager, (id) => chat.transcript(id));
  const overlord = registerOverlordIpc(ctx, pty.ptyManager, pty.agentChats, overseer.overseerTools);
  const chat = registerChatIpc(ctx, pty.agentChats, pty.ptyManager, () =>
    overlord.service.getOverseerMcp()
  );
  const disposeGit = registerGitIpc(ctx);
  const disposeAudit = registerAuditIpc(ctx);
  const disposeGraph = registerGraphIpc(ctx);
  registerGitHubIpc();
  registerPluginsIpc();
  registerUsageIpc();
  registerClipboardIpc();
  registerImagesIpc();

  const endSessions = () => {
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
      overlord.dispose();
    },
  };
}
