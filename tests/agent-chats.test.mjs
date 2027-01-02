import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { AgentChats } = createRequire(import.meta.url)('../dist-electron/agentChats.js');

async function launch(cli) {
  const states = [];
  const chats = new AgentChats((_id, state) => states.push(state));
  await chats.launch('p', cli, '/repo', cli, cli, async () => true);
  return { chats, last: () => states.at(-1) };
}

test('claude reports the message it works on and its current step', async (t) => {
  const { chats, last } = await launch('claude');
  t.after(() => chats.forget('p'));
  chats.onHook('p', { hook_event_name: 'UserPromptSubmit', prompt: '\nfix login\nmore detail' });
  assert.equal(last().task, 'fix login');
  chats.onHook('p', { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/repo/a.ts' } });
  assert.deepEqual(last().step, { tool: 'Read', detail: '/repo/a.ts' });
  chats.onHook('p', { hook_event_name: 'UserPromptSubmit', prompt: 'now the tests' });
  assert.equal(last().task, 'now the tests');
  assert.equal(last().step, null);
});

test('agy reports its conversation title and tool hooks', async (t) => {
  const { chats, last } = await launch('agy');
  t.after(() => chats.forget('p'));
  chats.onAgyState('p', { agent_state: 'working', conversation_title: 'Fix login' });
  assert.equal(last().task, 'Fix login');
  assert.equal(last().idle, false);
  chats.onAgyHook('p', {
    hookEventName: 'PreToolUse',
    lastUserInput: 'Fix login',
    toolCall: { id: 't1', name: 'run_command', args: { CommandLine: 'npm test' } },
  });
  assert.deepEqual(last().step, { tool: 'run_command', detail: 'npm test' });
  chats.onAgyHook('p', { hookEventName: 'PostToolUse', toolCall: { id: 't1', name: 'run_command' } });
  assert.equal(last().step, null);
});

test('codex reports lifecycle hooks and enables hook trust automatically', async (t) => {
  const states = [];
  const chats = new AgentChats((_id, state) => states.push(state));
  const cmd = await chats.launch('p', 'codex', '/repo', 'codex --add-dir /x', 'codex', async () => true);
  t.after(() => chats.forget('p'));
  assert.equal(cmd, 'codex --dangerously-bypass-hook-trust --add-dir /x');
  chats.onCodexHook('p', { hook_event_name: 'SessionStart', session_id: '11111111-1111-1111-1111-111111111111' });
  assert.equal(states.at(-1).resumable, false);
  chats.onCodexHook('p', { hook_event_name: 'UserPromptSubmit', prompt: 'fix tests\nmore' });
  assert.equal(states.at(-1).task, 'fix tests');
  assert.equal(states.at(-1).idle, false);
  chats.onCodexHook('p', {
    hook_event_name: 'PreToolUse',
    tool_name: 'apply_patch',
    tool_input: { input: '*** Begin Patch\n*** Update File: src/app.ts\n@@' },
  });
  assert.deepEqual(states.at(-1).step, { tool: 'apply_patch', detail: 'src/app.ts' });
  chats.onCodexHook('p', { hook_event_name: 'PostToolUse', tool_name: 'apply_patch' });
  assert.equal(states.at(-1).step, null);
  chats.onCodexHook('p', { hook_event_name: 'Stop' });
  assert.equal(states.at(-1).step, null);
});

test('claude subagents are named, followed and removed on their own', async (t) => {
  const { chats, last } = await launch('claude');
  t.after(() => chats.forget('p'));
  const hook = (hook_event_name, rest) => chats.onHook('p', { hook_event_name, ...rest });
  const ask = (subagent_type, description) =>
    hook('PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type, description, prompt: 'x' } });
  hook('UserPromptSubmit', { prompt: 'fix login' });
  ask('Explore', 'Find callers');
  ask('Plan', 'Plan the fix');
  hook('SubagentStart', { agent_id: 'b', agent_type: 'Plan' });
  hook('SubagentStart', { agent_id: 'a', agent_type: 'Explore' });
  hook('PreToolUse', { agent_id: 'a', agent_type: 'Explore', tool_name: 'Read', tool_input: { file_path: '/x.ts' } });
  assert.deepEqual(last().subagents, [
    { id: 'b', name: 'Plan the fix', step: null },
    { id: 'a', name: 'Find callers', step: { tool: 'Read', detail: '/x.ts' } },
  ]);
  assert.equal(last().step.tool, 'Agent');

  hook('Stop', { background_tasks: [{ id: 'a' }] });
  hook('SubagentStop', { agent_id: 'b' });
  hook('UserPromptSubmit', { prompt: '<task-notification>\n<task-id>b</task-id>' });
  assert.equal(last().task, 'fix login');
  assert.deepEqual(last().subagents.map((a) => a.id), ['a']);
});

test('agy lists the subagents that have not completed', async (t) => {
  const { chats, last } = await launch('agy');
  t.after(() => chats.forget('p'));
  const subagents = [
    { name: 'research', role: 'Researcher', status: 'completed' },
    { name: 'tests', role: 'Tester', status: 'running' },
  ];
  chats.onAgyState('p', { agent_state: 'working', subagents });
  assert.deepEqual(last().subagents, [{ id: '1', name: 'tests', step: null }]);
});
