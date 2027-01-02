import { inputPath } from '../workerPath';
import { claudeContext, claudeWindows } from '../context';
import { claudeLiveTurn } from './claudeLive';
import { AgentChatAdapter, AgentTurnOptions, ChatEvent, CliModelCatalog } from '../types';

function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function summarizeInput(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const obj = input as Record<string, unknown>;
  for (const key of ['file_path', 'notebook_path', 'path', 'command', 'pattern', 'query', 'url']) {
    if (typeof obj[key] === 'string' && obj[key]) return String(obj[key]).slice(0, 140);
  }
  const raw = JSON.stringify(obj);
  return raw.length > 120 ? `${raw.slice(0, 117)}...` : raw;
}

function describeSubagent(input: unknown): string {
  const description = (input as { description?: unknown } | null | undefined)?.description;
  return typeof description === 'string' && description ? description.slice(0, 140) : summarizeInput(input);
}

function summarizeOutput(content: unknown): string {
  if (typeof content === 'string') return content.slice(0, 400);
  if (Array.isArray(content)) {
    const texts = content
      .map((item) => (item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string'
        ? (item as { text: string }).text
        : ''))
      .filter(Boolean);
    return texts.join('\n').slice(0, 400);
  }
  return '';
}

const CLAUDE_CATALOG: CliModelCatalog = {
  models: [
    { id: '', label: 'Default' },
    { id: 'sonnet', label: 'Sonnet' },
    { id: 'opus', label: 'Opus' },
    { id: 'haiku', label: 'Haiku' },
  ],
  efforts: [
    { id: '', label: 'Default' },
    { id: 'low', label: 'Low' },
    { id: 'medium', label: 'Medium' },
    { id: 'high', label: 'High' },
    { id: 'max', label: 'Max' },
  ],
  modes: [
    { id: 'acceptEdits', label: 'Accept Edits' },
    { id: 'auto', label: 'Auto' },
    { id: 'default', label: 'Ask' },
    { id: 'plan', label: 'Plan' },
  ],
  defaultModel: '',
  defaultEffort: '',
  defaultMode: 'acceptEdits',
};

