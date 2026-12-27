import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

import {
  INITIAL_VIEW,
  carryCollapsed,
  deriveView,
  initialCollapsed,
  inspect,
  revealCycles,
} from '../src/modules/graph/graphViewModel.ts';
import { layoutGraph } from '../src/modules/graph/graphLayout.ts';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const ROOT = '/repo';

/** `symbols` entries are a name (an exported function) or a partial GraphSymbol. */
function file(relPath, symbols = [], overrides = {}) {
  const slash = relPath.lastIndexOf('/');
  const name = relPath.slice(slash + 1);
  return {
    id: relPath,
    absPath: `${ROOT}/${relPath}`,
    relPath,
    dir: slash === -1 ? '' : relPath.slice(0, slash),
    name,
    ext: name.slice(name.lastIndexOf('.')),
    language: 'typescript',
    loc: 10,
    isEntryPoint: false,
    isUnused: false,
    symbols: symbols.map((entry, index) => {
      const symbol = typeof entry === 'string' ? { name: entry } : entry;
      return {
        id: `${relPath}#${symbol.name}`,
        fileId: relPath,
        kind: 'function',
        exported: true,
        line: index * 10 + 1,
        column: 1,
        ...symbol,
      };
    }),
    ...overrides,
  };
}

/** Ends are written as 'file' or 'file#symbol'. */
function edge(from, to, overrides = {}) {
  const weight = overrides.weight ?? 1;
  const kind = overrides.kind ?? 'call';
  const [sourceFileId] = from.split('#');
  const [targetFileId] = to.split('#');
  return {
    id: `${kind}:${from}->${to}`,
    sourceFileId,
    targetFileId,
    ...(from.includes('#') ? { sourceSymbolId: from } : {}),
    ...(to.includes('#') ? { targetSymbolId: to } : {}),
    kind,
    isCycle: false,
    weight,
    callSites: Array.from({ length: weight }, (_, i) => ({ line: 5 + i, column: 3 })),
    ...overrides,
  };
}

function repo(files, edges = [], overrides = {}) {
  return {
    rootDir: ROOT,
    builtAt: 1_700_000_000_000,
    durationMs: 5,
    truncated: false,
    files,
    edges,
    cycles: [],
    stats: {
      totalFiles: files.length,
      symbols: files.reduce((sum, f) => sum + f.symbols.length, 0),
      edges: edges.length,
    },
    ...overrides,
  };
}

const many = (dir, count, prefix = 'f') =>
  Array.from({ length: count }, (_, i) => file(`${dir}/${prefix}${i}.ts`));
const sorted = (set) => [...set].sort();
const viewOf = (graph, overrides = {}) => deriveView(graph, { ...INITIAL_VIEW, ...overrides });
const visibleFiles = (graph, collapsed) =>
  new Set(viewOf(graph, { collapsed }).nodes.filter((n) => n.type === 'file').map((n) => n.file.id));
const litFiles = (view) =>
  view.nodes.filter((n) => n.type === 'file' && !n.dimmed).map((n) => n.file.id).sort();

// ---------------------------------------------------------------------------
// 1. Folding across a refresh
// ---------------------------------------------------------------------------

test('an ordinary refresh keeps the folding exactly', () => {
  const before = repo([...many('src/a', 3), ...many('src/b', 3), ...many('lib', 2)]);
  const after = repo([...before.files, file('src/a/new.ts'), ...many('src/c', 3)]);
  for (const folding of [[], ['src/a'], ['src/a', 'lib'], ['src'], ['src', 'src/b']]) {
    for (const graph of [before, repo(before.files.slice(1)), after]) {
      assert.deepEqual(sorted(carryCollapsed(before, graph, new Set(folding))), sorted(folding));
    }
  }
});

