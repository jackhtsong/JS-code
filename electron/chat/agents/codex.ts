import { AgentChatAdapter, AgentTurnOptions, ChatEvent, CliModelCatalog } from '../types';

function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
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
    { id: 'full-auto', label: 'Auto' },
    { id: 'read-only', label: 'Plan' },
  ],
  defaultModel: '',
  defaultEffort: '',
  defaultMode: 'workspace-write',
};

export const codexAdapter: AgentChatAdapter = {
  kind: 'codex',

  async getModels(): Promise<CliModelCatalog> {
    return CODEX_CATALOG;
  },

  buildCommand(opts: AgentTurnOptions): { command: string } {
    const parts = ['codex', 'exec', '--json'];
    if (opts.model) parts.push('--model', shQuote(opts.model));
    if (opts.effort) parts.push('-c', shQuote(`model_reasoning_effort=${opts.effort}`));
    if (opts.mode === 'full-auto') {
      parts.push('--full-auto');
    } else if (opts.mode) {
      parts.push('-s', shQuote(opts.mode));
    }
    for (const dir of opts.extraDirs ?? []) {
      parts.push('--add-dir', shQuote(dir));
    }
    // `resume` rejects -s and --add-dir, so it comes after the options of `exec`.
    if (opts.sessionId) parts.push('resume', shQuote(opts.sessionId));
    // After `--`, a prompt that starts with a dash is not read as an option.
    parts.push('--', shQuote(opts.prompt));
    return { command: parts.join(' ') };
  },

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

    if (msg.type === 'item.started' && msg.item && typeof msg.item === 'object') {
      const item = msg.item as Record<string, unknown>;
      if (item.type === 'command_execution' && typeof item.command === 'string') {
        events.push({
          id,
          type: 'tool_use',
          toolId: typeof item.id === 'string' ? item.id : `cmd-${Date.now()}`,
          name: 'Shell',
          inputSummary: item.command.slice(0, 140),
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
        const paths = item.changes
          .map((c) => (c && typeof c === 'object' ? String((c as { path?: unknown }).path ?? '') : ''))
          .filter(Boolean)
          .join(', ');
        events.push({
          id,
          type: 'tool_use',
          toolId: typeof item.id === 'string' ? item.id : `file-${Date.now()}`,
          name: 'Edit',
          inputSummary: paths.slice(0, 140),
        });
      }
      return events;
    }

    if (msg.type === 'turn.completed') {
      const usage = msg.usage as { input_tokens?: number; output_tokens?: number } | undefined;
      events.push({
        id,
        type: 'turn_done',
        usage: usage
          ? { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens }
          : undefined,
      });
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
