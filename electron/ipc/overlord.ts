import { BrowserWindow } from 'electron';
import * as path from 'path';
import { OVERLORD_BIN_DIR, OverlordService } from '../mcp/overlord';
import type { PtyManager } from '../ptyManager';
import type { AgentChats } from '../agentChats';

export interface OverlordIpcContext {
  getMainWindow: () => BrowserWindow | null;
}

export function registerOverlordIpc(
  ctx: OverlordIpcContext,
  ptyManager: PtyManager,
  agentChats: AgentChats
): () => void {
  const send = (channel: string, payload: unknown): boolean => {
    const win = ctx.getMainWindow();
    if (!win || win.isDestroyed()) return false;
    win.webContents.send(channel, payload);
    return true;
  };
  const service = new OverlordService(ptyManager, {
    spawn: (req) => send('overlord:spawn', req),
    close: (agentId) => {
      send('overlord:close', { agentId });
    },
    started: (paneId) => {
      send('overlord:started', { paneId });
    },
    ended: (paneId) => {
      send('overlord:ended', { paneId });
    },
    claudeHook: (paneId, payload) => agentChats.onHook(paneId, payload),
    agyState: (paneId, payload) => agentChats.onAgyState(paneId, payload),
  });

  ptyManager.extraEnv = service.listen().then((port) => ({
    JSCODE_OVERLORD_URL: `http://127.0.0.1:${port}`,
    JSCODE_OVERLORD_SECRET: service.secret,
    PATH: [OVERLORD_BIN_DIR, process.env.PATH].filter(Boolean).join(path.delimiter),
  })).catch((err) => {
    console.error('Overlord server failed to start:', err);
    return {};
  });
  service.installScript().catch((err) => console.error('Failed to install overlord script:', err));

  return () => service.dispose();
}
