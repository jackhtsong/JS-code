import { BrowserWindow } from 'electron';
import { registerSettingsIpc } from './settings';
import { registerFsIpc } from './fs';
import { registerPtyIpc } from './pty';
import { registerChatIpc } from './chat';
import { registerOverlordIpc } from './overlord';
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
  registerSettingsIpc();
  registerFsIpc(ctx);
  const pty = registerPtyIpc(ctx);
  const disposeChat = registerChatIpc(ctx, pty.agentChats, pty.ptyManager);
  const disposeOverlord = registerOverlordIpc(ctx, pty.ptyManager, pty.agentChats);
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
    disposeChat();
    disposeGit();
    disposeAudit();
    disposeGraph();
  };
  return {
    endSessions,
    dispose: () => {
      endSessions();
      disposeOverlord();
    },
  };
}
