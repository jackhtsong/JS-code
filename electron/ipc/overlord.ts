import { BrowserWindow } from 'electron';
import * as path from 'path';
import { OVERLORD_BIN_DIR, OverlordService } from '../mcp/overlord';
import type { OverseerTools } from '../mcp/overseerTools';
import { installAgentHooks } from '../agentHooks';
import type { PtyManager } from '../ptyManager';
import type { AgentChats } from '../agentChats';

export interface OverlordIpcContext {
  getMainWindow: () => BrowserWindow | null;
}

export interface OverlordIpcHandle {
  service: OverlordService;
  dispose: () => void;
}

export function registerOverlordIpc(
  ctx: OverlordIpcContext,
  ptyManager: PtyManager,
  agentChats: AgentChats,
  overseerTools?: OverseerTools
): OverlordIpcHandle {
  const send = (channel: string, payload: unknown): boolean => {
    const win = ctx.getMainWindow();
    if (!win || win.isDestroyed()) return false;
    win.webContents.send(channel, payload);
    return true;
  };
  const service = new OverlordService(
    ptyManager,
    {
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
      agyHook: (paneId, payload) => agentChats.onAgyHook(paneId, payload),
      codexHook: (paneId, payload) => agentChats.onCodexHook(paneId, payload),
    },
    overseerTools
  );

  ptyManager.extraEnv = service.listen().then((port) => ({
    JSCODE_OVERLORD_URL: `http://127.0.0.1:${port}`,
    JSCODE_OVERLORD_SECRET: service.secret,
    PATH: [OVERLORD_BIN_DIR, process.env.PATH].filter(Boolean).join(path.delimiter),
  })).catch((err) => {
    console.error('Overlord server failed to start:', err);
    return {};
  });
  service.installScript().catch((err) => console.error('Failed to install overlord script:', err));
  installAgentHooks().catch((err) => console.error('Failed to install agent hooks:', err));

  return { service, dispose: () => service.dispose() };
}
