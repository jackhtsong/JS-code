import { BrowserWindow } from 'electron';
import { registerSettingsIpc } from './settings';
import { registerFsIpc } from './fs';
import { registerPtyIpc } from './pty';
import { registerOverlordIpc } from './overlord';
import { registerGitIpc } from './git';
import { registerGitHubIpc } from './github';
import { registerPluginsIpc } from './plugins';
import { registerUsageIpc } from './usage';
import { registerClipboardIpc } from './clipboard';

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
  const disposeOverlord = registerOverlordIpc(ctx, pty.ptyManager, pty.agentChats);
  const disposeGit = registerGitIpc(ctx);
  registerGitHubIpc();
  registerPluginsIpc();
  registerUsageIpc();
  registerClipboardIpc();

  const endSessions = () => {
    pty.dispose();
    disposeGit();
  };
  return {
    endSessions,
    dispose: () => {
      endSessions();
      disposeOverlord();
    },
  };
}
