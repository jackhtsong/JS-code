// Repros for state diagram bugs. `todo` keeps them from failing the suite: remove it with each fix.
// Needs `npm run build` first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describeAgent } from '../src/modules/agents/agentStates.ts';
import { subagentDots } from '../src/modules/sidebar/subagentDots.ts';

const { AgentChats } = createRequire(import.meta.url)('../dist-electron/agentChats.js');

const { agyLiveTurn } = createRequire(import.meta.url)('../dist-electron/chat/agents/agyLive.js');
const { summarizeInput } = createRequire(import.meta.url)('../dist-electron/chat/agents/agy.js');

const ID = '11111111-1111-1111-1111-111111111111';
const IDLE_TITLE = '\x1b]0;✳ claude\x07';
const SHIFT_ENTER = '\x1b\r';

async function launch(t, cli) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const states = [];
  const chats = new AgentChats((_id, state) => states.push(state));
  await chats.launch('p', cli, '/repo', cli, cli, async () => true);
  t.after(() => chats.forget('p'));
  return { chats, last: () => states.at(-1) };
}

const becomeIdle = {
  claude: (chats) => {
    chats.onData('p', IDLE_TITLE);
    chats.onHook('p', { hook_event_name: 'SessionStart', session_id: ID });
  },
  agy: (chats) => chats.onAgyState('p', { agent_state: 'idle', conversation_id: ID }),
  codex: (chats) => chats.onCodexHook('p', { hook_event_name: 'SessionStart', session_id: ID }),
};

for (const cli of ['claude', 'agy', 'codex']) {
  test(`${cli}: Shift+Enter leaves an idle agent idle`, async (t) => {
    const { chats, last } = await launch(t, cli);
    becomeIdle[cli](chats);
    t.mock.timers.tick(2000);
    assert.equal(last().idle, true);
    chats.onInput('p', SHIFT_ENTER);
    assert.equal(last().idle, true);
  });
}

test('claude: Shift+Enter after an interrupt does not bring back dead subagents', async (t) => {
  const { chats, last } = await launch(t, 'claude');
  const dots = () =>
    subagentDots(
      [{ id: 'p', status: 'running', viewMode: 'terminal', cwd: '/repo', chatState: last() }],
      ['/repo']
    );
  chats.onHook('p', { hook_event_name: 'UserPromptSubmit', prompt: 'look around' });
  chats.onHook('p', { hook_event_name: 'SubagentStart', agent_id: 'a', agent_type: 'Explore' });
  // Esc: claude fires no SubagentStop or Stop, only the title turns idle.
  chats.onData('p', IDLE_TITLE);
  t.mock.timers.tick(2000);
  assert.equal(dots().length, 0);
  chats.onInput('p', SHIFT_ENTER);
  assert.equal(dots().length, 0);
});

test('claude: answering a permission prompt with Shift+Tab closes it', { todo: true }, async (t) => {
  const { chats, last } = await launch(t, 'claude');
  chats.onHook('p', { hook_event_name: 'UserPromptSubmit', prompt: 'edit it' });
  chats.onHook('p', { hook_event_name: 'PermissionRequest', tool_name: 'Edit' });
  assert.equal(last().asking, true);
  chats.onInput('p', '\x1b[Z');
  assert.equal(last().asking, false);
});

// Seen live (claude 2.1.358): the main agent stops while a background subagent's prompt is still open.
test('claude: a background subagent question stays open when the main agent stops', { todo: true }, async (t) => {
  const { chats, last } = await launch(t, 'claude');
  chats.onHook('p', { hook_event_name: 'UserPromptSubmit', prompt: 'look around' });
  chats.onHook('p', { hook_event_name: 'SubagentStart', agent_id: 'a', agent_type: 'Explore' });
  chats.onHook('p', { hook_event_name: 'PermissionRequest', agent_id: 'a', tool_name: 'Bash' });
  assert.equal(last().asking, true);
  chats.onHook('p', { hook_event_name: 'Stop', background_tasks: [{ id: 'a' }] });
  assert.equal(last().asking, true);
});

// Payloads as agy 1.6.7 sends them: the list has no IDs and is reordered, and `role` is the prompt.
const ROOT = { hookEventName: 'PreToolUse', conversationId: ID, rootConversationId: ID };
const listed = (role, status = 'running') => ({ name: 'research', role, status });
const CHILDREN = [
  { id: '22222222-2222-2222-2222-222222222222', prompt: 'Read a.ts', name: 'A reader', file: '/repo/src/a.ts' },
  { id: '33333333-3333-3333-3333-333333333333', prompt: 'Read b.ts', name: 'B reader', file: '/repo/lib/b.ts' },
];

