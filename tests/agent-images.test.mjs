import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { AgentChats } = createRequire(import.meta.url)('../dist-electron/agentChats.js');

async function launch(t, cli = 'claude') {
  const images = [];
  const states = [];
  const chats = new AgentChats(
    (_id, state) => states.push(state),
    (image) => images.push(image)
  );
  await chats.launch('p', cli, '/repo', cli, cli, async () => true);
  t.after(() => chats.forget('p'));
  const use = (tool_name, tool_input, rest) =>
    chats.onHook('p', { hook_event_name: 'PreToolUse', tool_name, tool_input, ...rest });
  return { images, states, use };
}

test('reading an image reports its path', async (t) => {
  const { images, use } = await launch(t);
  use('Read', { file_path: '/tmp/a.png' });
  use('Read', { file_path: 'shots/B.JPG' });
  assert.deepEqual(images, [
    { id: 'p', path: '/tmp/a.png' },
    { id: 'p', path: '/repo/shots/B.JPG' },
  ]);
});

test('a path too long for the step text is reported whole', async (t) => {
  const { images, use } = await launch(t);
  const long = `/tmp/${'x'.repeat(200)}/a.png`;
  use('Read', { file_path: long });
  assert.deepEqual(images, [{ id: 'p', path: long }]);
});

test('an image read by a subagent is reported for its pane', async (t) => {
  const { images, states, use } = await launch(t);
  use('Read', { file_path: '/tmp/a.png' }, { agent_id: 's', agent_type: 'Explore' });
  assert.deepEqual(images, [{ id: 'p', path: '/tmp/a.png' }]);
  assert.deepEqual(states.at(-1).subagents, [
    { id: 's', name: 'Explore', path: '/tmp/a.png', step: { tool: 'Read', detail: '/tmp/a.png' } },
  ]);
});

test('other files, tools, and malformed input report nothing', async (t) => {
  const { images, use } = await launch(t);
  use('Read', { file_path: '/repo/a.ts' });
  use('Write', { file_path: '/repo/a.png' });
  use('Read', { file_path: 7 });
  use('Read', null);
  use('Read', undefined);
  assert.deepEqual(images, []);
});

test('only claude panes report images', async (t) => {
  const { images, use } = await launch(t, 'agy');
  use('Read', { file_path: '/tmp/a.png' });
  assert.deepEqual(images, []);
});
