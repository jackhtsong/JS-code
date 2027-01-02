import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const { TaskQueue } = createRequire(import.meta.url)('../dist-electron/tasks/taskQueue.js');

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'jscode-queue-'));
  const file = join(dir, 'tasks.sqlite');
  let queue = new TaskQueue(file);
  t.after(() => {
    queue.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    queue,
    reopen() {
      queue.close();
      queue = new TaskQueue(file);
      return queue;
    },
  };
}

function request(agentId) {
  return { agentId, cli: 'codex', cwd: '/workspace', prompt: 'Check "a"\nthen β', label: 'Review' };
}

test('a retried MCP request after restart keeps the original instructions and launches once', (t) => {
  const { queue, reopen } = setup(t);
  const task = queue.enqueue(request('first'), 'request-1');
  assert.equal(task.status, 'pending');
  const recovered = reopen();
  const duplicate = recovered.enqueue(request('second'), 'request-1');
  assert.equal(duplicate.id, task.id);
  const claimed = recovered.claimNext();
  assert.equal(claimed.id, task.id);
  assert.deepEqual(claimed.request, request('first'));
  assert.equal(claimed.status, 'launching');
  assert.equal(recovered.claimNext(), undefined);
});

test('only failed launches retry, with a hard stop after three attempts', (t) => {
  const { queue } = setup(t);
  const { id } = queue.enqueue(request('worker'));
  for (let attempt = 1; attempt <= 3; attempt++) {
    const task = queue.claimNext();
    assert.equal(task.id, id);
    assert.equal(task.attempts, attempt);
    queue.retry(id);
    assert.equal(queue.get(id).status, attempt < 3 ? 'pending' : 'failed');
  }
  assert.equal(queue.claimNext(), undefined);
});

test('only the assigned prompt and turn can complete work, including output after turn_done', (t) => {
  const { queue, reopen } = setup(t);
  const worker = request('worker');
  const { id } = queue.enqueue(worker);
  queue.claimNext();
  queue.start('other', 3, worker.prompt);
  queue.start(worker.agentId, 2, 'unrelated prompt');
  assert.equal(queue.get(id).status, 'launching');
  queue.start(worker.agentId, 3, worker.prompt);
  queue.retry(id);
  assert.equal(queue.get(id).status, 'running');
  assert.equal(queue.claimNext(), undefined);
  const event = { id: worker.agentId, turn: 3 };
  queue.onEvent({ ...event, type: 'assistant_delta', text: 'first' });
  queue.onEvent({ ...event, turn: 2, type: 'assistant_delta', text: 'stale' });
  queue.onEvent({ ...event, id: 'other', type: 'exit', exitCode: 1 });
  queue.onEvent({ ...event, turn: 2, type: 'exit', exitCode: 0 });
  queue.onEvent({ ...event, type: 'turn_done' });
  assert.equal(queue.get(id).status, 'running');
  queue.onEvent({ ...event, type: 'assistant_delta', text: ' second' });
  queue.onEvent({ ...event, type: 'exit', exitCode: 0 });
  queue.onEvent({ ...event, type: 'exit', exitCode: 1 });
  const recovered = reopen();
  assert.equal(recovered.get(id).status, 'completed');
  assert.equal(recovered.get(id).result, 'first second');
  assert.equal(recovered.claimNext(), undefined);
});

test('nonzero exit after partial output never reports success or repeats work', (t) => {
  const { queue } = setup(t);
  const worker = request('worker');
  const { id } = queue.enqueue(worker);
  queue.claimNext();
  queue.start(worker.agentId, 1, worker.prompt);
  queue.onEvent({ id: worker.agentId, turn: 1, type: 'assistant_delta', text: 'done' });
  queue.onEvent({ id: worker.agentId, turn: 1, type: 'exit', exitCode: 1 });
  assert.equal(queue.get(id).status, 'failed');
  assert.ok(queue.get(id).error);
  assert.equal(queue.claimNext(), undefined);
});

test('restart resumes pending tasks and never replays work that might have started', (t) => {
  const { queue, reopen } = setup(t);
  const running = queue.enqueue(request('running'));
  const launching = queue.enqueue(request('launching'));
  const pending = queue.enqueue(request('pending'));
  assert.equal(queue.claimNext().id, running.id);
  queue.start('running', 7, running.request.prompt);
  assert.equal(queue.claimNext().id, launching.id);
  const recovered = reopen();
  assert.equal(recovered.get(running.id).status, 'interrupted');
  assert.equal(recovered.get(launching.id).status, 'interrupted');
  assert.equal(recovered.claimNext().id, pending.id);
  assert.equal(recovered.claimNext(), undefined);
});
