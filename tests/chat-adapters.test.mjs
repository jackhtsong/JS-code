import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const { getAgentAdapter } = createRequire(import.meta.url)('../dist-electron/chat/agents/index.js');

const CLIS = ['claude', 'codex', 'agy'];
/** An agy adapter that has not cached a model list yet. */
function freshAgy() {
  const require = createRequire(import.meta.url);
  const id = require.resolve('../dist-electron/chat/agents/agy.js');
  const cached = require.cache[id];
  delete require.cache[id];
  try {
    return require(id).agyAdapter;
  } finally {
    require.cache[id] = cached;
  }
}
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'jscode-chat-adapters-'));
const stubs = path.join(temp, 'stubs');
fs.mkdirSync(stubs);
for (const cli of CLIS) {
  fs.writeFileSync(path.join(stubs, cli), `#!/bin/sh\nprintf '%s\\0' ${cli} "$@"\n`, { mode: 0o755 });
}
const savedShell = process.env.SHELL;
after(() => {
  if (savedShell === undefined) delete process.env.SHELL;
  else process.env.SHELL = savedShell;
  fs.rmSync(temp, { recursive: true, force: true });
});

/** The arguments the CLI gets once a real shell has parsed the command. */
function argv(cli, opts) {
  const { command } = getAgentAdapter(cli).buildCommand({ cwd: temp, prompt: 'hi', ...opts });
  const out = execFileSync('/bin/sh', ['-c', command], {
    cwd: temp,
    env: { ...process.env, PATH: `${stubs}:/usr/bin:/bin` },
    encoding: 'utf8',
  });
  const [name, ...args] = out.split('\0').slice(0, -1);
  assert.equal(name, cli);
  return args;
}
const valuesOf = (args, flag) => args.flatMap((arg, i) => (arg === flag ? [args[i + 1]] : []));

const NASTY = `it's "quoted" $HOME \`touch pwned\` $(touch pwned); touch pwned & \\ *\n'last' line'`;

for (const cli of CLIS) {
  test(`${cli} gets the prompt, model and folders exactly as typed`, () => {
    const extraDirs = [`/tmp/it's here`, '/tmp/$HOME; touch pwned'];
    const args = argv(cli, { prompt: NASTY, model: `m'1`, extraDirs });
    assert.equal(args.filter((arg) => arg === NASTY).length, 1);
    assert.deepEqual(valuesOf(args, '--model'), [`m'1`]);
    assert.deepEqual(valuesOf(args, '--add-dir'), extraDirs);
    assert.equal(fs.existsSync(path.join(temp, 'pwned')), false);
  });

  test(`${cli} offers defaults that are in its own lists`, async () => {
    process.env.SHELL = '/usr/bin/false';
    const { models, efforts, modes, defaultModel, defaultEffort, defaultMode } = await getAgentAdapter(cli).getModels();
    for (const [list, id] of [[models, defaultModel], [efforts, defaultEffort], [modes, defaultMode]]) {
      assert.ok(list.some((option) => option.id === id), `${id} is not offered`);
    }
  });
}

test('each CLI gets its permission mode in its own flag', async () => {
  assert.deepEqual(valuesOf(argv('claude', { mode: 'acceptEdits' }), '--permission-mode'), ['acceptEdits']);
  assert.deepEqual(valuesOf(argv('agy', { mode: 'plan' }), '--mode'), ['plan']);
  assert.deepEqual(valuesOf(argv('codex', { mode: 'read-only' }), '-s'), ['read-only']);
  assert.ok(argv('codex', { mode: 'read-only' }).includes('--skip-git-repo-check'));
  assert.ok(!argv('codex', { mode: 'workspace-write' }).includes('--skip-git-repo-check'));
  const codexAuto = argv('codex', { mode: 'full-auto' });
  assert.ok(codexAuto.includes('--approve-for-me'));
  assert.ok(!codexAuto.includes('--full-auto'));
  assert.deepEqual(valuesOf(codexAuto, '-s'), [], 'full-auto is not a sandbox name');
  const codexAutoResume = argv('codex', { mode: 'full-auto', sessionId: 'abc-1' });
  const resumeIdx = codexAutoResume.indexOf('resume');
  assert.ok(
    codexAutoResume.includes('--approve-for-me') && codexAutoResume.indexOf('--approve-for-me') < resumeIdx,
    codexAutoResume.join(' ')
  );
  // AGENTS.md: Claude must not start in auto mode.
  assert.equal((await getAgentAdapter('claude').getModels()).defaultMode, 'acceptEdits');
});

