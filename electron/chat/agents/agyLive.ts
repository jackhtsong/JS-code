import type { AgentTurnOptions, ChatEvent, LiveIo, LiveTurn } from '../types';
import { inputPath } from '../workerPath';
import { editPreview } from './editPreview';
import { RpcClient } from './rpc';

type Json = Record<string, unknown>;

interface PermissionOption {
  optionId: string;
  kind: string;
}

function toolText(update: Json): string {
  if (!Array.isArray(update.content)) return '';
  return update.content
    .map((c: { content?: { text?: unknown } } | null) => (typeof c?.content?.text === 'string' ? c.content.text : ''))
    .filter(Boolean)
    .join('\n');
}

function describe(call: Json): { title: string; detail: string; key: string } {
  const name = String(call.name ?? call.title ?? 'a tool');
  const args = (call.args ?? call.rawInput ?? {}) as Json;
  if (typeof args.CommandLine === 'string') {
    const cwd = typeof args.Cwd === 'string' ? args.Cwd : '';
    return {
      title: 'Run this command?',
      detail: cwd ? `${args.CommandLine}\n\nin ${cwd}` : args.CommandLine,
      key: JSON.stringify(['command', args.CommandLine, cwd]),
    };
  }
  const file = inputPath(args);
  if (call.kind === 'edit' && file) {
    const diffs = Array.isArray(call.content) ? (call.content as (Json | null)[]) : [];
    const diff = diffs.find((c) => c?.type === 'diff');
    return {
      title: 'Edit this file?',
      detail: editPreview(file, diff?.oldText, diff?.newText),
      key: JSON.stringify(['edit', file]),
    };
  }
  if (call.kind === 'read' && file) return { title: 'Read this file?', detail: file, key: JSON.stringify(['read', file]) };
  return { title: `Use ${name}?`, detail: JSON.stringify(args, null, 2), key: JSON.stringify([name, args]) };
}

/** One message over `agy acp` (Agent Client Protocol). `agy -p` denies whatever it would have to ask. */
export function agyLiveTurn(
  opts: AgentTurnOptions,
  io: LiveIo,
  id: string,
  summarizeInput: (input: unknown) => string
): LiveTurn {
  const rpc = new RpcClient(io.send);
  const asked = new Map<string, { rpcId: string | number; options: PermissionOption[] }>();
  /** Filled by the answers to our requests, which `parse` then returns. */
  let events: ChatEvent[] = [];
  let sessionId = opts.sessionId;
  let prompted = false;
  /** agy calls `invoke_subagent` done at once and says no more about the subagent. */
  const subagents = new Set<string>();

  const finish = (error?: string) => {
    // It answers the prompt only after its subagents have, so this is when they are known to be done.
    for (const toolId of subagents) events.push({ id, type: 'background_task', toolId, running: false });
    subagents.clear();
    if (error) events.push({ id, type: 'error', message: error });
    events.push({ id, type: 'turn_done' });
    io.end();
  };
  const request = (method: string, params: object, onResult: (result: Json) => void) =>
    rpc.request(method, params, onResult, finish);

  const prompt = () => {
    prompted = true;
    request('session/prompt', { sessionId, prompt: [{ type: 'text', text: opts.prompt }] }, () => finish());
  };
  /** In order, as the effort on offer depends on the model. */
  const configure = (steps: [method: string, params: object][]) => {
    const [step, ...rest] = steps;
    if (!step) return prompt();
    request(step[0], { sessionId, ...step[1] }, () => configure(rest));
  };

  const open = () => {
    const folder = { cwd: opts.cwd, mcpServers: [], additionalDirectories: opts.extraDirs ?? [] };
    const onOpen = (result: Json) => {
      if (typeof result.sessionId === 'string') sessionId = result.sessionId;
      if (!sessionId) return finish('agy did not start a conversation.');
      events.push({ id, type: 'session', sessionId });
      configure([
        ['session/set_mode', { modeId: opts.mode === 'ask' ? 'default' : opts.mode }],
        ...(opts.model ? [['session/set_model', { modelId: opts.model }] as [string, object]] : []),
        ...(opts.effort
          ? [['session/set_config_option', { configId: 'thought_level', value: opts.effort }] as [string, object]]
          : []),
      ]);
    };
    if (sessionId) request('session/resume', { sessionId, ...folder }, onOpen);
    else request('session/new', folder, onOpen);
  };

  const onUpdate = (update: Json) => {
    const text = (update.content as { text?: unknown } | undefined)?.text;
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        if (typeof text === 'string' && text) events.push({ id, type: 'assistant_delta', text });
        break;
      case 'agent_thought_chunk':
        if (typeof text === 'string' && text) events.push({ id, type: 'thinking_delta', text });
        break;
      case 'tool_call':
        if (update.name === 'invoke_subagent') subagents.add(String(update.toolCallId));
        events.push({
          id,
          type: 'tool_use',
          toolId: String(update.toolCallId),
          name: String(update.name ?? update.title ?? 'tool'),
          inputSummary: summarizeInput(update.args ?? update.rawInput),
        });
        break;
      case 'tool_call_update':
        if (update.status === 'completed' || update.status === 'failed') {
          events.push({
            id,
            type: 'tool_result',
            toolId: String(update.toolCallId),
            ok: update.status === 'completed',
            outputSummary: toolText(update).slice(0, 400),
          });
          const toolId = String(update.toolCallId);
          if (subagents.has(toolId)) {
            if (update.status === 'completed') events.push({ id, type: 'background_task', toolId, running: true });
            else subagents.delete(toolId);
          }
        }
        break;
      case 'usage_update': {
        const model = `agy:${opts.model ?? ''}`;
        if (typeof update.size === 'number' && update.size > 0) {
          events.push({ id, type: 'context_windows', windows: { [model]: update.size } });
        }
        if (typeof update.used === 'number' && update.used > 0) {
          events.push({ id, type: 'context', used: update.used, model });
        }
        break;
      }
    }
  };

  const answer = (requestId: string, allow: boolean) => {
    const open = asked.get(requestId);
    if (!open) return;
    asked.delete(requestId);
    const option = open.options.find((o) => o.kind === (allow ? 'allow_once' : 'reject_once'));
    rpc.respond(open.rpcId, {
      outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' },
    });
  };

  return {
    start() {
      request('initialize', { protocolVersion: 1, clientCapabilities: {} }, open);
    },
    parse(line) {
      events = [];
      const msg = rpc.receive(line);
      if (msg?.method === 'session/request_permission' && msg.id != null) {
        const requestId = String(msg.id);
        const options = Array.isArray(msg.params?.options) ? (msg.params.options as PermissionOption[]) : [];
        asked.set(requestId, { rpcId: msg.id, options });
        const { title, detail, key } = describe((msg.params?.toolCall ?? {}) as Json);
        events.push({ id, type: 'permission_request', requestId, title, detail, rememberKey: key });
      } else if (msg?.id != null) {
        rpc.refuse(msg.id, 'Not supported by JS Code');
      } else if (msg?.method === 'session/update' && prompted) {
        onUpdate((msg.params?.update ?? {}) as Json);
      }
      return events;
    },
    answer,
    stop() {
      for (const requestId of [...asked.keys()]) answer(requestId, false);
      if (sessionId) rpc.notify('session/cancel', { sessionId });
      io.end();
    },
  };
}
