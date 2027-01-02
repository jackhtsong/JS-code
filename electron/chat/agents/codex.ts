import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { codexLiveTurn } from './codexLive';
import { AgentChatAdapter, AgentTurnOptions, ChatEvent, CliModelCatalog, CliModelOption } from '../types';

function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

function fileChangePaths(changes: unknown): string {
  if (!Array.isArray(changes)) return '';
  return changes
    .map((c) => (c && typeof c === 'object' ? String((c as { path?: unknown }).path ?? '') : ''))
    .filter(Boolean)
    .join(', ');
}

function summarizeArgs(args: unknown): string {
  if (!args || typeof args !== 'object') return typeof args === 'string' ? args.slice(0, 140) : '';
  const obj = args as Record<string, unknown>;
  for (const key of ['file_path', 'path', 'command', 'pattern', 'query', 'url']) {
    if (typeof obj[key] === 'string' && obj[key]) return String(obj[key]).slice(0, 140);
  }
  const raw = JSON.stringify(obj);
  return raw.length > 120 ? `${raw.slice(0, 117)}...` : raw;
}

function mcpToolName(item: Record<string, unknown>): string {
  const server = typeof item.server === 'string' ? item.server : '';
  const tool = typeof item.tool === 'string' ? item.tool : '';
  if (server && tool) return `mcp__${server}__${tool}`;
  return tool || server || 'mcp';
}

// Each wait has a new call ID. The receiver thread identifies the same worker
// across spawn, waits and follow-ups, including waits for several workers.
function collabEvents(id: string, item: Record<string, unknown>): ChatEvent[] {
  const events: ChatEvent[] = [];
  const states = item.agents_states && typeof item.agents_states === 'object'
    ? item.agents_states as Record<string, { status?: string } | null> : {};
  const receivers = Array.isArray(item.receiver_thread_ids) ? item.receiver_thread_ids : [];
  const starts = item.tool === 'spawn_agent' || item.tool === 'followup_task' || item.tool === 'send_input';
  for (const thread of new Set([...receivers, ...Object.keys(states)])) {
    if (typeof thread !== 'string' || !thread || thread === item.sender_thread_id) continue;
    const toolId = 'codex-agent:' + thread;
    const status = states[thread]?.status;
    const stopped = (item.tool === 'close_agent' || item.tool === 'interrupt_agent') && item.status === 'completed';
    const running = status === 'pending_init' || status === 'running' ||
      (!status && starts && item.status === 'completed');
    if (running && !stopped) {
      if (starts && item.status !== 'failed') {
        const name = typeof item.prompt === 'string' ? item.prompt.trim().split('\n')[0].slice(0, 100) : '';
        events.push({ id, type: 'tool_use', toolId, name: 'spawn_agent', inputSummary: name || 'Codex worker' });
        events.push({ id, type: 'tool_result', toolId, ok: true, outputSummary: '' });
      }
      events.push({ id, type: 'background_task', toolId, running: true });
    } else if (stopped || status && ['completed', 'interrupted', 'errored', 'shutdown', 'not_found'].includes(status)) {
      events.push({ id, type: 'background_task', toolId, running: false });
    }
  }
  return events;
}