test('each CLI gets its effort', () => {
  assert.deepEqual(valuesOf(argv('claude', { effort: 'high' }), '--effort'), ['high']);
  assert.deepEqual(valuesOf(argv('agy', { effort: 'high' }), '--effort'), ['high']);
  const codexEffort = argv('codex', { effort: 'high' });
  assert.deepEqual(valuesOf(codexEffort, '--effort'), ['high']);
  assert.deepEqual(valuesOf(codexEffort, '-c'), []);
});

test('a conversation is resumed by its ID, and only when there is one', () => {
  for (const cli of ['claude', 'agy']) {
    assert.deepEqual(valuesOf(argv(cli, { sessionId: 'abc-1' }), '--resume'), ['abc-1']);
    assert.ok(!argv(cli, {}).includes('--resume'));
  }
  // `codex exec resume` rejects -s and --add-dir, so they go before it.
  const codex = argv('codex', { sessionId: 'abc-1', mode: 'read-only', extraDirs: ['/x'] });
  const resume = codex.indexOf('resume');
  assert.equal(codex[resume + 1], 'abc-1');
  assert.ok(codex.indexOf('-s') < resume && codex.indexOf('--add-dir') < resume, codex.join(' '));
  assert.ok(!argv('codex', {}).includes('resume'));
});

test('a prompt that starts with a dash is not read as an option', () => {
  for (const cli of ['claude', 'codex']) {
    for (const sessionId of [undefined, 'abc-1']) {
      const args = argv(cli, { prompt: '- fix login', mode: 'plan', extraDirs: ['/x'], sessionId });
      assert.deepEqual(args.slice(-2), ['--', '- fix login'], cli);
    }
  }
});

const parse = (cli, message) => getAgentAdapter(cli).parseLine(JSON.stringify(message), 'p');

test('lines that are not a known JSON message are ignored', () => {
  for (const cli of CLIS) {
    for (const line of ['', 'Warning: update available', '{"type":"result"', 'null', '[]', '"result"', '7', '{}', '{"type":"new"}']) {
      assert.deepEqual(getAgentAdapter(cli).parseLine(line, 'p'), [], `${cli}: ${line}`);
    }
    for (const message of [
      { type: 'assistant', message: null },
      { type: 'user', message: { content: [null, 'x'] } },
      { type: 'item.completed', item: null },
      { event: 'step_update', step_update: null },
    ]) {
      assert.deepEqual(parse(cli, message), [], `${cli}: ${JSON.stringify(message)}`);
    }
  }
});

function checkMessages(cli, cases) {
  for (const [message, ...expected] of cases) {
    assert.deepEqual(parse(cli, message), expected.map((event) => ({ id: 'p', ...event })), JSON.stringify(message));
  }
}

test('claude messages become chat events', () => {
  const delta = (d) => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: d } });
  checkMessages('claude', [
    [{ type: 'system', session_id: 's1' }, { type: 'session', sessionId: 's1' }],
    [delta({ type: 'text_delta', text: 'Hi' }), { type: 'assistant_delta', text: 'Hi' }],
    [delta({ type: 'thinking_delta', thinking: 'Hm' }), { type: 'thinking_delta', text: 'Hm' }],
    [
      // The text was already streamed, so only the tool call is new.
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Hi' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } },
      { type: 'tool_use', toolId: 't1', name: 'Bash', inputSummary: 'ls' },
    ],
    [
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: [{ type: 'text', text: 'denied' }] }] } },
      { type: 'tool_result', toolId: 't1', ok: false, outputSummary: 'denied' },
    ],
    [
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: 'a.ts' }] } },
      { type: 'tool_result', toolId: 't2', ok: true, outputSummary: 'a.ts' },
    ],
    [
      { type: 'result', result: 'Hi', usage: { input_tokens: 3, output_tokens: 5 } },
      { type: 'turn_done' },
    ],
  ]);
  const failed = parse('claude', { type: 'result', is_error: true, result: 'Credit too low' });
  assert.deepEqual(failed.map((e) => e.type), ['error', 'turn_done']);
  assert.equal(failed[0].message, 'Credit too low');
});

