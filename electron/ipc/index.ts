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

export function registerAllIpc(ctx: IpcContext): () => void {
  registerSettingsIpc();
  registerFsIpc(ctx);
  const pty = registerPtyIpc(ctx);
  const disposeOverlord = registerOverlordIpc(ctx, pty.ptyManager);
  const disposeGit = registerGitIpc(ctx);
  registerGitHubIpc();
  registerPluginsIpc();
  registerUsageIpc();
  registerClipboardIpc();

  return () => {
    disposeOverlord();
    pty.dispose();
    disposeGit();
  };
}
