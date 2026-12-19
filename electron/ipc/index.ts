import { BrowserWindow } from 'electron';
import { registerSettingsIpc } from './settings';
import { registerFsIpc } from './fs';
import { registerPtyIpc } from './pty';
import { registerGitIpc } from './git';
import { registerGitHubIpc } from './github';
import { registerSkillsIpc } from './skills';
import { registerUsageIpc } from './usage';
import { registerClipboardIpc } from './clipboard';

export interface IpcContext {
  getMainWindow: () => BrowserWindow | null;
}

export function registerAllIpc(ctx: IpcContext): () => void {
  registerSettingsIpc();
  registerFsIpc(ctx);
  const disposePty = registerPtyIpc(ctx);
  registerGitIpc();
  registerGitHubIpc();
  registerSkillsIpc();
  registerUsageIpc();
  registerClipboardIpc();

  return () => {
    disposePty();
  };
}