test("claude's subagents and context are reported apart from each other", () => {
  const usage = { input_tokens: 10, cache_read_input_tokens: 200, cache_creation_input_tokens: 30, output_tokens: 5 };
  const read = { type: 'tool_use', id: 't3', name: 'Read', input: { file_path: '/a.ts' } };
  const task = { type: 'system', tool_use_id: 't1' };
  checkMessages('claude', [
    [{ type: 'assistant', message: { model: 'm', content: [], usage } }, { type: 'context', used: 245, model: 'm' }],
    [
      { type: 'assistant', parent_tool_use_id: 't1', message: { model: 'm', content: [read], usage } },
      { type: 'tool_use', toolId: 't3', name: 'Read', inputSummary: '/a.ts', parentToolId: 't1', path: '/a.ts' },
    ],
    [{ ...task, subtype: 'task_started', is_backgrounded: true }, { type: 'background_task', toolId: 't1', running: true }],
    [{ ...task, subtype: 'task_started' }],
    [{ ...task, subtype: 'task_notification' }, { type: 'background_task', toolId: 't1', running: false }],
    [
      { type: 'result', modelUsage: { m: { contextWindow: 200000 } } },
      { type: 'context_windows', windows: { m: 200000 } },
      { type: 'turn_done' },
    ],
  ]);
});

test('an agent with the team tools can still edit', () => {
  const args = argv('claude', { mcp: { claudeConfigPath: '{}', url: 'http://127.0.0.1:1/mcp/x', canEdit: true } });
  assert.deepEqual(valuesOf(args, '--allowedTools'), ['mcp__jscode']);
  assert.ok(!args.includes('--disallowedTools'));
});

test('codex messages become chat events', () => {
  const completed = (item) => ({ type: 'item.completed', item });
  checkMessages('codex', [
    [{ type: 'thread.started', thread_id: 's1' }, { type: 'session', sessionId: 's1' }],
    [completed({ type: 'agent_message', text: 'Hi' }), { type: 'assistant_delta', text: 'Hi' }],
    [completed({ type: 'reasoning', text: 'Hm' }), { type: 'thinking_delta', text: 'Hm' }],
    [
      { type: 'item.started', item: { id: 't1', type: 'command_execution', command: 'ls' } },
      { type: 'tool_use', toolId: 't1', name: 'Shell', inputSummary: 'ls' },
    ],
    [
      completed({ id: 't1', type: 'command_execution', exit_code: 2, aggregated_output: 'no such file' }),
      { type: 'tool_result', toolId: 't1', ok: false, outputSummary: 'no such file' },
    ],
    [
      completed({ id: 't2', type: 'command_execution', exit_code: 0, aggregated_output: 'a.ts' }),
      { type: 'tool_result', toolId: 't2', ok: true, outputSummary: 'a.ts' },
    ],
    [
      { type: 'item.started', item: { id: 't3', type: 'file_change', changes: [{ path: 'a.ts' }] } },
      { type: 'tool_use', toolId: 't3', name: 'Edit', inputSummary: 'a.ts' },
    ],
    [
      completed({ id: 't3', type: 'file_change', changes: [{ path: 'a.ts' }, { path: 'b.ts' }] }),
      { type: 'tool_use', toolId: 't3', name: 'Edit', inputSummary: 'a.ts, b.ts' },
      { type: 'tool_result', toolId: 't3', ok: true, outputSummary: '' },
    ],
    [
      { type: 'item.started', item: { id: 't4', type: 'mcp_tool_call', server: 'linear', tool: 'search', arguments: { query: 'bug' } } },
      { type: 'tool_use', toolId: 't4', name: 'mcp__linear__search', inputSummary: 'bug' },
    ],
    [
      completed({ id: 't4', type: 'mcp_tool_call', server: 'linear', tool: 'search', result: 'found' }),
      { type: 'tool_result', toolId: 't4', ok: true, outputSummary: 'found' },
    ],
    [
      { type: 'item.started', item: { id: 't5', type: 'web_search', query: 'codex hooks' } },
      { type: 'tool_use', toolId: 't5', name: 'WebSearch', inputSummary: 'codex hooks' },
    ],
    [
      completed({ id: 't5', type: 'web_search', query: 'codex hooks' }),
      { type: 'tool_result', toolId: 't5', ok: true, outputSummary: '' },
    ],
    [
      { type: 'turn.completed', usage: { input_tokens: 3, output_tokens: 5 } },
      { type: 'turn_done' },
    ],
    [{ type: 'turn.failed', error: { message: 'Rate limited' } }, { type: 'error', message: 'Rate limited' }],
    [{ type: 'error', message: 'Stream lost' }, { type: 'error', message: 'Stream lost' }],
  ]);
});

