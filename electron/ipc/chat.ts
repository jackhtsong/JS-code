import type { TaskQueue } from '../tasks/taskQueue';
import { BrowserWindow, ipcMain } from 'electron';
import { AgentChats } from '../agentChats';
import type { PtyManager } from '../ptyManager';
import { ChatManager } from '../chat/chatManager';
import { AgentMcpConfig, ChatCliKind, ChatSendOptions, PermissionAnswer } from '../chat/types';
import type { OverseerMcpConfig } from '../mcp/agentMcp';
import { OVERSEER_SYSTEM_PROMPT } from '../mcp/overseerTools';
import type { TeamService } from '../mcp/team';
import { loadSettings } from './settings';

export interface ChatIpcContext {
  getMainWindow: () => BrowserWindow | null;
}

export interface ChatIpcHandle {
  abort: (id: string) => void;
  transcript: (id: string) => string | undefined;
  dispose: () => void;
}

export function registerChatIpc(
  ctx: ChatIpcContext,
  agentChats: AgentChats,
  ptyManager: PtyManager,
  getOverseerMcp?: () => Promise<OverseerMcpConfig>,
  team?: { queue: TaskQueue; service: TeamService; getMcp: (paneId: string) => Promise<AgentMcpConfig | undefined> }
): ChatIpcHandle {
  const manager = new ChatManager((event) => {
    team?.service.onEvent(event);
    team?.queue.onEvent(event);
    // Hold queued follow-ups until the worker has really exited.
    if (event.type === 'turn_done' && team?.queue.running(event.id)) return;
    const win = ctx.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('chat:event', event);
    }
  }, agentChats, (id, ms) => ptyManager.waitForExit(id, ms));

  ipcMain.handle('chat:send', async (_event, opts: ChatSendOptions) => {
    if (opts.isOverseer && getOverseerMcp) {
      const mcp = await getOverseerMcp();
      const systemPrompt =
        opts.systemPrompt ?? OVERSEER_SYSTEM_PROMPT(loadSettings().pinnedRoots);
      if (opts.cliKind === 'agy') {
        // agy finds the jscode server through its workspace folder, so it starts there and
        // reaches the projects through --add-dir.
        const extraDirs = [...new Set([opts.cwd, ...(opts.extraDirs ?? [])].filter(Boolean))];
        // Plan mode makes agy write plan files instead of answering. Without a mode it asks before
        // it edits, and a headless agy denies what it cannot ask.
        return manager.send({ ...opts, cwd: mcp.agyWorkspace, extraDirs, mcp, systemPrompt, mode: undefined });
      }
      // Claude refuses MCP tools in plan mode; see its adapter for what keeps this read-only.
      const mode = opts.cliKind === 'claude' ? 'default' : opts.mode;
      return manager.send({ ...opts, mcp, systemPrompt, mode });
    }
    if (!team) return manager.send(opts);
    // Read-only modes get no team tools: Claude refuses them there, and an agent that only plans
    // shouldn't have others edit.
    const canDelegate =
      opts.cliKind !== 'agy' && opts.mode !== 'plan' && opts.mode !== 'read-only';
    if (!team.queue.accept(opts.id, opts.turn, opts.prompt)) {
      return { ok: false, error: 'Worker handoff is no longer available or already in progress.' };
    }
    team.service.onSend(opts.id, opts.turn, opts.prompt);
    // A fresh handoff is one CLI turn. A team plan would end it before its children report.
    const mcp = canDelegate && !team.queue.running(opts.id) ? await team.getMcp(opts.id).catch(() => undefined) : undefined;
    // Stopped, closed or replaced by a newer message meanwhile.
    if (!team.service.isCurrent(opts.id, opts.turn)) return { ok: true };
    const res = await manager.send({ ...opts, mcp }).catch(error => ({ ok: false, error: String(error) }));
    if (!res.ok) {
      const message = res.error ?? 'The CLI could not be started.';
      team.queue.onEvent({ id: opts.id, turn: opts.turn, type: 'error', message });
      team.queue.onEvent({ id: opts.id, turn: opts.turn, type: 'exit', exitCode: 1 });
      team.service.onEvent({ id: opts.id, turn: opts.turn, type: 'error', message });
      team.service.onEvent({ id: opts.id, turn: opts.turn, type: 'exit', exitCode: 1 });
    }
    return res;
  });
  const abort = (id: string) => {
    team?.queue.stop(id);
    team?.service.onStop(id);
    manager.abort(id);
  };
  ipcMain.handle('chat:abort', (_event, id: string) => abort(id));
  ipcMain.handle('chat:answerPermission', (_event, id: string, requestId: string, answer: PermissionAnswer) =>
    manager.answerPermission(id, requestId, answer)
  );
  ipcMain.handle('chat:kill', (_event, id: string) => {
    team?.queue.stop(id);
    team?.service.onClosed(id);
    manager.kill(id);
  });
  ipcMain.handle('chat:getModels', (_event, cliKind: ChatCliKind) => manager.getModels(cliKind));
  ipcMain.handle('chat:getCommands', (_event, cliKind: ChatCliKind, cwd: string) =>
    manager.getCommands(cliKind, cwd)
  );
  ipcMain.handle(
    'chat:getHistory',
    (_event, opts: { id: string; cliKind: ChatCliKind; cwd: string }) =>
      manager.getHistory(opts.id, opts.cliKind, opts.cwd)
  );

  return { abort, transcript: (id) => manager.transcript(id), dispose: () => manager.killAll() };
}