const CODEX_CATALOG: CliModelCatalog = {
  models: [
    { id: '', label: 'Default' },
    { id: 'gpt-5.4', label: 'GPT-5.4' },
    { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' },
    { id: 'gpt-5.2-codex', label: 'GPT-5.2 Codex' },
    { id: 'o4-mini', label: 'o4-mini' },
  ],
  efforts: [
    { id: '', label: 'Default' },
    { id: 'low', label: 'Low' },
    { id: 'medium', label: 'Medium' },
    { id: 'high', label: 'High' },
    { id: 'xhigh', label: 'XHigh' },
  ],
  modes: [
    { id: 'workspace-write', label: 'Accept Edits' },
    { id: 'ask', label: 'Ask' },
    { id: 'full-auto', label: 'Auto' },
    { id: 'read-only', label: 'Plan' },
  ],
  defaultModel: '',
  defaultEffort: '',
  defaultMode: 'workspace-write',
};

async function loadCachedCodexModels(): Promise<CliModelOption[] | null> {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const cachePath = path.join(codexHome, 'models_cache.json');
  try {
    const raw = JSON.parse(await fs.promises.readFile(cachePath, 'utf8')) as {
      models?: unknown;
    } | null;
    if (!raw || !Array.isArray(raw.models)) return null;

    const seen = new Set<string>();
    const models: CliModelOption[] = [];
    for (const entry of raw.models) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as {
        slug?: unknown;
        display_name?: unknown;
        visibility?: unknown;
      };
      if (item.visibility === 'hide') continue;
      const slug = typeof item.slug === 'string' ? item.slug.trim() : '';
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      const label =
        typeof item.display_name === 'string' && item.display_name.trim()
          ? item.display_name.trim()
          : slug;
      models.push({ id: slug, label });
    }

    if (models.length === 0) return null;
    return [{ id: '', label: 'Default' }, ...models];
  } catch {
    return null;
  }
}