test('agy messages become chat events', () => {
  const step = (step_update) => ({ event: 'step_update', step_update });
  checkMessages('agy', [
    [{ event: 'init', conversation_id: 's1' }, { type: 'session', sessionId: 's1' }],
    [step({ step_type: 'agent_response', text_delta: 'Hi' }), { type: 'assistant_delta', text: 'Hi' }],
    [step({ step_type: 'thinking', state: 'ACTIVE', text_delta: 'Hm' }), { type: 'thinking_delta', text: 'Hm' }],
    [step({ step_type: 'user_input', state: 'DONE' })],
    [
      step({ step_type: 'tool', step_index: 4, state: 'ACTIVE', tool_name: 'run_command', input: { CommandLine: 'ls' } }),
      { type: 'tool_use', toolId: 'agy-step-4', name: 'run_command', inputSummary: 'ls' },
    ],
    [
      step({
        step_type: 'tool',
        step_index: 6,
        state: 'ACTIVE',
        tool_name: 'run_command',
        tool_info: { name: 'run_command', parameters: { CommandLine: 'npm test' } },
      }),
      { type: 'tool_use', toolId: 'agy-step-6', name: 'run_command', inputSummary: 'npm test' },
    ],
    [
      step({
        step_type: 'tool',
        step_index: 6,
        state: 'DONE',
        tool_name: 'run_command',
        tool_info: { name: 'run_command', output: 'all pass' },
      }),
      { type: 'tool_result', toolId: 'agy-step-6', ok: true, outputSummary: 'all pass' },
    ],
    [
      step({ step_type: 'tool', step_index: 4, state: 'ERROR', error: 'denied' }),
      { type: 'tool_result', toolId: 'agy-step-4', ok: false, outputSummary: 'denied' },
    ],
    [
      step({ step_type: 'tool', step_index: 5, state: 'DONE', output: 'a.ts' }),
      { type: 'tool_result', toolId: 'agy-step-5', ok: true, outputSummary: 'a.ts' },
    ],
    [
      { event: 'result', result: { conversation_id: 's1', status: 'SUCCESS', usage: { input_tokens: 3, output_tokens: 5 } } },
      { type: 'session', sessionId: 's1' },
      { type: 'turn_done' },
    ],
  ]);
  const failed = parse('agy', { event: 'result', result: { status: 'ERROR', error: 'Quota used up' } });
  assert.deepEqual(failed.map((e) => e.type), ['error', 'turn_done']);
  assert.equal(failed[0].message, 'Quota used up');
});