export const claudeAdapter: AgentChatAdapter = {
  kind: 'claude',
  askModes: ['acceptEdits', 'auto', 'default'],

  async getModels(): Promise<CliModelCatalog> {
    return CLAUDE_CATALOG;
  },

  buildCommand(opts: AgentTurnOptions): { command: string } {
    const parts = [
      'claude',
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
    ];
    if (opts.live) {
      parts.push('--input-format', 'stream-json', '--permission-prompt-tool', 'stdio');
      // Its questions come the same way, but the chat can only answer yes or no.
      parts.push('--disallowedTools', 'AskUserQuestion');
    }
    if (opts.model) parts.push('--model', shQuote(opts.model));
    if (opts.effort) parts.push('--effort', shQuote(opts.effort));
    if (opts.mode) parts.push('--permission-mode', shQuote(opts.mode));
    if (opts.sessionId) parts.push('--resume', shQuote(opts.sessionId));
    if (opts.mcp?.claudeConfigPath) {
      // Plan mode refuses MCP tools. Instead the overseer may use its own tools without being asked,
      // has no edit tools, and everything else that would ask is denied, as nobody can answer.
      parts.push('--mcp-config', shQuote(opts.mcp.claudeConfigPath));
      parts.push('--allowedTools', 'mcp__jscode');
      if (!opts.mcp.canEdit) parts.push('--disallowedTools', 'Edit,Write,NotebookEdit');
    }
    if (opts.systemPrompt) parts.push('--append-system-prompt', shQuote(opts.systemPrompt));
    for (const dir of opts.extraDirs ?? []) {
      parts.push('--add-dir', shQuote(dir));
    }
    if (opts.live) return { command: parts.join(' ') };
    // After `--`, a prompt that starts with a dash is not read as an option.
    parts.push('--', shQuote(opts.prompt));
    return { command: parts.join(' ') };
  },

  liveTurn: (opts, io, id) => claudeLiveTurn(opts, io, id, claudeAdapter.parseLine),

  parseLine(line: string, id: string): ChatEvent[] {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return [];
    }
    if (!msg) return [];
    const events: ChatEvent[] = [];

    if (typeof msg.session_id === 'string' && msg.session_id) {
      events.push({ id, type: 'session', sessionId: msg.session_id });
    }

    if (msg.type === 'system' && msg.subtype === 'init' && Array.isArray(msg.slash_commands)) {
      events.push({
        id,
        type: 'commands',
        names: msg.slash_commands.filter((c): c is string => typeof c === 'string'),
      });
      return events;
    }

    if (msg.type === 'system' && typeof msg.tool_use_id === 'string') {
      if (msg.subtype === 'task_started' && msg.is_backgrounded === true) {
        events.push({ id, type: 'background_task', toolId: msg.tool_use_id, running: true });
      } else if (msg.subtype === 'task_notification') {
        events.push({ id, type: 'background_task', toolId: msg.tool_use_id, running: false });
      }
      return events;
    }

    // Streaming delta events (--include-partial-messages)
    if (msg.type === 'stream_event' && msg.event && typeof msg.event === 'object') {
      const ev = msg.event as Record<string, unknown>;
      if (ev.type === 'content_block_delta' && ev.delta && typeof ev.delta === 'object') {
        const delta = ev.delta as Record<string, unknown>;
        if (delta.type === 'text_delta' && typeof delta.text === 'string') {
          events.push({ id, type: 'assistant_delta', text: delta.text });
        } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
          events.push({ id, type: 'thinking_delta', text: delta.thinking });
        }
      }
      return events;
    }

    // Full assistant message blocks (tool calls, or fallback text when partial deltas didn't fire)
    if (msg.type === 'assistant' && msg.message && typeof msg.message === 'object') {
      const { content, usage, model } = msg.message as { content?: unknown; usage?: unknown; model?: unknown };
      const parentToolId = typeof msg.parent_tool_use_id === 'string' ? msg.parent_tool_use_id : undefined;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (!block || typeof block !== 'object') continue;
          const b = block as Record<string, unknown>;
          if (b.type === 'tool_use' && typeof b.name === 'string') {
            const path = parentToolId && inputPath(b.input);
            events.push({
              id,
              type: 'tool_use',
              toolId: typeof b.id === 'string' ? b.id : `${b.name}-${Date.now()}`,
              name: b.name,
              inputSummary:
                b.name === 'Agent' || b.name === 'Task' ? describeSubagent(b.input) : summarizeInput(b.input),
              ...(parentToolId ? { parentToolId } : {}),
              ...(path ? { path } : {}),
            });
          }
        }
      }
      // A subagent fills a window of its own.
      const used = parentToolId ? 0 : claudeContext(usage as Record<string, unknown> | undefined);
      if (used) events.push({ id, type: 'context', used, ...(typeof model === 'string' ? { model } : {}) });
      return events;
    }

    if (msg.type === 'user' && msg.message && typeof msg.message === 'object') {
      const content = (msg.message as { content?: unknown }).content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (!block || typeof block !== 'object') continue;
          const b = block as Record<string, unknown>;
          if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
            events.push({
              id,
              type: 'tool_result',
              toolId: b.tool_use_id,
              ok: !b.is_error,
              outputSummary: summarizeOutput(b.content),
            });
          }
        }
      }
      return events;
    }

    if (msg.type === 'result') {
      if (msg.is_error && typeof msg.result === 'string') {
        events.push({ id, type: 'error', message: msg.result });
      }
      const windows = claudeWindows(msg.modelUsage);
      if (Object.keys(windows).length > 0) events.push({ id, type: 'context_windows', windows });
      events.push({ id, type: 'turn_done' });
    }

    return events;
  },
};