test('folders that arrive with many files are closed, and the others keep their state', () => {
  const before = repo([...many('src/open', 3), ...many('src/closed', 3)]);
  const after = repo([
    ...before.files,
    ...many('src/open', 5, 'extra'),
    ...many('vendor/one', 40),
    ...many('vendor/two', 40),
  ]);
  const folding = new Set(['src/closed']);
  const next = carryCollapsed(before, after, folding);
  assert.deepEqual([...folding], ['src/closed'], 'the input is untouched');
  assert.ok(next.has('src/closed'));
  assert.ok(!next.has('src') && !next.has('src/open'));
  const shown = visibleFiles(after, next);
  assert.ok(![...shown].some((id) => id.startsWith('vendor/')));
  assert.equal(shown.size, 8);
});

test('many new files arrive closed even when as many old ones went away', () => {
  const before = repo([...many('src', 5), ...many('old', 100)]);
  const after = repo([...many('src', 5), ...many('new', 100)]);
  const shown = visibleFiles(after, carryCollapsed(before, after, new Set(['old'])));
  assert.equal(shown.size, 5, `${shown.size} cards on the canvas`);
});

test('many new files in a folder that already existed do not close it', () => {
  const before = repo(many('src', 5));
  const after = repo(many('src', 60));
  assert.deepEqual(sorted(carryCollapsed(before, after, new Set())), []);
});

test('a truncated graph that becomes complete is folded like a fresh open', () => {
  const files = Array.from({ length: 30 }, (_, i) => many(`packages/p${i}/src`, 20)).flat();
  const before = repo(files.slice(0, 100), [], { truncated: true });
  const after = repo(files);
  for (const folding of [new Set(), new Set(['packages']), new Set(['packages/p0/src'])]) {
    assert.deepEqual(sorted(carryCollapsed(before, after, folding)), sorted(initialCollapsed(after)));
  }
});

// ---------------------------------------------------------------------------
// 2. Showing cycles
// ---------------------------------------------------------------------------