test('agy lists the models its CLI reports, and built-in ones while that fails', async () => {
  const shell = path.join(temp, 'shell');
  const useShell = (body) => {
    fs.writeFileSync(shell, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    process.env.SHELL = shell;
  };
  const models = async () => (await getAgentAdapter('agy').getModels()).models;

  useShell('echo "partial-model  Partial"; exit 1');
  const fallback = await models();
  assert.ok(fallback.length > 1);
  assert.ok(!fallback.some((m) => m.id === 'partial-model'));

  // The spinner and the first model share a line.
  useShell(`printf 'Fetching models...\\r\\033[K* neon-high   Neon (High)\\nplain-model\\nneon-high   Neon again\\n'`);
  const listed = [
    { id: '', label: 'Default' },
    { id: 'neon-high', label: 'Neon (High)' },
    { id: 'plain-model', label: 'plain-model' },
  ];
  assert.deepEqual(await models(), listed);
});

test('an empty agy model list is asked for again', async () => {
  const adapter = freshAgy();
  const shell = path.join(temp, 'empty-shell');
  process.env.SHELL = shell;
  const answer = async (body) => {
    fs.writeFileSync(shell, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return (await adapter.getModels()).models.map((m) => m.id);
  };
  assert.ok((await answer('echo "Fetching models..."')).length > 1);
  assert.deepEqual(await answer('echo neon-high'), ['', 'neon-high']);
});

test('codex reads visible models from CODEX_HOME/models_cache.json', async (t) => {
  const savedCodexHome = process.env.CODEX_HOME;
  t.after(() => {
    if (savedCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = savedCodexHome;
  });

  const codexHome = fs.mkdtempSync(path.join(temp, 'codex-home-'));
  process.env.CODEX_HOME = codexHome;
  fs.writeFileSync(
    path.join(codexHome, 'models_cache.json'),
    JSON.stringify({
      models: [
        { slug: 'gpt-5.4', display_name: '  GPT-5.4  ', visibility: 'list' },
        { slug: 'gpt-5.3-codex', display_name: '   ' },
        { slug: '  custom-model  ' },
        { slug: 'hidden-model', display_name: 'Hidden', visibility: 'hide' },
        { slug: 'gpt-5.4', display_name: 'Duplicate', visibility: 'list' },
        { slug: '', display_name: 'Empty' },
        { slug: '   ', display_name: 'Blank' },
        { slug: 42, display_name: 'Number' },
        null,
        'not-an-object',
      ],
    })
  );

  const { models } = await getAgentAdapter('codex').getModels();
  assert.deepEqual(models, [
    { id: '', label: 'Default' },
    { id: 'gpt-5.4', label: 'GPT-5.4' },
    { id: 'gpt-5.3-codex', label: 'gpt-5.3-codex' },
    { id: 'custom-model', label: 'custom-model' },
  ]);
});

test('codex falls back to the built-in catalog when models_cache.json is unusable', async (t) => {
  const savedCodexHome = process.env.CODEX_HOME;
  t.after(() => {
    if (savedCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = savedCodexHome;
  });

  const codexHome = fs.mkdtempSync(path.join(temp, 'codex-fallback-'));
  process.env.CODEX_HOME = codexHome;
  const cachePath = path.join(codexHome, 'models_cache.json');

  // Missing file
  const missing = await getAgentAdapter('codex').getModels();
  assert.equal(missing.models[0].id, '');
  assert.ok(missing.models.length > 1);
  assert.ok(missing.models.some((m) => m.id === 'gpt-5.4'));

  // Malformed JSON
  fs.writeFileSync(cachePath, '{not json');
  assert.deepEqual(await getAgentAdapter('codex').getModels(), missing);

  // No listable models
  fs.writeFileSync(
    cachePath,
    JSON.stringify({
      models: [
        { slug: 'hidden-only', visibility: 'hide' },
        { slug: '   ' },
      ],
    })
  );
  assert.deepEqual(await getAgentAdapter('codex').getModels(), missing);
});

test('claude emits --mcp-config and --append-system-prompt when mcp and systemPrompt are passed', () => {
  const args = argv('claude', {
    prompt: 'check servers',
    mcp: { claudeConfigPath: '/tmp/jscode-mcp.json', agySettingsPath: '/tmp/agy.json', url: 'http://127.0.0.1:4321/mcp' },
    systemPrompt: 'You are the Overseer.',
  });
  assert.deepEqual(valuesOf(args, '--mcp-config'), ['/tmp/jscode-mcp.json']);
  assert.deepEqual(valuesOf(args, '--append-system-prompt'), ['You are the Overseer.']);
  assert.deepEqual(valuesOf(args, '--allowedTools'), ['mcp__jscode']);
  assert.deepEqual(valuesOf(args, '--disallowedTools'), ['Edit,Write,NotebookEdit']);
  assert.deepEqual(args.slice(-2), ['--', 'check servers']);

  const plain = argv('claude', { prompt: 'hello' });
  assert.deepEqual(valuesOf(plain, '--mcp-config'), []);
  assert.deepEqual(valuesOf(plain, '--append-system-prompt'), []);
});

test('agy emits --settings when mcp is passed and prepends <instructions> only on first turn', () => {
  const mcp = { claudeConfigPath: '/tmp/mcp.json', agySettingsPath: '/tmp/agy-settings.json', url: 'http://127.0.0.1:4321/mcp' };

  const firstTurn = argv('agy', {
    prompt: 'hello overseer',
    mcp,
    systemPrompt: 'Stay read-only.',
  });
  assert.deepEqual(valuesOf(firstTurn, '--settings'), ['/tmp/agy-settings.json']);
  assert.deepEqual(valuesOf(firstTurn, '-p'), ['<instructions>\nStay read-only.\n</instructions>\n\nhello overseer']);

  const resumed = argv('agy', {
    prompt: 'follow up',
    sessionId: 'conv-1',
    mcp,
    systemPrompt: 'Stay read-only.',
  });
  assert.deepEqual(valuesOf(resumed, '--settings'), ['/tmp/agy-settings.json']);
  assert.deepEqual(valuesOf(resumed, '--resume'), ['conv-1']);
  assert.deepEqual(valuesOf(resumed, '-p'), ['follow up']);
});

test('codex emits -c mcp_servers.jscode.url before resume and prepends <instructions> only on first turn', () => {
  const mcp = { claudeConfigPath: '/tmp/mcp.json', agySettingsPath: '/tmp/agy.json', url: 'http://127.0.0.1:4321/mcp' };

  const firstTurn = argv('codex', {
    prompt: 'hello overseer',
    mcp,
    systemPrompt: 'Stay read-only.',
  });
  assert.deepEqual(valuesOf(firstTurn, '-c'), [
    'mcp_servers.jscode.url="http://127.0.0.1:4321/mcp"',
    'mcp_servers.jscode.default_tools_approval_mode="approve"',
  ]);
  assert.deepEqual(firstTurn.slice(-2), ['--', '<instructions>\nStay read-only.\n</instructions>\n\nhello overseer']);

  const resumed = argv('codex', {
    prompt: 'follow up',
    sessionId: 'thread-1',
    mcp,
    systemPrompt: 'Stay read-only.',
  });
  assert.deepEqual(valuesOf(resumed, '-c'), [
    'mcp_servers.jscode.url="http://127.0.0.1:4321/mcp"',
    'mcp_servers.jscode.default_tools_approval_mode="approve"',
  ]);
  const cIdx = resumed.indexOf('-c');
  const resumeIdx = resumed.indexOf('resume');
  assert.ok(cIdx !== -1 && resumeIdx !== -1 && cIdx < resumeIdx, resumed.join(' '));
  assert.equal(resumed[resumeIdx + 1], 'thread-1');
  assert.deepEqual(resumed.slice(-2), ['--', 'follow up']);
});

test('Agy native child steps preserve parent identity including index zero', () => {
  const child = parent_step_index => parse('agy', { event: 'step_update', step_update: {
    parent_step_index, step_index: 1, step_type: 'view_file', state: 'ACTIVE',
    tool_info: { args: { AbsolutePath: '/repo/src/a.ts' } },
  } })[0];
  assert.equal(child(0).path, '/repo/src/a.ts');
  assert.equal(child(0).parentToolId, 'agy-step-0');
  assert.notEqual(child(0).toolId, child(2).toolId);
});

test('Claude and Agy child shell reads resolve quoted names relative to the worker', () => {
  for (const cli of ['claude', 'agy']) {
    const [event] = parse(cli, { type: 'assistant', parent_tool_use_id: 'worker',
      message: { content: [{ type: 'tool_use', id: 'child', name: 'Bash', input: {
        command: 'cd src && sed -n "1,4p" "a page.ts"',
      } }] } });
    assert.equal(event.path, 'src/a page.ts');
    assert.equal(event.parentToolId, 'worker');
  }
});
