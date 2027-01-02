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
    { id: 'a', name: 'Find callers', step: { tool: 'Read', detail: '/x.ts' }, path: '/x.ts' },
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
  assert.deepEqual(last().subagents, [{ id: 'Tester', name: 'tests', step: null }]);
});

for (const cli of ['claude', 'codex', 'agy']) {
  test(cli + ' terminal keeps worker files separate across delayed command results', async t => {
    const { chats, last } = await launch(cli);
    t.after(() => chats.forget('p'));
    const agents = ['a', 'b'].map(id => ({ id, name: id, status: 'running' }));
    const hook = (event, agentId, command, output) => {
      if (cli === 'agy') {
        chats.onAgyHook('p', { hookEventName: event, agentId,
          toolCall: { name: 'run_command', args: { CommandLine: command } }, toolResponse: output });
      } else {
        const payload = { hook_event_name: event, agent_id: agentId, tool_name: 'Bash',
          tool_input: { command }, tool_response: { stdout: output } };
        if (cli === 'claude') chats.onHook('p', payload);
        else chats.onCodexHook('p', payload);
      }
    };
    if (cli === 'agy') chats.onAgyState('p', { agent_state: 'working', subagents: agents });
    else for (const { id } of agents) hook('SubagentStart', id);
    const command = 'file=$(rg --files api | head -1); wc -l "$file"';
    hook('PreToolUse', 'a', command);
    hook('PreToolUse', 'b', 'cd src && cat "second page.ts"');
    hook('PostToolUse', 'a', command, ' 1 api/writing.js\n');
    if (cli === 'agy') chats.onAgyState('p', { agent_state: 'working', subagents: agents });
    assert.deepEqual(last().subagents.map(a => a.path), ['/repo/api/writing.js', '/repo/src/second page.ts']);
    if (cli === 'agy') {
      chats.onAgyState('p', { agent_state: 'working', subagents: [{ ...agents[0], status: 'FAILED' }, agents[1]] });
      assert.deepEqual(last().subagents.map(a => a.id), ['b']);
      chats.onAgyState('p', { agent_state: 'idle' });
      assert.deepEqual(last().subagents, []);
    }
  });
}