test('revealCycles opens only what hides a circular file', () => {
  const graph = repo(
    [...many('src/deep/in', 3), ...many('src/other', 3), ...many('lib', 3), ...many('docs', 3)],
    [],
    { cycles: [['src/deep/in/f0.ts', 'lib/f1.ts']] }
  );
  for (const folding of [
    ['src/deep/in', 'src/other', 'lib', 'docs'],
    ['src', 'src/deep/in', 'src/other', 'lib', 'docs'],
    ['src/deep', 'src/other', 'lib', 'docs'],
  ]) {
    const collapsed = new Set(folding);
    const shown = visibleFiles(graph, revealCycles(graph, collapsed));
    assert.ok(shown.has('src/deep/in/f0.ts') && shown.has('lib/f1.ts'), folding.join());
    assert.ok(![...shown].some((id) => /^(docs|src\/other)\//.test(id)), folding.join());
    assert.deepEqual([...collapsed], folding, 'the input is untouched');
  }
});

// A folder of 20 files or fewer opens whole, like when the user opens it.
test('revealCycles opens a large parent without opening its uninvolved subfolders', () => {
  const graph = repo([...many('src/a', 15), ...many('src/b', 15)], [], {
    cycles: [['src/a/f0.ts', 'src/a/f1.ts']],
  });
  const shown = visibleFiles(graph, revealCycles(graph, new Set(['src'])));
  assert.ok(shown.has('src/a/f0.ts'));
  assert.ok(![...shown].some((id) => id.startsWith('src/b/')));
});

test('revealCycles does nothing without cycles, or when they cover more than 150 files', () => {
  const files = many('src', 200);
  const ids = files.map((f) => f.id);
  const reveal = (cycles) => sorted(revealCycles(repo(files, [], { cycles }), new Set(['src'])));
  assert.deepEqual(reveal([]), ['src']);
  assert.deepEqual(reveal([ids.slice(0, 151)]), ['src']);
  assert.deepEqual(reveal([ids.slice(0, 80), ids.slice(80, 160)]), ['src']);
  assert.deepEqual(reveal([ids.slice(0, 150)]), []);
});

// ---------------------------------------------------------------------------
// 3. First open
// ---------------------------------------------------------------------------

test('common repo shapes open to more than a couple of cards', () => {
  const shapes = {
    'flat in one folder': repo(many('src', 60)),
    'flat, and larger': repo(many('src', 100)),
    'flat at the root': repo(Array.from({ length: 60 }, (_, i) => file(`f${i}.ts`))),
    'feature folders': repo(
      Array.from({ length: 30 }, (_, i) => many(`src/features/feature${i}`, 8)).flat()
    ),
    'feature folders right under src': repo(
      Array.from({ length: 40 }, (_, i) => many(`src/feature${i}`, 6)).flat()
    ),
    'python package': repo(
      Array.from({ length: 40 }, (_, i) => file(`mypkg/mod${i}.py`, [], { language: 'python' }))
    ),
    'python package with tests': repo([
      ...Array.from({ length: 40 }, (_, i) => file(`mypkg/mod${i}.py`, [], { language: 'python' })),
      ...Array.from({ length: 10 }, (_, i) => file(`tests/test${i}.py`, [], { language: 'python' })),
      file('setup.py', [], { language: 'python' }),
    ]),
  };
  for (const [name, graph] of Object.entries(shapes)) {
    const { nodes } = viewOf(graph, { collapsed: initialCollapsed(graph) });
    assert.ok(nodes.length > 5, `${name}: ${nodes.length} cards`);
    assert.ok(nodes.length <= 200, `${name}: ${nodes.length} cards`);
  }
});

test('a huge repo opens to a limited number of cards', () => {
  const graph = repo([
    ...Array.from({ length: 20 }, (_, i) =>
      Array.from({ length: 10 }, (_, j) => many(`packages/p${i}/m${j}`, 20)).flat()
    ).flat(),
    ...many('src', 1000),
  ]);
  const { nodes } = viewOf(graph, { collapsed: initialCollapsed(graph) });
  assert.ok(nodes.length > 2 && nodes.length <= 300, `${nodes.length} cards`);
});

// ---------------------------------------------------------------------------
// 4. Focus
// ---------------------------------------------------------------------------

test('a call from outside any function is lit but does not spread through its file', () => {
  const graph = repo(
    ['a', 'top', 'other', 'user', 'caller', 'second'].map((n) => file(`${n}.ts`, [n])),
    [
      edge('top.ts', 'a.ts#a'),
      edge('top.ts', 'other.ts#other'),
      edge('user.ts#user', 'top.ts#top'),
      edge('caller.ts#caller', 'a.ts#a'),
      edge('second.ts#second', 'caller.ts#caller'),
    ]
  );
  const focus = (hops) => viewOf(graph, { focus: { fileId: 'a.ts', symbolId: 'a.ts#a', hops } });
  assert.deepEqual(litFiles(focus(1)), ['a.ts', 'caller.ts', 'top.ts']);
  const two = focus(2);
  assert.deepEqual(litFiles(two), ['a.ts', 'caller.ts', 'second.ts', 'top.ts']);
  const byId = new Map(two.nodes.map((n) => [n.id, n.file.id]));
  const litEdges = two.edges.filter((e) => !e.dimmed).map((e) => `${byId.get(e.source)}>${byId.get(e.target)}`);
  assert.deepEqual(litEdges.sort(), ['caller.ts>a.ts', 'second.ts>caller.ts', 'top.ts>a.ts']);
});

test('focus lights the files the inspector lists, with import lines off', () => {
  const graph = repo(
    ['a', 'imported', 'importer', 'called', 'stranger'].map((n) => file(`${n}.ts`, [n])),
    [
      edge('a.ts', 'imported.ts', { kind: 'import' }),
      edge('importer.ts', 'a.ts', { kind: 'import' }),
      edge('a.ts#a', 'called.ts#called'),
      edge('stranger.ts', 'called.ts', { kind: 'import' }),
    ]
  );
  const { callers, callees } = inspect(graph, { fileId: 'a.ts' });
  const listed = [...new Set(['a.ts', ...[...callers, ...callees].map((l) => l.fileId)])].sort();
  assert.deepEqual(listed, ['a.ts', 'called.ts', 'imported.ts', 'importer.ts']);
  for (const imports of [false, true]) {
    const show = { calls: true, apis: true, imports, cycles: false };
    assert.deepEqual(litFiles(viewOf(graph, { show, focus: { fileId: 'a.ts', hops: 1 } })), listed);
  }
});

// ---------------------------------------------------------------------------
// 5. Layout
// ---------------------------------------------------------------------------

/** Repeatable random numbers from 0 up to 1. */
function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function assertNoOverlap(boxes, label) {
  const byX = [...boxes].sort((p, q) => p[1].x - q[1].x);
  byX.forEach(([idA, a], i) => {
    for (let j = i + 1; j < byX.length && byX[j][1].x < a.x + a.width - 0.01; j += 1) {
      const [idB, b] = byX[j];
      const apart = a.y + a.height <= b.y + 0.01 || b.y + b.height <= a.y + 0.01;
      assert.ok(apart, `${label}: ${idA} overlaps ${idB}`);
    }
  });
}

/** Lays the view out, checks every box, and returns them with absolute positions. */
function checkedLayout(view, direction) {
  const start = performance.now();
  const layout = layoutGraph(view, direction);
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 6000, `${direction}: ${Math.round(elapsed)} ms`);
  const cards = new Map();
  const outer = [...layout.groups].map(([folder, box]) => [`group ${folder}`, box]);
  const inner = new Map();
  for (const node of view.nodes) {
    const box = layout.nodes.get(node.id);
    assert.ok(box, `${node.id} has a box`);
    if (node.type === 'folder') {
      outer.push([node.id, box]);
      cards.set(node.id, box);
      continue;
    }
    const group = layout.groups.get(node.folder);
    assert.ok(group, `${node.folder} has a box`);
    assert.ok(
      box.x >= 0 && box.y >= 0 && box.x + box.width <= group.width && box.y + box.height <= group.height,
      `${direction}: ${node.id} lies inside its group`
    );
    inner.set(node.folder, [...(inner.get(node.folder) ?? []), [node.id, box]]);
    cards.set(node.id, { ...box, x: box.x + group.x, y: box.y + group.y });
  }
  for (const [id, box] of [...layout.nodes, ...layout.groups]) {
    assert.ok([box.x, box.y, box.width, box.height].every(Number.isFinite), `${id} is finite`);
    assert.ok(box.width > 0 && box.height > 0, `${id} has a size`);
  }
  assertNoOverlap(outer, direction);
  for (const [folder, boxes] of inner) assertNoOverlap(boxes, `${direction} ${folder}`);
  return cards;
}

/** Share of the links whose target's centre lies further along than its source's. */
function forwardShare(links, cards, direction) {
  const centre = (box) => (direction === 'LR' ? box.x + box.width / 2 : box.y + box.height / 2);
  const forward = links.filter(([s, t]) => centre(cards.get(s)) < centre(cards.get(t)));
  return forward.length / links.length;
}

/** `count` links from a lower to a higher index, so a perfect order exists. */
function forwardEdges(files, count, seed) {
  const next = random(seed);
  const pairs = new Set();
  while (pairs.size < count) {
    const i = Math.floor(next() * files.length);
    const j = Math.floor(next() * files.length);
    if (i !== j) pairs.add(`${Math.min(i, j)} ${Math.max(i, j)}`);
  }
  return [...pairs].map((pair) => {
    const [i, j] = pair.split(' ').map(Number);
    return edge(files[i].id, files[j].id, { kind: 'import' });
  });
}

/** Files listed in an order that says nothing about who calls whom. */
function shuffled(items, seed) {
  const next = random(seed);
  return items.map((item) => [next(), item]).sort((a, b) => a[0] - b[0]).map(([, item]) => item);
}

for (const direction of ['LR', 'TB']) {
  test(`${direction}: 100 closed folders with 4900 links`, () => {
    const files = Array.from({ length: 100 }, (_, i) => file(`d${i}/f.ts`));
    const graph = repo(shuffled(files, 3), forwardEdges(files, 4900, 1));
    const view = viewOf(graph, { collapsed: new Set(files.map((f) => f.dir)) });
    assert.equal(view.nodes.length, 100);
    const share = forwardShare(view.links, checkedLayout(view, direction), direction);
    assert.ok(share > 0.7, `${direction}: ${share.toFixed(2)} of the links point forward`);
  });

  test(`${direction}: 100 open folders with 5000 links between them`, () => {
    const files = Array.from({ length: 100 }, (_, i) => many(`d${i}`, 4)).flat();
    const view = viewOf(repo(shuffled(files, 5), forwardEdges(files, 5000, 2)));
    const share = forwardShare(view.links, checkedLayout(view, direction), direction);
    assert.ok(share > 0.6, `${direction}: ${share.toFixed(2)} of the links point forward`);
  });

  test(`${direction}: links both ways, dense inside one folder`, () => {
    const files = many('src', 150);
    const next = random(9);
    const edges = Array.from({ length: 5000 }, () => {
      const [i, j] = [next(), next()].map((n) => Math.floor(n * files.length));
      return edge(files[i].id, files[j].id, { kind: 'import' });
    });
    const unique = [...new Map(edges.map((e) => [e.id, e])).values()];
    checkedLayout(viewOf(repo(files, unique)), direction);
  });

  test(`${direction}: 2000 files`, () => {
    const spread = Array.from({ length: 100 }, (_, i) => many(`d${i}`, 20)).flat();
    const single = many('src', 2000);
    for (const files of [spread, single]) {
      const view = viewOf(repo(shuffled(files, 7), forwardEdges(files, 5000, 4)));
      const share = forwardShare(view.links, checkedLayout(view, direction), direction);
      assert.ok(share > 0.6, `${direction}: ${share.toFixed(2)} of the links point forward`);
    }
  });

  test(`${direction}: sparse graphs keep every caller before its callee`, () => {
    const inFolder = Array.from({ length: 40 }, (_, i) => file(`src/f${i}.ts`));
    const across = Array.from({ length: 40 }, (_, i) => file(`d${i}/f.ts`));
    for (const files of [inFolder, across]) {
      // A tree: each file is called by one earlier file.
      const edges = files.slice(1).map((f, i) => edge(files[Math.floor(i / 2)].id, f.id));
      const view = viewOf(repo(shuffled(files, 8), edges));
      const cards = checkedLayout(view, direction);
      const [axis, size] = direction === 'LR' ? ['x', 'width'] : ['y', 'height'];
      for (const [source, target] of view.links) {
        const from = cards.get(source);
        assert.ok(from[axis] + from[size] <= cards.get(target)[axis], `${source} -> ${target}`);
      }
    }
  });
}

// Runs in a worker, because a layout that takes minutes cannot be interrupted from its own thread.
test('two layers of 300 files with about 1200 links are laid out within 8 seconds', async () => {
  const next = random(1);
  const files = many('src', 600);
  const pairs = new Set();
  for (let i = 0; i < 1190; i += 1) {
    pairs.add(`${Math.floor(next() * 300)} ${300 + Math.floor(next() * 300)}`);
  }
  const edges = [...pairs].map((pair) => {
    const [i, j] = pair.split(' ').map(Number);
    return edge(files[i].id, files[j].id, { kind: 'import' });
  });
  const { nodes, links } = viewOf(repo(files, edges));
  const url = new URL('../src/modules/graph/graphLayout.ts', import.meta.url).href;
  const worker = new Worker(
    `const { parentPort, workerData } = require('node:worker_threads');
     import(${JSON.stringify(url)}).then(({ layoutGraph }) => {
       layoutGraph(workerData, 'LR');
       parentPort.postMessage('done');
     });`,
    { eval: true, workerData: { nodes, links } }
  );
  let timer;
  const outcome = await Promise.race([
    new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
    }),
    new Promise((resolve) => {
      timer = setTimeout(resolve, 8000, 'still running after 8 s');
    }),
  ]);
  clearTimeout(timer);
  await worker.terminate();
  assert.equal(outcome, 'done');
});