async function delegating(t) {
  const { chats, last } = await launch(t, 'agy');
  const state = (agent_state, subagents) => chats.onAgyState('p', { agent_state, conversation_id: ID, subagents });
  state('working');
  for (const child of CHILDREN) {
    chats.onAgyHook('p', {
      ...ROOT,
      hookEventName: 'PostToolUse',
      toolCall: { name: 'invoke_subagent', args: { Prompt: child.prompt, Role: child.name } },
      result: `Created the following subagent:\n{\n  "conversationId": "${child.id}"\n}`,
    });
  }
  return { chats, last, state };
}

const readFile = (chats, child, hookEventName = 'PreToolUse') =>
  chats.onAgyHook('p', {
    hookEventName,
    conversationId: child.id,
    rootConversationId: ID,
    toolCall: { name: 'read_file', args: { Path: child.file } },
  });

test('agy: subagents stay listed while the main agent waits for them', async (t) => {
  const { chats, last, state } = await delegating(t);
  state('working', CHILDREN.map((c) => listed(c.prompt)));
  chats.onAgyHook('p', { ...ROOT, hookEventName: 'Stop', fullyIdle: false });
  state('idle', CHILDREN.map((c) => listed(c.prompt)));
  t.mock.timers.tick(2000);
  assert.equal(last().subagents.length, 2);
  assert.equal(last().idle, false);
  state('idle', CHILDREN.map((c) => listed(c.prompt, 'completed')));
  t.mock.timers.tick(2000);
  assert.equal(last().subagents.length, 0);
  assert.equal(last().idle, true);
});

test('agy: each subagent keeps its own file when the list is reordered', async (t) => {
  const { chats, last, state } = await delegating(t);
  state('working', CHILDREN.map((c) => listed(c.prompt)));
  for (const child of CHILDREN) readFile(chats, child);
  state('working', CHILDREN.toReversed().map((c) => listed(c.prompt)));
  assert.equal(last().step, null);
  assert.deepEqual(
    last().subagents.map((a) => [a.name, a.path]),
    CHILDREN.toReversed().map((c) => [c.name, c.file])
  );
  // A subagent ending its turn leaves the others alone.
  chats.onAgyHook('p', { hookEventName: 'Stop', conversationId: CHILDREN[0].id, rootConversationId: ID, fullyIdle: true });
  assert.equal(last().subagents.length, 2);
});

test('agy: Enter on an empty prompt leaves an idle agent idle, and sending does not', async (t) => {
  const { chats, last } = await launch(t, 'agy');
  becomeIdle.agy(chats);
  t.mock.timers.tick(2000);
  chats.onInput('p', '\r');
  assert.equal(last().idle, true);
  chats.onInput('p', 'h');
  chats.onInput('p', '\r');
  assert.equal(last().idle, false);
});

test('chat: the panel keeps background subagents after the reply ends', () => {
  const agent = {
    kind: 'terminal',
    cliKind: 'claude',
    viewMode: 'chat',
    chatTurn: { replying: false, task: 'review', step: null, subagents: [{ id: 'a', name: 'Review', step: null }] },
  };
  assert.equal(describeAgent(agent).subagents.length, 1);
});

// As `agy acp` 1.6.7 sends them: `invoke_subagent` completes at once, and nothing follows about the subagent.
test('agy chat: a subagent stays listed until the turn ends', () => {
  const sent = [];
  const turn = agyLiveTurn(
    { cwd: '/repo', prompt: 'go', mode: 'accept-edits', sessionId: ID },
    { send: (message) => sent.push(message), end: () => {} },
    'p',
    summarizeInput
  );
  const events = [];
  const receive = (message) => events.push(...turn.parse(JSON.stringify({ jsonrpc: '2.0', ...message })));
  const reply = () => receive({ id: sent.at(-1).id, result: {} });
  const update = (update) => receive({ method: 'session/update', params: { update } });
  turn.start();
  reply(); // initialize
  reply(); // session/resume
  reply(); // session/set_mode
  const call = { toolCallId: 'c1', name: 'invoke_subagent', args: { Role: 'File Reader', Prompt: 'read it' } };
  update({ sessionUpdate: 'tool_call', ...call });
  update({ sessionUpdate: 'tool_call_update', ...call, status: 'completed' });
  assert.equal(events.find((e) => e.type === 'tool_use').inputSummary, 'File Reader');
  assert.deepEqual(events.filter((e) => e.type === 'background_task').map((e) => e.running), [true]);
  reply(); // session/prompt
  assert.deepEqual(events.filter((e) => e.type === 'background_task').map((e) => e.running), [true, false]);
});