export const codexAdapter: AgentChatAdapter = {
  kind: 'codex',
  askModes: ['ask', 'workspace-write'],

  async getModels(): Promise<CliModelCatalog> {
    const models = await loadCachedCodexModels();
    return models ? { ...CODEX_CATALOG, models } : CODEX_CATALOG;
  },

  buildCommand(opts: AgentTurnOptions): { command: string } {
    if (opts.live) return { command: 'codex app-server --listen stdio://' };
    const prompt =
      opts.systemPrompt && !opts.sessionId
        ? `<instructions>\n${opts.systemPrompt}\n</instructions>\n\n${opts.prompt}`
        : opts.prompt;
    const parts = ['codex', 'exec', '--json'];
    if (opts.model) parts.push('--model', shQuote(opts.model));
    if (opts.effort) parts.push('--effort', shQuote(opts.effort));
    if (opts.mode === 'full-auto') {
      parts.push('--approve-for-me');
    } else if (opts.mode) {
      parts.push('-s', shQuote(opts.mode));
    }
    // Codex refuses folders without Git, where edits can't be undone. Read-only makes none.
    if (opts.mode === 'read-only') parts.push('--skip-git-repo-check');
    if (opts.mcp?.url) {
      parts.push('-c', shQuote(`mcp_servers.jscode.url="${opts.mcp.url}"`));
      // `codex exec` cannot ask, so without this it cancels every call to the jscode tools.
      parts.push('-c', shQuote('mcp_servers.jscode.default_tools_approval_mode="approve"'));
    }
    for (const dir of opts.extraDirs ?? []) {
      parts.push('--add-dir', shQuote(dir));
    }
    // `resume` rejects -s and --add-dir, so it comes after the options of `exec`.
    if (opts.sessionId) parts.push('resume', shQuote(opts.sessionId));
    // After `--`, a prompt that starts with a dash is not read as an option.
    parts.push('--', shQuote(prompt));
    return { command: parts.join(' ') };
  },

  liveTurn: (opts, io, id) => codexLiveTurn(opts, io, id, codexAdapter.parseLine),

  parseLine(line: string, id: string): ChatEvent[] {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return [];
    }
    if (!msg) return [];
    const events: ChatEvent[] = [];

    if (msg.type === 'thread.started' && typeof msg.thread_id === 'string') {
      events.push({ id, type: 'session', sessionId: msg.thread_id });
      return events;
    }

    if ((msg.type === 'item.completed' || msg.type === 'item.updated') &&
        msg.item && typeof msg.item === 'object' && 'type' in msg.item && msg.item.type === 'collab_tool_call') {
      return collabEvents(id, msg.item);
    }

    if (msg.type === 'item.started' && msg.item && typeof msg.item === 'object') {
      const item = msg.item as Record<string, unknown>;
      const toolId = typeof item.id === 'string' ? item.id : `${String(item.type ?? 'tool')}-${Date.now()}`;
      if (item.type === 'command_execution' && typeof item.command === 'string') {
        events.push({
          id,
          type: 'tool_use',
          toolId,
          name: 'Shell',
          inputSummary: item.command.slice(0, 140),
        });
      } else if (item.type === 'file_change') {
        events.push({
          id,
          type: 'tool_use',
          toolId,
          name: 'Edit',
          inputSummary: fileChangePaths(item.changes).slice(0, 140),
        });
      } else if (item.type === 'mcp_tool_call') {
        events.push({
          id,
          type: 'tool_use',
          toolId,
          name: mcpToolName(item),
          inputSummary: summarizeArgs(item.arguments),
        });
      } else if (item.type === 'web_search') {
        events.push({
          id,
          type: 'tool_use',
          toolId,
          name: 'WebSearch',
          inputSummary: typeof item.query === 'string' ? item.query.slice(0, 140) : '',
        });
      } else if (item.type === 'todo_list') {
        events.push({
          id,
          type: 'tool_use',
          toolId,
          name: 'TodoWrite',
          inputSummary: '',
        });
      }
      return events;
    }

    if (msg.type === 'item.completed' && msg.item && typeof msg.item === 'object') {
      const item = msg.item as Record<string, unknown>;
      if (item.type === 'agent_message' && typeof item.text === 'string') {
        events.push({ id, type: 'assistant_delta', text: item.text });
      } else if (item.type === 'reasoning' && typeof item.text === 'string') {
        events.push({ id, type: 'thinking_delta', text: item.text });
      } else if (item.type === 'command_execution') {
        const toolId = typeof item.id === 'string' ? item.id : `cmd-${Date.now()}`;
        const exitCode = typeof item.exit_code === 'number' ? item.exit_code : 0;
        const output = typeof item.aggregated_output === 'string' ? item.aggregated_output : '';
        events.push({
          id,
          type: 'tool_result',
          toolId,
          ok: exitCode === 0,
          outputSummary: output.slice(0, 400),
        });
      } else if (item.type === 'file_change' && Array.isArray(item.changes)) {
        const toolId = typeof item.id === 'string' ? item.id : `file-${Date.now()}`;
        const paths = fileChangePaths(item.changes);
        events.push({
          id,
          type: 'tool_use',
          toolId,
          name: 'Edit',
          inputSummary: paths.slice(0, 140),
        });
        events.push({
          id,
          type: 'tool_result',
          toolId,
          ok: item.status !== 'failed',
          outputSummary: '',
        });
      } else if (item.type === 'mcp_tool_call') {
        const toolId = typeof item.id === 'string' ? item.id : `mcp-${Date.now()}`;
        const errObj = item.error as { message?: unknown } | string | undefined;
        const errMsg =
          typeof errObj === 'string'
            ? errObj
            : errObj && typeof errObj.message === 'string'
              ? errObj.message
              : '';
        const res = item.result;
        const out = typeof res === 'string' ? res : res !== undefined ? JSON.stringify(res) : '';
        events.push({
          id,
          type: 'tool_result',
          toolId,
          ok: item.status !== 'failed' && !errMsg,
          outputSummary: (errMsg || out).slice(0, 400),
        });
      } else if (item.type === 'web_search' || item.type === 'todo_list') {
        const toolId = typeof item.id === 'string' ? item.id : `${item.type}-${Date.now()}`;
        events.push({
          id,
          type: 'tool_result',
          toolId,
          ok: true,
          outputSummary: '',
        });
      }
      return events;
    }

    if (msg.type === 'turn.completed') {
      events.push({ id, type: 'turn_done' });
      return events;
    }

    if (msg.type === 'error' || msg.type === 'turn.failed') {
      const errMsg =
        (typeof msg.message === 'string' && msg.message) ||
        (msg.error && typeof (msg.error as { message?: unknown }).message === 'string'
          ? String((msg.error as { message: string }).message)
          : 'Codex turn failed');
      events.push({ id, type: 'error', message: errMsg });
    }

    return events;
  },
};
