import { BrowserWindow, ipcMain } from 'electron';
import { AgentChats } from '../agentChats';
import type { PtyManager } from '../ptyManager';
import { ChatManager } from '../chat/chatManager';
import { ChatCliKind, ChatSendOptions } from '../chat/types';

export interface ChatIpcContext {
  getMainWindow: () => BrowserWindow | null;
}

export function registerChatIpc(
  ctx: ChatIpcContext,
  agentChats: AgentChats,
  ptyManager: PtyManager
): () => void {
  const manager = new ChatManager((event) => {
    const win = ctx.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('chat:event', event);
    }
  }, agentChats, (id, ms) => ptyManager.waitForExit(id, ms));

  ipcMain.handle('chat:send', (_event, opts: ChatSendOptions) => manager.send(opts));
  ipcMain.handle('chat:abort', (_event, id: string) => manager.abort(id));
  ipcMain.handle('chat:kill', (_event, id: string) => manager.kill(id));
  ipcMain.handle('chat:getModels', (_event, cliKind: ChatCliKind) => manager.getModels(cliKind));

  return () => manager.killAll();
}
