import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describeAgent } from '../src/modules/agents/agentStates.ts';
import { runningSubagents } from '../src/modules/chat/subagents.ts';
import { dotsOnRow, subagentDots } from '../src/modules/sidebar/subagentDots.ts';

const require = createRequire(import.meta.url);
const { codexAdapter } = require('../dist-electron/chat/agents/codex.js');
const { AgentChats } = require('../dist-electron/agentChats.js');
const pane = { id: 'p', cliKind: 'codex', status: 'running', cwd: '/repo', color: 'blue' };

function check(session, names, folder = '/repo') {
  assert.deepEqual(describeAgent(session).subagents.map(a => a.name), names);
  const dots = subagentDots([session], ['/repo']);
  assert.deepEqual(dotsOnRow(dots, folder, null).map(d => d.name), names);
  assert.ok(dots.every(d => d.color === pane.color));
}

test('Codex chat workers stay visible across wait calls and disappear independently', () => {
  const tools = new Map();
  const chat = () => ({ ...pane, viewMode: 'chat',
    chatTurn: { replying: true, subagents: runningSubagents([...tools.values()]) } });
  function call(tool, receivers, states, prompt, status = 'completed') {
    const item = { type: 'collab_tool_call', tool, receiver_thread_ids: receivers,
      agents_states: states, prompt, status };
    for (const event of codexAdapter.parseLine(JSON.stringify({ type: 'item.completed', item }), 'p')) {
      const existing = tools.get(event.toolId);
      if (event.type === 'tool_use') tools.set(event.toolId, { ...existing, ...event });
      if (existing && event.type === 'tool_result') existing.done = true;
      if (existing && event.type === 'background_task') existing.background = event.running;
    }
  }
  call('spawn_agent', ['a'], { a: { status: 'pending_init' } }, 'Review');
  call('spawn_agent', ['b'], {}, 'Test');
  check(chat(), ['Review', 'Test']);
  call('wait', ['a', 'b'], {});
  check(chat(), ['Review', 'Test']);
  call('wait', ['a', 'b'], { a: { status: 'completed' }, b: { status: 'running' } });
  check(chat(), ['Test']);
  call('close_agent', ['b'], {});
  call('spawn_agent', ['c'], {}, 'Broken', 'failed');
  check(chat(), []);
});

test('Codex terminal hooks place dots on the worker folder and remove stopped workers', async t => {
  let state;
  const chats = new AgentChats((_, next) => { state = next; });
  await chats.launch('p', 'codex', '/repo', 'codex', 'codex', async () => true);
  t.after(() => chats.forget('p'));
  const terminal = () => ({ ...pane, viewMode: 'terminal', chatState: { ...state, askingSince: null } });
  const hook = (hook_event_name, fields = {}) => chats.onCodexHook('p', { hook_event_name, ...fields });
  const agent = { agent_id: 'worker', agent_type: 'reviewer' };
  hook('SubagentStart', agent);
  hook('SubagentStart', agent);
  check(terminal(), ['reviewer']);
  hook('PreToolUse', { ...agent, tool_name: 'Read', tool_input: { file_path: '/repo/src/foo.ts' } });
  check(terminal(), ['reviewer'], '/repo/src');
  hook('SubagentStop', agent);
  check(terminal(), []);
  hook('SubagentStart', agent);
  hook('Interrupt');
  check(terminal(), []);
});
