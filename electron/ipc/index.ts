import { BrowserWindow } from 'electron';
import { registerSettingsIpc } from './settings';
import { registerFsIpc } from './fs';
import { registerPtyIpc } from './pty';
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
  const disposePty = registerPtyIpc(ctx);
  const disposeGit = registerGitIpc(ctx);
  registerGitHubIpc();
  registerPluginsIpc();
  registerUsageIpc();
  registerClipboardIpc();

  return () => {
    disposePty();
    disposeGit();
  };
}
