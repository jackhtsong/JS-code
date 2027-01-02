import type { AgentTurnOptions, ChatEvent, LiveIo, LiveTurn } from '../types';
import { editPreview } from './editPreview';

type Input = Record<string, unknown>;

/** Claude reports the end of a background subagent and then usually goes on, which may need permission again. */
const FOLLOW_UP_MS = 15_000;

const FILE_TOOLS = /^(Edit|MultiEdit|Write|NotebookEdit)$/;

function describe(tool: string, input: Input): { title: string; detail: string; key: string } {
  const text = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : '');
  const file = text('file_path') || text('notebook_path');
  if (tool === 'Bash') {
    // What the command does not say itself is shown too, as it changes what is allowed.
    const unsandboxed = input.dangerouslyDisableSandbox === true;
    return {
      title: unsandboxed ? 'Run this command outside the sandbox?' : 'Run this command?',
      detail: text('command'),
      key: JSON.stringify([tool, text('command'), unsandboxed]),
    };
  }
  if (FILE_TOOLS.test(tool) && file) {
    const after = input.new_string ?? input.content ?? input.new_source;
    return {
      title: 'Edit this file?',
      detail: editPreview(file, input.old_string, after),
      key: JSON.stringify(['edit', file]),
    };
  }
  if (tool === 'Read' && file) return { title: 'Read this file?', detail: file, key: JSON.stringify([tool, file]) };
  if (tool === 'WebFetch') return { title: 'Open this page?', detail: text('url'), key: JSON.stringify([tool, text('url')]) };
  if (tool === 'ExitPlanMode') return { title: 'Start on this plan?', detail: text('plan'), key: '' };
  const name = tool.replace(/^mcp__(.+?)__/, '$1: ');
  const args = JSON.stringify(input, null, 2);
  return { title: `Use ${name}?`, detail: args === '{}' ? '' : args, key: JSON.stringify([tool, input]) };
}

/** `claude -p` with its input kept open, over which it asks for permission (`--permission-prompt-tool stdio`). */
export function claudeLiveTurn(
  opts: AgentTurnOptions,
  io: LiveIo,
  id: string,
  parseLine: (line: string, id: string) => ChatEvent[]
): LiveTurn {
  const inputs = new Map<string, Input>();
  const background = new Set<string>();
  let replied = false;
  let timer: NodeJS.Timeout | undefined;

  const reply = (requestId: string, response: object) =>
    io.send({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });

  const onControl = (msg: Input): ChatEvent[] => {
    const requestId = String(msg.request_id);
    if (msg.type === 'control_cancel_request') {
      return inputs.delete(requestId) ? [{ id, type: 'permission_resolved', requestId }] : [];
    }
    const request = msg.request as Input | undefined;
    if (request?.subtype !== 'can_use_tool' || typeof request.tool_name !== 'string') {
      io.send({
        type: 'control_response',
        response: { subtype: 'error', request_id: requestId, error: 'Not supported by JS Code' },
      });
      return [];
    }
    const input = (request.input ?? {}) as Input;
    inputs.set(requestId, input);
    const { title, detail, key } = describe(request.tool_name, input);
    return [{ id, type: 'permission_request', requestId, title, detail, ...(key ? { rememberKey: key } : {}) }];
  };

  return {
    start() {
      io.send({ type: 'user', message: { role: 'user', content: opts.prompt } });
    },
    parse(line) {
      if (line.includes('"control_')) {
        let msg: Input | null = null;
        try {
          msg = JSON.parse(line) as Input | null;
        } catch {
          return [];
        }
        if (msg?.type === 'control_request' || msg?.type === 'control_cancel_request') return onControl(msg);
      }
      const events = parseLine(line, id);
      for (const ev of events) {
        if (ev.type === 'background_task') {
          if (ev.running) background.add(ev.toolId);
          else background.delete(ev.toolId);
          if (replied && background.size === 0) {
            clearTimeout(timer);
            timer = setTimeout(io.end, FOLLOW_UP_MS);
          }
        } else if (ev.type === 'turn_done') {
          replied = true;
          // Claude exits once its input is closed and its background work is done.
          if (background.size === 0) io.end();
        } else if (ev.type === 'assistant_delta' || ev.type === 'thinking_delta' || ev.type === 'tool_use') {
          clearTimeout(timer);
        }
      }
      return events;
    },
    answer(requestId, allow) {
      const input = inputs.get(requestId);
      if (!input) return;
      inputs.delete(requestId);
      reply(
        requestId,
        allow
          ? { behavior: 'allow', updatedInput: input }
          : { behavior: 'deny', message: 'The user denied this. Do not try to do it another way.' }
      );
    },
    closed: () => clearTimeout(timer),
  };
}
