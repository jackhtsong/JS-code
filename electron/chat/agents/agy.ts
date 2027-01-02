import { inputPath } from '../workerPath';
import { execFile } from 'child_process';
import { agyContext } from '../context';
import { agyLiveTurn } from './agyLive';
import { AgentChatAdapter, AgentTurnOptions, ChatEvent, CliModelCatalog, CliModelOption } from '../types';

function workerFields(parent: unknown, input: unknown) {
  if (typeof parent !== 'string' || !parent) return {};
  const path = inputPath(input);
  return { parentToolId: parent, ...(path ? { path } : {}) };
}

function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function summarizeInput(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const obj = input as Record<string, unknown>;
  for (const key of [
    'Path',
    'AbsolutePath',
    'TargetFile',
    'DirectoryPath',
    'SearchPath',
    'path',
    'file_path',
    'CommandLine',
    'command',
    'Pattern',
    'pattern',
    'Query',
    'query',
    'Url',
    'url',
    'Role',
  ]) {
    if (typeof obj[key] === 'string' && obj[key]) return String(obj[key]).slice(0, 140);
  }
  const raw = JSON.stringify(obj);
  return raw.length > 120 ? `${raw.slice(0, 117)}...` : raw;
}

const FALLBACK_MODELS: CliModelOption[] = [
  { id: '', label: 'Default' },
  { id: 'gemini-4-neon-high', label: 'Gemini Neon (High)' },
  { id: 'gemini-4-neon-medium', label: 'Gemini Neon (Medium)' },
  { id: 'gemini-4-carbon-high', label: 'Gemini Carbon (High)' },
  { id: 'gemini-4-carbon-medium', label: 'Gemini Carbon (Medium)' },
  { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
  { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
];

const AGY_EFFORTS: CliModelOption[] = [
  { id: '', label: 'Default' },
  { id: 'none', label: 'None' },
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'XHigh' },
  { id: 'max', label: 'Max' },
];

const AGY_MODES: CliModelOption[] = [
  { id: 'accept-edits', label: 'Accept Edits' },
  { id: 'ask', label: 'Ask' },
  { id: 'auto', label: 'Auto' },
  { id: 'plan', label: 'Plan' },
];

let cachedModels: CliModelOption[] | null = null;

function discoverAgyModels(): Promise<CliModelOption[]> {
  if (cachedModels) return Promise.resolve(cachedModels);
  return new Promise((resolve) => {
    const shell = process.env.SHELL || '/bin/zsh';
    const args = process.platform === 'win32' ? ['-NoLogo', '-Command', 'agy models'] : ['-l', '-c', 'agy models'];
    execFile(shell, args, { timeout: 15000 }, (err, stdout) => {
      if (err || !stdout) {
        resolve(FALLBACK_MODELS);
        return;
      }
      const parsed: CliModelOption[] = [{ id: '', label: 'Default' }];
      const seen = new Set<string>(['']);
      for (const rawLine of stdout.split('\n')) {
        // agy writes a carriage-return spinner before the first model row on the same line.
        const afterCr = rawLine.slice(rawLine.lastIndexOf('\r') + 1);
        const line = afterCr.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim();
        if (!line || /^fetching\b/i.test(line) || /^model\b/i.test(line) || /^[-=]+$/.test(line)) continue;
        const parts = line.split(/\s{2,}/);
        const id = parts[0]?.replace(/^[*•▸❯]\s*/, '').trim();
        if (!id || seen.has(id) || id.includes(' ')) continue;
        seen.add(id);
        parsed.push({ id, label: parts[1]?.trim() || id });
      }
      if (parsed.length > 1) cachedModels = parsed;
      resolve(cachedModels ?? FALLBACK_MODELS);
    });
  });
}

export const agyAdapter: AgentChatAdapter = {
  kind: 'agy',
  // Auto asks too, before what can't be undone.
  askModes: ['accept-edits', 'ask', 'auto'],

  async getModels(): Promise<CliModelCatalog> {
    const models = await discoverAgyModels();
    return {
      models,
      efforts: AGY_EFFORTS,
      modes: AGY_MODES,
      defaultModel: '',
      defaultEffort: '',
      defaultMode: 'accept-edits',
    };
  },

  buildCommand(opts: AgentTurnOptions): { command: string } {
    if (opts.live) return { command: 'agy acp' };
    const prompt =
      opts.systemPrompt && !opts.sessionId
        ? `<instructions>\n${opts.systemPrompt}\n</instructions>\n\n${opts.prompt}`
        : opts.prompt;
    const parts = [
      'agy',
      '-p',
      shQuote(prompt),
      '--output-format',
      'stream-json',
    ];
    if (opts.model) parts.push('--model', shQuote(opts.model));
    if (opts.effort) parts.push('--effort', shQuote(opts.effort));
    if (opts.mode) parts.push('--mode', shQuote(opts.mode));
    if (opts.sessionId) parts.push('--resume', shQuote(opts.sessionId));
    if (opts.mcp?.agySettingsPath) parts.push('--settings', shQuote(opts.mcp.agySettingsPath));
    for (const dir of opts.extraDirs ?? []) {
      parts.push('--add-dir', shQuote(dir));
    }
    return { command: parts.join(' ') };
  },

  liveTurn: (opts, io, id) => agyLiveTurn(opts, io, id, summarizeInput),

  parseLine(line: string, id: string): ChatEvent[] {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return [];
    }
    if (!msg) return [];
    const events: ChatEvent[] = [];

    const sessionId =
      (typeof msg.session_id === 'string' && msg.session_id) ||
      (typeof msg.conversation_id === 'string' && msg.conversation_id) ||
      (typeof msg.conversationId === 'string' && msg.conversationId) ||
      null;
    if (sessionId) {
      events.push({ id, type: 'session', sessionId });
    }

    // agy native stream-json schema: { event: "init" | "step_update" | "result", ... }
    if (msg.event === 'step_update' && msg.step_update && typeof msg.step_update === 'object') {
      const su = msg.step_update as Record<string, unknown>;
      if (typeof su.conversation_id === 'string' && su.conversation_id && !sessionId) {
        events.push({ id, type: 'session', sessionId: su.conversation_id });
      }
      const thinkingChunk =
        (typeof su.thinking_delta === 'string' && su.thinking_delta) ||
        (typeof su.thought_delta === 'string' && su.thought_delta) ||
        (typeof su.thinking === 'string' && su.thinking) ||
        (typeof su.thought === 'string' && su.thought) ||
        ((su.step_type === 'thinking' || su.step_type === 'thought') &&
        typeof su.text_delta === 'string'
          ? su.text_delta
          : '');
      if (thinkingChunk) {
        events.push({ id, type: 'thinking_delta', text: thinkingChunk });
      }
      if (
        typeof su.text_delta === 'string' &&
        su.text_delta &&
        su.step_type !== 'thinking' &&
        su.step_type !== 'thought'
      ) {
        events.push({ id, type: 'assistant_delta', text: su.text_delta });
      }
      const used = agyContext(su.usage as Record<string, unknown> | undefined);
      if (used) events.push({ id, type: 'context', used });
      const stepType = typeof su.step_type === 'string' ? su.step_type : '';
      const stepState = typeof su.state === 'string' ? su.state : '';
      if (
        stepType &&
        stepType !== 'user_input' &&
        stepType !== 'agent_response' &&
        stepType !== 'error_message' &&
        stepType !== 'system_message' &&
        stepType !== 'thinking' &&
        stepType !== 'thought'
      ) {
        const toolInfo =
          su.tool_info && typeof su.tool_info === 'object'
            ? (su.tool_info as Record<string, unknown>)
            : undefined;
        const parent = su.parent_tool_use_id ?? msg.parent_tool_use_id ??
          (su.parent_step_index != null ? `agy-step-${su.parent_step_index}` : undefined);
        const toolId = `${parent ? parent + ':' : ''}agy-step-${String(su.step_index ?? Date.now())}`;
        const input = su.input ?? su.tool_input ?? toolInfo?.parameters ?? toolInfo?.args;
        const name =
          (typeof su.tool_name === 'string' && su.tool_name) ||
          (typeof toolInfo?.name === 'string' && toolInfo.name) ||
          stepType;
        if (stepState === 'ACTIVE' || stepState === 'RUNNING') {
          events.push({
            id,
            type: 'tool_use',
            toolId,
            name,
            inputSummary: summarizeInput(input),
            ...workerFields(parent, input),
          });
        } else if (stepState === 'DONE' || stepState === 'ERROR' || stepState === 'FAILED') {
          const out =
            (typeof su.output === 'string' && su.output) ||
            (typeof toolInfo?.output === 'string' && toolInfo.output) ||
            '';
          const err =
            (typeof su.error === 'string' && su.error) ||
            (typeof toolInfo?.error === 'string' && toolInfo.error) ||
            '';
          events.push({
            id,
            type: 'tool_result',
            toolId,
            ok: stepState === 'DONE',
            outputSummary: (out || err).slice(0, 400),
          });
        }
      }
      return events;
    }

    if (msg.event === 'result' && msg.result && typeof msg.result === 'object') {
      const res = msg.result as Record<string, unknown>;
      if (typeof res.conversation_id === 'string' && res.conversation_id && !sessionId) {
        events.push({ id, type: 'session', sessionId: res.conversation_id });
      }
      if (res.status === 'ERROR' || res.status === 'FAILED') {
        const errText =
          (typeof res.error === 'string' && res.error) ||
          (typeof res.response === 'string' && res.response) ||
          'agy turn failed';
        events.push({ id, type: 'error', message: errText });
      }
      events.push({ id, type: 'turn_done' });
      return events;
    }

    if (msg.event === 'init') {
      return events;
    }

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

    // Handle direct delta or text events
    if ((msg.type === 'text' || msg.type === 'assistant_delta') && typeof msg.text === 'string') {
      events.push({ id, type: 'assistant_delta', text: msg.text });
      return events;
    }
    if ((msg.type === 'thinking' || msg.type === 'thought') && typeof msg.text === 'string') {
      events.push({ id, type: 'thinking_delta', text: msg.text });
      return events;
    }

    if (msg.type === 'assistant' && msg.message && typeof msg.message === 'object') {
      const content = (msg.message as { content?: unknown }).content;
      if (typeof content === 'string' && content) {
        events.push({ id, type: 'assistant_delta', text: content });
      } else if (Array.isArray(content)) {
        for (const block of content) {
          if (!block || typeof block !== 'object') continue;
          const b = block as Record<string, unknown>;
          if (b.type === 'text' && typeof b.text === 'string') {
            events.push({ id, type: 'assistant_delta', text: b.text });
          } else if (b.type === 'thinking' && typeof b.thinking === 'string') {
            events.push({ id, type: 'thinking_delta', text: b.thinking });
          } else if (b.type === 'tool_use' && typeof b.name === 'string') {
            events.push({
              id,
              type: 'tool_use',
              toolId: typeof b.id === 'string' ? b.id : `${b.name}-${Date.now()}`,
              name: b.name,
              inputSummary: summarizeInput(b.input),
              ...workerFields(b.parent_tool_use_id ?? msg.parent_tool_use_id, b.input),
            });
          }
        }
      }
      return events;
    }

    if (msg.type === 'tool_use' && typeof msg.name === 'string') {
      events.push({
        id,
        type: 'tool_use',
        toolId: typeof msg.id === 'string' ? msg.id : `${msg.name}-${Date.now()}`,
        name: msg.name,
        inputSummary: summarizeInput(msg.input),
        ...workerFields(msg.parent_tool_use_id, msg.input),
      });
      return events;
    }

    if (msg.type === 'tool_result' && typeof msg.tool_use_id === 'string') {
      events.push({
        id,
        type: 'tool_result',
        toolId: msg.tool_use_id,
        ok: !msg.is_error,
        outputSummary: typeof msg.content === 'string' ? msg.content.slice(0, 400) : '',
      });
      return events;
    }

    if (msg.type === 'result') {
      if (msg.is_error && typeof msg.result === 'string') {
        events.push({ id, type: 'error', message: msg.result });
      }
      events.push({ id, type: 'turn_done' });
    }

    return events;
  },
};
