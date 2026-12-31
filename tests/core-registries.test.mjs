import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createCommandRegistry,
  createFileOpenerRegistry,
  createPaneRegistry,
  createPanelRegistry,
} from '../src/core/registries.ts';
import { createEventBus } from '../src/core/eventBus.ts';

function openers(...specs) {
  const registry = createFileOpenerRegistry();
  const opened = [];
  for (const [id, priority, suffix] of specs) {
    registry.register({
      id,
      priority,
      match: (path) => path.endsWith(suffix),
      open: (path) => opened.push([id, path]),
    });
  }
  return { registry, opened };
}

test('a file goes only to the highest priority opener that matches it', () => {
  // Registered out of priority order.
  const { registry, opened } = openers(['editor', 0, ''], ['image', 50, '.png'], ['markdown', 10, '.md']);

  assert.equal(registry.open('a.png'), true);
  assert.equal(registry.open('a.md'), true);
  assert.equal(registry.open('a.ts'), true);

  assert.deepEqual(opened, [['image', 'a.png'], ['markdown', 'a.md'], ['editor', 'a.ts']]);
  assert.deepEqual(registry.list().map((o) => o.id), ['image', 'markdown', 'editor']);
});

test('open reports false when no opener matches', () => {
  const { registry, opened } = openers(['image', 0, '.png']);
  assert.equal(registry.open('a.ts'), false);
  assert.deepEqual(opened, []);
});

// Each entry registers a fresh item under one key and reads back which item holds that key.
const REGISTRIES = {
  pane() {
    const registry = createPaneRegistry();
    return {
      add() {
        const item = { kind: 'k' };
        return { item, dispose: registry.register(item) };
      },
      current: () => registry.get('k'),
    };
  },
  fileOpener() {
    const registry = createFileOpenerRegistry();
    return {
      add() {
        const item = { id: 'k', priority: 0, match: () => true, open: () => {} };
        return { item, dispose: registry.register(item) };
      },
      current: () => registry.list()[0],
    };
  },
  panel() {
    const registry = createPanelRegistry();
    return {
      add() {
        const item = { id: 'k', title: 't' };
        return { item, dispose: registry.register(item) };
      },
      current: () => registry.get('k'),
    };
  },
  command() {
    const registry = createCommandRegistry();
    return {
      add() {
        const item = () => item;
        return { item, dispose: registry.register('k', item) };
      },
      current: () => (registry.has('k') ? registry.execute('k') : undefined),
    };
  },
};

for (const [name, make] of Object.entries(REGISTRIES)) {
  test(`${name} registry: a stale dispose leaves the replacement registered`, () => {
    const { add, current } = make();
    const first = add();
    const second = add();
    assert.equal(current(), second.item);

    first.dispose();
    assert.equal(current(), second.item);

    second.dispose();
    assert.equal(current(), undefined);
  });
}

test('panels list by order, unordered ones as 100', () => {
  const registry = createPanelRegistry();
  for (const [id, order] of [['late', 200], ['unordered'], ['first', 0], ['before', 99], ['after', 101]]) {
    registry.register({ id, title: id, order });
  }
  assert.deepEqual(registry.list().map((p) => p.id), ['first', 'before', 'unordered', 'after', 'late']);
});

test('a command receives its payload and returns its result', () => {
  const registry = createCommandRegistry();
  registry.register('double', (n) => n * 2);
  assert.equal(registry.execute('double', 21), 42);
});

test('executing an unknown command warns and returns undefined', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const registry = createCommandRegistry();
  assert.equal(registry.has('nope'), false);
  assert.equal(registry.execute('nope'), undefined);
  assert.equal(warn.mock.callCount(), 1);
});

test('events reach only their own listeners, until they unsubscribe', () => {
  const bus = createEventBus();
  const seen = [];
  const off = bus.on('fs:saved', (p) => seen.push(['saved', p.path]));
  bus.on('fs:trashed', (p) => seen.push(['trashed', p.path]));

  bus.emit('fs:saved', { path: '/a' });
  off();
  bus.emit('fs:saved', { path: '/b' });
  bus.emit('fs:refresh');

  assert.deepEqual(seen, [['saved', '/a']]);
});

test('a throwing listener does not stop the others or the emitter', (t) => {
  const error = t.mock.method(console, 'error', () => {});
  const bus = createEventBus();
  const seen = [];
  bus.on('fs:refresh', () => seen.push('before'));
  bus.on('fs:refresh', () => {
    throw new Error('boom');
  });
  bus.on('fs:refresh', () => seen.push('after'));

  assert.doesNotThrow(() => bus.emit('fs:refresh'));
  assert.deepEqual(seen, ['before', 'after']);
  assert.equal(error.mock.callCount(), 1);
});

test('a listener can unsubscribe itself during emit without skipping others', () => {
  const bus = createEventBus();
  const seen = [];
  const off = bus.on('fs:refresh', () => {
    seen.push('once');
    off();
  });
  bus.on('fs:refresh', () => seen.push('always'));

  bus.emit('fs:refresh');
  bus.emit('fs:refresh');

  assert.deepEqual(seen, ['once', 'always', 'always']);
});

test('a listener added during emit waits for the next one', () => {
  const bus = createEventBus();
  let lateCalls = 0;
  const off = bus.on('fs:refresh', () => {
    off();
    bus.on('fs:refresh', () => lateCalls++);
  });

  bus.emit('fs:refresh');
  assert.equal(lateCalls, 0);
  bus.emit('fs:refresh');
  assert.equal(lateCalls, 1);
});
