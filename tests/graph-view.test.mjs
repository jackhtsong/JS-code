import test from 'node:test';
import assert from 'node:assert/strict';

import {
  INITIAL_VIEW,
  ROOT_FOLDER,
  agentsAt,
  agentsOffCanvas,
  collapseFolder,
  deriveBadges,
  deriveView,
  expandFolder,
  folderNodeId,
  impactedFiles,
  initialCollapsed,
  inspect,
  listFolders,
  revealFile,
  revealInView,
  searchGraph,
} from '../src/modules/graph/graphViewModel.ts';
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  PORT_INSET,
  SYMBOL_ROW_HEIGHT,
  absoluteGroupBox,
  absoluteNodeBox,
  layoutGraph,
  measureLayoutCrossings,
  pickNearestPorts,
} from '../src/modules/graph/graphLayout.ts';
import { createHostClient } from '../src/core/hostClient.ts';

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

/** A small Electron-like app with one of everything. */
function appGraph(fileOverrides = {}) {
  const make = (relPath, symbols, overrides) =>
    file(relPath, symbols, { ...overrides, ...fileOverrides[relPath] });
  return repo(
    [
      make('main.ts', ['boot'], { isEntryPoint: true }),
      make('src/ui/App.ts', ['App', 'save', { name: 'helper', exported: false }]),
      make('src/ui/Button.ts', ['Button']),
      make('src/lib/theme.ts', ['theme']),
      make('src/lib/a.ts', ['a']),
      make('src/lib/b.ts', ['b']),
      make('src/old/dead.ts', ['dead'], { isUnused: true }),
      make('electron/settings.ts', [{ name: 'settings:get', kind: 'ipc' }]),
      make('server/users.ts', [{ name: 'GET /users', kind: 'route' }], { isEntryPoint: true }),
    ],
    [
      edge('main.ts#boot', 'src/ui/App.ts#App'),
      edge('src/ui/App.ts#App', 'src/ui/Button.ts#Button', { weight: 3 }),
      edge('src/ui/App.ts#App', 'electron/settings.ts#settings:get', {
        kind: 'ipc',
        label: 'settings:get',
      }),
      edge('src/ui/App.ts#save', 'server/users.ts#GET /users', {
        kind: 'http',
        label: 'GET /users',
      }),
      edge('src/ui/App.ts#save', 'src/lib/a.ts#a'),
      edge('src/ui/Button.ts', 'src/lib/theme.ts', { kind: 'import' }),
      edge('src/lib/a.ts', 'src/lib/b.ts', { kind: 'import', isCycle: true }),
      edge('src/lib/b.ts', 'src/lib/a.ts', { kind: 'import', isCycle: true }),
    ],
    { cycles: [['src/lib/a.ts', 'src/lib/b.ts']] }
  );
}

/** main -> a -> b -> c -> d, by calls between functions named after their file. */
function chainGraph() {
  const names = ['main', 'a', 'b', 'c', 'd'];
  return repo(
    names.map((n) => file(`${n}.ts`, [n])),
    names.slice(1).map((n, i) => edge(`${names[i]}.ts#${names[i]}`, `${n}.ts#${n}`))
  );
}

/** `folders` folders below `prefix` with `perFolder` files each. */
function largeGraph(folders, perFolder, prefix = 'packages/') {
  const files = [];
  const edges = [];
  for (let f = 0; f < folders; f++) {
    for (let i = 0; i < perFolder; i++) {
      files.push(file(`${prefix}p${f}/f${i}.ts`, [`fn_${f}_${i}`]));
      if (i > 0) edges.push(edge(`${prefix}p${f}/f${i - 1}.ts`, `${prefix}p${f}/f${i}.ts`));
    }
    if (f > 0) edges.push(edge(`${prefix}p${f - 1}/f0.ts`, `${prefix}p${f}/f0.ts`));
  }
  return repo(files, edges);
}

const state = (overrides = {}) => ({ ...INITIAL_VIEW, ...overrides });
const show = (overrides) => ({ ...INITIAL_VIEW.show, ...overrides });
const sorted = (values) => [...values].sort();

const fileCards = (view) => sorted(view.nodes.filter((n) => n.type === 'file').map((n) => n.file.id));
const litFiles = (view) =>
  sorted(view.nodes.filter((n) => n.type === 'file' && !n.dimmed).map((n) => n.file.id));
const cardOf = (view, fileId) => view.nodes.find((n) => n.type === 'file' && n.file.id === fileId);
const folderCard = (view, folder) => view.nodes.find((n) => n.type === 'folder' && n.folder === folder);

/** Lines as 'kind source->target', with ends named by file or folder. */
function lines(view, { litOnly = false } = {}) {
  const names = new Map(view.nodes.map((n) => [n.id, n.type === 'file' ? n.file.id : `[${n.folder}]`]));
  return sorted(
    view.edges
      .filter((e) => !litOnly || !e.dimmed)
      .map((e) => `${e.kind} ${names.get(e.source)}->${names.get(e.target)}`)
  );
}

/** Files behind everything on the canvas, so nothing may silently go missing. */
const representedFiles = (view) =>
  view.nodes.reduce((sum, n) => sum + (n.type === 'file' ? 1 : n.fileCount), 0);

const CALL_LINES = [
  'call main.ts->src/ui/App.ts',
  'call src/ui/App.ts->src/lib/a.ts',
  'call src/ui/App.ts->src/ui/Button.ts',
];
const API_LINES = ['http src/ui/App.ts->server/users.ts', 'ipc src/ui/App.ts->electron/settings.ts'];
const CYCLE_LINES = ['import src/lib/a.ts->src/lib/b.ts', 'import src/lib/b.ts->src/lib/a.ts'];
const PLAIN_IMPORT = 'import src/ui/Button.ts->src/lib/theme.ts';

// ---------------------------------------------------------------------------
// 1. Edge kinds and lenses
// ---------------------------------------------------------------------------

test('a new graph shows every file lit, with calls, APIs, and cycles but no plain imports', () => {
  const graph = appGraph();
  const view = deriveView(graph, INITIAL_VIEW);
  assert.deepEqual(litFiles(view), sorted(graph.files.map((f) => f.id)));
  assert.deepEqual(lines(view, { litOnly: true }), sorted([...CALL_LINES, ...API_LINES, ...CYCLE_LINES]));
});

test('each edge toggle hides or shows only its own kind', () => {
  const graph = appGraph();
  const shown = (toggles) => lines(deriveView(graph, state({ show: show(toggles) })));

  assert.deepEqual(shown({ calls: false }), sorted([...API_LINES, ...CYCLE_LINES]));
  assert.deepEqual(shown({ apis: false }), sorted([...CALL_LINES, ...CYCLE_LINES]));
  assert.deepEqual(shown({ cycles: false }), sorted([...CALL_LINES, ...API_LINES]));
  assert.deepEqual(
    shown({ imports: true }),
    sorted([...CALL_LINES, ...API_LINES, ...CYCLE_LINES, PLAIN_IMPORT])
  );
});

test('circular imports are marked as cycles, and so are their files', () => {
  const view = deriveView(appGraph(), INITIAL_VIEW);
  assert.equal(view.edges.filter((e) => e.isCycle).length, 2);
  assert.ok(view.edges.every((e) => e.isCycle === (e.kind === 'import')));
  const inCycle = view.nodes.filter((n) => n.inCycle).map((n) => n.file.id);
  assert.deepEqual(sorted(inCycle), ['src/lib/a.ts', 'src/lib/b.ts']);
});

test('the cycles lens leaves only the loops lit', () => {
  const view = deriveView(appGraph(), state({ lens: 'cycles' }));
  assert.deepEqual(litFiles(view), ['src/lib/a.ts', 'src/lib/b.ts']);
  assert.deepEqual(lines(view, { litOnly: true }), CYCLE_LINES);
});

test('the cycles lens does not light a call that is not part of a loop between two looping files', () => {
  // Two separate loops, joined by one plain call.
  const loop = (x, y) => [
    edge(`${x}.ts`, `${y}.ts`, { isCycle: true }),
    edge(`${y}.ts`, `${x}.ts`, { isCycle: true }),
  ];
  const graph = repo(
    ['a', 'b', 'c', 'd'].map((n) => file(`${n}.ts`)),
    [...loop('a', 'b'), ...loop('c', 'd'), edge('b.ts', 'c.ts')],
    { cycles: [['a.ts', 'b.ts'], ['c.ts', 'd.ts']] }
  );
  const lit = lines(deriveView(graph, state({ lens: 'cycles' })), { litOnly: true });
  assert.deepEqual(lit, [
    'call a.ts->b.ts',
    'call b.ts->a.ts',
    'call c.ts->d.ts',
    'call d.ts->c.ts',
  ]);
});

test('the unused lens lights only unused files', () => {
  const view = deriveView(appGraph(), state({ lens: 'unused' }));
  assert.deepEqual(litFiles(view), ['src/old/dead.ts']);
});

// ---------------------------------------------------------------------------
// 2. Impact
// ---------------------------------------------------------------------------

test('impact follows callers of callers up from a changed file, not what it calls', () => {
  const graph = chainGraph();
  graph.files.find((f) => f.id === 'b.ts').gitStatus = 'M';
  assert.deepEqual(sorted(impactedFiles(graph)), ['a.ts', 'b.ts', 'main.ts']);

  const view = deriveView(graph, state({ lens: 'impact' }));
  assert.deepEqual(litFiles(view), ['a.ts', 'b.ts', 'main.ts']);
  assert.deepEqual(lines(view, { litOnly: true }), ['call a.ts->b.ts', 'call main.ts->a.ts']);
});

test('impact follows every edge kind, even imports that are not drawn', () => {
  assert.deepEqual(sorted(impactedFiles(appGraph({ 'src/lib/theme.ts': { gitStatus: 'M' } }))), [
    'main.ts',
    'src/lib/theme.ts',
    'src/ui/App.ts',
    'src/ui/Button.ts',
  ]);
  for (const changed of ['electron/settings.ts', 'server/users.ts']) {
    assert.deepEqual(
      sorted(impactedFiles(appGraph({ [changed]: { gitStatus: 'M' } }))),
      sorted([changed, 'main.ts', 'src/ui/App.ts'])
    );
  }
});

test('impact counts modified, added, renamed, and untracked files as changed', () => {
  for (const gitStatus of ['M', 'A', 'R', '?']) {
    const graph = chainGraph();
    graph.files.find((f) => f.id === 'a.ts').gitStatus = gitStatus;
    assert.deepEqual(sorted(impactedFiles(graph)), ['a.ts', 'main.ts'], `status ${gitStatus}`);
  }
});

test('impact ends on a loop, and lights nothing without changes', () => {
  assert.deepEqual(sorted(impactedFiles(appGraph({ 'src/lib/b.ts': { gitStatus: 'M' } }))), [
    'main.ts',
    'src/lib/a.ts',
    'src/lib/b.ts',
    'src/ui/App.ts',
  ]);
  assert.equal(impactedFiles(appGraph()).size, 0);
  assert.deepEqual(litFiles(deriveView(appGraph(), state({ lens: 'impact' }))), []);
});

test('a closed folder is lit by the impact lens when a file inside it is affected', () => {
  const graph = appGraph({ 'src/lib/theme.ts': { gitStatus: 'M' } });
  const collapsed = new Set(['src/lib', 'src/old']);
  const view = deriveView(graph, state({ lens: 'impact', collapsed }));
  assert.equal(folderCard(view, 'src/lib').dimmed, false);
  assert.equal(folderCard(view, 'src/lib').changedCount, 1);
  assert.equal(folderCard(view, 'src/old').dimmed, true);
  assert.equal(folderCard(view, 'src/old').changedCount, 0);
});

// ---------------------------------------------------------------------------
// 3. Focus
// ---------------------------------------------------------------------------

test('focusing a file lights its direct callers and callees, and with 2 hops theirs too', () => {
  const graph = chainGraph();
  const one = deriveView(graph, state({ focus: { fileId: 'b.ts', hops: 1 } }));
  assert.deepEqual(litFiles(one), ['a.ts', 'b.ts', 'c.ts']);
  assert.deepEqual(lines(one, { litOnly: true }), ['call a.ts->b.ts', 'call b.ts->c.ts']);
  assert.equal(one.nodes.length, 5, 'the rest is dimmed, not removed');

  const two = deriveView(graph, state({ focus: { fileId: 'b.ts', hops: 2 } }));
  assert.deepEqual(litFiles(two), ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'main.ts']);

  const end = deriveView(graph, state({ focus: { fileId: 'main.ts', hops: 2 } }));
  assert.deepEqual(litFiles(end), ['a.ts', 'b.ts', 'main.ts']);
});

test('2 hops do not reach the other callees of a caller', () => {
  const graph = repo(
    ['caller', 'target', 'sibling', 'callee', 'otherCaller'].map((n) => file(`${n}.ts`)),
    [
      edge('caller.ts', 'target.ts'),
      edge('caller.ts', 'sibling.ts'),
      edge('target.ts', 'callee.ts'),
      edge('otherCaller.ts', 'callee.ts'),
    ]
  );
  const view = deriveView(graph, state({ focus: { fileId: 'target.ts', hops: 2 } }));
  assert.deepEqual(litFiles(view), ['callee.ts', 'caller.ts', 'target.ts']);
});

test('focusing a symbol follows only that symbol, through the symbols that call it', () => {
  const graph = repo(
    [
      file('lib.ts', ['used', 'other']),
      file('mid.ts', ['callsUsed', 'unrelated']),
      file('top.ts', ['top']),
      file('stranger.ts', ['stranger']),
      file('otherUser.ts', ['otherUser']),
    ],
    [
      edge('mid.ts#callsUsed', 'lib.ts#used'),
      edge('top.ts#top', 'mid.ts#callsUsed'),
      edge('stranger.ts#stranger', 'mid.ts#unrelated'),
      edge('otherUser.ts#otherUser', 'lib.ts#other'),
    ]
  );
  const focus = (hops) => state({ focus: { fileId: 'lib.ts', symbolId: 'lib.ts#used', hops } });

  const one = deriveView(graph, focus(1));
  assert.deepEqual(litFiles(one), ['lib.ts', 'mid.ts']);
  assert.deepEqual(lines(one, { litOnly: true }), ['call mid.ts->lib.ts']);
  assert.deepEqual(litFiles(deriveView(graph, focus(2))), ['lib.ts', 'mid.ts', 'top.ts']);
});

test('focusing a class includes the callers of its methods', () => {
  const graph = repo(
    [
      file('store.ts', [
        { name: 'Store', kind: 'class' },
        { name: 'Store.get', kind: 'method' },
        { name: 'StoreFactory', kind: 'class' },
      ]),
      file('reader.ts', ['read']),
      file('factoryUser.ts', ['make']),
    ],
    [
      edge('reader.ts#read', 'store.ts#Store.get'),
      edge('factoryUser.ts#make', 'store.ts#StoreFactory'),
    ]
  );
  const view = deriveView(
    graph,
    state({ focus: { fileId: 'store.ts', symbolId: 'store.ts#Store', hops: 1 } })
  );
  assert.deepEqual(litFiles(view), ['reader.ts', 'store.ts']);
});

// ---------------------------------------------------------------------------
// 4. Folders, scope, and symbol rows
// ---------------------------------------------------------------------------

test('a closed folder replaces its files and sums them up', () => {
  const graph = appGraph({
    'src/lib/a.ts': { loc: 100, gitStatus: 'M' },
    'src/lib/b.ts': { loc: 20 },
    'src/lib/theme.ts': { loc: 3 },
  });
  const view = deriveView(graph, state({ collapsed: new Set(['src/lib']) }));
  assert.ok(!fileCards(view).some((id) => id.startsWith('src/lib/')));
  const card = folderCard(view, 'src/lib');
  assert.equal(card.id, folderNodeId('src/lib'));
  assert.equal(card.fileCount, 3);
  assert.equal(card.loc, 123);
  assert.equal(card.symbolCount, 3);
  assert.equal(card.changedCount, 1);
  assert.equal(card.inCycle, true);
  assert.equal(representedFiles(view), graph.files.length);
});

test('closing a folder stands for the folders inside it, but not for one with a similar name', () => {
  const graph = repo(
    ['src/x.ts', 'src/deep/y.ts', 'src/deep/er/z.ts', 'src-tools/t.ts'].map((p) => file(p))
  );
  const view = deriveView(graph, state({ collapsed: new Set(['src', 'src/deep']) }));
  assert.deepEqual(fileCards(view), ['src-tools/t.ts']);
  assert.equal(view.nodes.length, 2);
  assert.equal(folderCard(view, 'src').fileCount, 3);
});

test('edges into a closed folder merge into one line per kind and direction, with summed weights', () => {
  const graph = repo(
    [
      file('app.ts', ['one', 'two']),
      file('lib/a.ts', ['a']),
      file('lib/b.ts', ['b']),
      file('api/h.ts', [{ name: 'chan', kind: 'ipc' }]),
    ],
    [
      edge('app.ts#one', 'lib/a.ts#a', { weight: 2 }),
      edge('app.ts#two', 'lib/a.ts#a', { weight: 1 }),
      edge('app.ts#one', 'lib/b.ts#b', { weight: 4 }),
      edge('lib/b.ts#b', 'app.ts#one', { weight: 5 }),
      edge('lib/a.ts#a', 'lib/b.ts#b', { weight: 9 }),
      edge('lib/a.ts#a', 'api/h.ts#chan', { kind: 'ipc', weight: 1 }),
      edge('lib/b.ts#b', 'api/h.ts#chan', { kind: 'ipc', weight: 1 }),
    ]
  );
  const view = deriveView(graph, state({ collapsed: new Set(['lib', 'api']) }));
  const weights = Object.fromEntries(
    view.edges.map((e) => [`${e.kind} ${e.source}->${e.target}`, e.weight])
  );
  const app = cardOf(view, 'app.ts').id;
  const lib = folderNodeId('lib');
  assert.deepEqual(weights, {
    [`call ${app}->${lib}`]: 7,
    [`call ${lib}->${app}`]: 5,
    [`ipc ${lib}->${folderNodeId('api')}`]: 2,
  });
  assert.equal(view.edges.length, 3);
  assert.equal(new Set(view.edges.map((e) => e.id)).size, 3);
});

test('two closed cards share one call line that counts all calls between them', () => {
  const graph = repo(
    [file('a.ts', ['f', 'g']), file('b.ts', ['x', 'y'])],
    [edge('a.ts#f', 'b.ts#x', { weight: 2 }), edge('a.ts#g', 'b.ts#y', { weight: 3 })]
  );
  const { edges } = deriveView(graph, INITIAL_VIEW);
  assert.equal(edges.length, 1);
  assert.equal(edges[0].weight, 5);
});

test('files directly in the root can be folded too', () => {
  const view = deriveView(appGraph(), state({ collapsed: new Set([ROOT_FOLDER]) }));
  assert.ok(!fileCards(view).includes('main.ts'));
  assert.equal(representedFiles(view), 9);
  assert.ok(folderCard(view, ROOT_FOLDER));
});

test('closing and opening a folder brings back everything inside it in a small graph', () => {
  const graph = appGraph();
  const closed = collapseFolder(new Set(['src/lib']), 'src');
  assert.deepEqual(fileCards(deriveView(graph, state({ collapsed: closed }))), [
    'electron/settings.ts',
    'main.ts',
    'server/users.ts',
  ]);
  const opened = expandFolder(graph, closed, 'src');
  assert.equal(fileCards(deriveView(graph, state({ collapsed: opened }))).length, 9);
});

test('scope keeps only a folder and those below it, and the edges between them', () => {
  const graph = repo(
    ['src/a.ts', 'src/deep/b.ts', 'src2/c.ts', 'root.ts'].map((p) => file(p)),
    [edge('src/a.ts', 'src/deep/b.ts'), edge('src2/c.ts', 'src/a.ts'), edge('src/a.ts', 'root.ts')]
  );
  const view = deriveView(graph, state({ scope: 'src' }));
  assert.deepEqual(fileCards(view), ['src/a.ts', 'src/deep/b.ts']);
  assert.deepEqual(lines(view), ['call src/a.ts->src/deep/b.ts']);
  assert.equal(view.links.length, 1);
});

test('scope choices list every folder that holds files, parents included', () => {
  const folders = listFolders(appGraph());
  for (const folder of ['electron', 'server', 'src', 'src/lib', 'src/old', 'src/ui']) {
    assert.ok(folders.includes(folder), folder);
  }
  assert.equal(new Set(folders).size, folders.length);
});

test('an open card lists its symbols, and edges meet the listed rows', () => {
  const graph = appGraph();
  const closed = deriveView(graph, INITIAL_VIEW);
  assert.deepEqual(cardOf(closed, 'src/ui/App.ts').symbols, []);
  assert.ok(closed.edges.every((e) => !e.sourceSymbolId && !e.targetSymbolId));

  const open = deriveView(graph, state({ expandedCards: new Set(['src/ui/App.ts']) }));
  const card = cardOf(open, 'src/ui/App.ts');
  const listed = card.symbols.map((s) => s.name);
  assert.ok(listed.includes('App') && listed.includes('save'));
  assert.equal(card.symbols.length + card.hiddenSymbolCount, 3);

  const toButton = open.edges.find((e) => e.target === cardOf(open, 'src/ui/Button.ts').id);
  assert.equal(toButton.sourceSymbolId, 'src/ui/App.ts#App');
  assert.equal(toButton.targetSymbolId, undefined, 'the other card is still closed');
  const toA = open.edges.find((e) => e.kind === 'call' && e.target === cardOf(open, 'src/lib/a.ts').id);
  assert.equal(toA.sourceSymbolId, 'src/ui/App.ts#save');
});

test('an open card with very many symbols lists some, exported first, and keeps every edge attached', () => {
  const symbols = Array.from({ length: 300 }, (_, i) => ({ name: `s${i}`, exported: i >= 295 }));
  const graph = repo(
    [file('big.ts', symbols), file('user.ts', ['use'])],
    symbols.map((s) => edge('user.ts#use', `big.ts#${s.name}`))
  );
  const view = deriveView(graph, state({ expandedCards: new Set(['big.ts']) }));
  const card = cardOf(view, 'big.ts');
  assert.ok(card.symbols.length < 100, `${card.symbols.length} rows`);
  assert.equal(card.symbols.length + card.hiddenSymbolCount, 300);
  const rows = card.symbols.map((s) => s.name);
  for (const name of ['s295', 's296', 's297', 's298', 's299']) assert.ok(rows.includes(name), name);
  const linesOfRows = card.symbols.map((s) => s.line);
  assert.deepEqual(linesOfRows, [...linesOfRows].sort((a, b) => a - b), 'rows are in file order');

  const rowIds = new Set(card.symbols.map((s) => s.id));
  assert.ok(view.edges.every((e) => !e.targetSymbolId || rowIds.has(e.targetSymbolId)));
  assert.equal(view.edges.reduce((sum, e) => sum + e.weight, 0), 300);
});

// ---------------------------------------------------------------------------
// 5. Large repositories and revealing
// ---------------------------------------------------------------------------

const READABLE = 200;

test('a small graph starts with every folder open', () => {
  assert.equal(initialCollapsed(appGraph()).size, 0);
});

test('large repositories start folded, with few cards that still account for every file', () => {
  const shapes = {
    'many packages below one folder': largeGraph(50, 40),
    'many top-level folders': largeGraph(60, 30, ''),
    'one flat folder': largeGraph(1, 2000, 'src/'),
  };
  for (const [shape, graph] of Object.entries(shapes)) {
    const view = deriveView(graph, state({ collapsed: initialCollapsed(graph) }));
    assert.ok(view.nodes.length >= 1 && view.nodes.length <= READABLE, `${shape}: ${view.nodes.length} cards`);
    assert.ok(view.nodes.some((n) => n.type === 'folder'), shape);
    assert.equal(representedFiles(view), graph.files.length, shape);
  }
});

test('a large repository with every file in its root starts folded too', () => {
  const graph = repo(Array.from({ length: 2000 }, (_, i) => file(`f${i}.ts`)));
  const view = deriveView(graph, state({ collapsed: initialCollapsed(graph) }));
  assert.ok(view.nodes.length <= READABLE, `${view.nodes.length} cards`);
  assert.equal(representedFiles(view), 2000);
});

test('opening a folder of a large repository does not pour out everything below it', () => {
  const graph = largeGraph(50, 40);
  const opened = expandFolder(graph, new Set(['packages']), 'packages');
  const view = deriveView(graph, state({ collapsed: opened }));
  assert.ok(!folderCard(view, 'packages'), 'the folder itself is open');
  assert.ok(view.nodes.length > 1 && view.nodes.length <= READABLE, `${view.nodes.length} cards`);
  assert.equal(representedFiles(view), 2000);
});

test('revealing a file opens its folders and leaves the others closed', () => {
  const graph = largeGraph(50, 40);
  const collapsed = revealFile(graph, new Set(['packages']), 'packages/p7/f3.ts');
  const view = deriveView(graph, state({ collapsed }));
  assert.ok(cardOf(view, 'packages/p7/f3.ts'));
  assert.ok(folderCard(view, 'packages/p8'));
  assert.equal(fileCards(view).length, 40);
});

test('revealing a file only opens what hides it', () => {
  const graph = appGraph();
  const collapsed = revealFile(graph, new Set(['src/lib', 'electron']), 'src/lib/a.ts');
  assert.deepEqual([...collapsed], ['electron']);
  assert.deepEqual([...revealFile(graph, collapsed, 'main.ts')], ['electron']);
});

test('revealing a search hit leaves a scope that excludes it and lists its symbol', () => {
  const graph = appGraph();
  const before = state({ scope: 'src/ui', collapsed: new Set(['src/lib', 'electron']) });
  const target = { fileId: 'src/lib/a.ts', symbolId: 'src/lib/a.ts#a' };
  const view = deriveView(graph, revealInView(graph, before, target));
  const card = cardOf(view, 'src/lib/a.ts');
  assert.ok(card, 'the file is on the canvas');
  assert.deepEqual(card.symbols.map((s) => s.name), ['a']);
});

test('revealing a file that is already visible changes nothing', () => {
  const graph = appGraph();
  const before = state({ scope: 'src', collapsed: new Set(['src/old']), show: show({ imports: true }) });
  assert.deepEqual(revealInView(graph, before, { fileId: 'src/lib/a.ts' }), before);
});

test('revealing a symbol that an open card has no room for puts that symbol on the canvas', () => {
  const symbols = Array.from({ length: 300 }, (_, i) => ({ name: `s${i}`, exported: i < 295 }));
  const graph = repo([file('big.ts', symbols)]);
  const target = { fileId: 'big.ts', symbolId: 'big.ts#s299' };
  const next = revealInView(graph, state(), target);
  const view = deriveView(graph, { ...next, focus: { ...target, hops: 1 } });
  assert.ok(cardOf(view, 'big.ts').symbols.some((s) => s.name === 's299'));
});

// ---------------------------------------------------------------------------
// 6. Search and inspector
// ---------------------------------------------------------------------------

test('search finds files and functions in any letter case', () => {
  const graph = appGraph();
  const button = searchGraph(graph, 'BUTTON');
  assert.ok(button.some((h) => h.fileId === 'src/ui/Button.ts' && !h.symbolId));
  assert.ok(button.some((h) => h.symbolId === 'src/ui/Button.ts#Button'));
  assert.ok(searchGraph(graph, 'users').some((h) => h.symbolId === 'server/users.ts#GET /users'));
  assert.ok(searchGraph(graph, 'src/old').some((h) => h.fileId === 'src/old/dead.ts'));
  assert.deepEqual(searchGraph(graph, 'no-such-thing'), []);
  assert.deepEqual(searchGraph(graph, '   '), []);
});

test('search puts an exact name before a prefix, and a prefix before a match inside a name', () => {
  const graph = repo([
    file('one.ts', ['reload', 'loadAll', 'load']),
    file('two.ts', ['preload']),
  ]);
  const names = searchGraph(graph, 'load').map((h) => h.symbolId?.split('#')[1]);
  assert.deepEqual(names.slice(0, 2), ['load', 'loadAll']);
  assert.deepEqual(sorted(names.slice(2)), ['preload', 'reload']);
});

test('a limited search keeps the best match, wherever it is in the repository', () => {
  const files = Array.from({ length: 100 }, (_, i) => file(`f${i}.ts`, [`my_parse_${i}`]));
  const graph = repo([...files, file('z.ts', ['parse'])]);
  const hits = searchGraph(graph, 'parse', 5);
  assert.equal(hits.length, 5);
  assert.equal(hits[0].symbolId, 'z.ts#parse');
});

test('inspecting a file lists its exports, callers, callees, and call sites', () => {
  const graph = appGraph();
  graph.edges[0].callSites = [{ line: 12, column: 5, snippet: 'App()' }];
  const result = inspect(graph, { fileId: 'src/ui/App.ts' });

  assert.equal(result.file.id, 'src/ui/App.ts');
  assert.equal(result.symbol, undefined);
  assert.deepEqual(result.exports.map((s) => s.name), ['App', 'save']);

  assert.equal(result.callers.length, 1);
  const [caller] = result.callers;
  assert.equal(caller.fileId, 'main.ts');
  assert.equal(caller.symbolId, 'main.ts#boot');
  assert.equal(caller.label, 'boot');
  assert.equal(caller.relPath, 'main.ts');
  assert.deepEqual(caller.sites, [
    { filePath: '/repo/main.ts', line: 12, column: 5, snippet: 'App()' },
  ]);

  assert.deepEqual(sorted(result.callees.map((c) => `${c.kind} ${c.label}`)), [
    'call Button',
    'call a',
    'http GET /users',
    'ipc settings:get',
  ]);
  const button = result.callees.find((c) => c.label === 'Button');
  assert.equal(button.relPath, 'src/ui/Button.ts');
  assert.equal(button.weight, 3);
  assert.equal(button.sites.length, 3);
  assert.ok(button.sites.every((s) => s.filePath === '/repo/src/ui/App.ts'), 'calls are made in App.ts');
});

test('inspecting a symbol lists only its own callers and callees', () => {
  const graph = appGraph();
  const save = inspect(graph, { fileId: 'src/ui/App.ts', symbolId: 'src/ui/App.ts#save' });
  assert.equal(save.symbol.name, 'save');
  assert.deepEqual(save.callers, []);
  assert.deepEqual(sorted(save.callees.map((c) => c.label)), ['GET /users', 'a']);
});

test('the inspector names the file when the other end has no function, and marks cycles', () => {
  const { callers, callees } = inspect(appGraph(), { fileId: 'src/lib/b.ts' });
  assert.deepEqual([...callers, ...callees].map((l) => l.label), ['a.ts', 'a.ts']);
  assert.ok([...callers, ...callees].every((l) => l.isCycle));
});

test('inspecting a file that is gone after a refresh gives nothing', () => {
  assert.equal(inspect(appGraph(), { fileId: 'src/gone.ts' }), null);
});

// ---------------------------------------------------------------------------
// 7. Open editors and agents
// ---------------------------------------------------------------------------

const editor = (filePath) => ({
  kind: 'editor',
  id: `e:${filePath}`,
  tabId: 't',
  label: '',
  filePath,
  dirty: false,
  minimized: false,
  createdAt: 0,
});
const terminal = (cwd, cliKind, overrides = {}) => ({
  kind: 'terminal',
  id: `t:${cwd}:${cliKind}`,
  tabId: 't',
  label: '',
  cwd,
  cliKind,
  command: '',
  permittedPaths: [],
  status: 'running',
  minimized: false,
  createdAt: 0,
  restartCount: 0,
  lineage: { kind: 'solo' },
  viewMode: 'terminal',
  ...overrides,
});

test('badges name open files and agent folders relative to the graph', () => {
  const badges = deriveBadges('/repo', [
    editor('/repo/src/ui/App.ts'),
    editor('/repo-old/src/x.ts'),
    editor('/elsewhere/y.ts'),
    terminal('/repo', 'claude'),
    terminal('/repo/src/lib', 'codex'),
    terminal('/repo/src/lib', 'agy'),
    terminal('/repo-old', 'claude'),
    terminal('/', 'claude'),
    { kind: 'graph', id: 'g', tabId: 't', label: '', rootDir: '/repo', minimized: false, createdAt: 0 },
  ]);
  assert.deepEqual([...badges.openFiles], ['src/ui/App.ts']);
  assert.deepEqual(sorted(badges.agents.keys()), [ROOT_FOLDER, 'src/lib']);
  assert.deepEqual(badges.agents.get(ROOT_FOLDER), ['claude']);
  assert.deepEqual(sorted(badges.agents.get('src/lib')), ['agy', 'codex']);
});

test('badges work with Windows paths', () => {
  const badges = deriveBadges('C:\\work\\repo', [
    editor('C:\\work\\repo\\src\\ui\\App.ts'),
    editor('C:\\work\\repo2\\src\\x.ts'),
    terminal('C:\\work\\repo\\src\\lib', 'claude'),
    terminal('C:\\work\\repo', 'codex'),
  ]);
  assert.deepEqual([...badges.openFiles], ['src/ui/App.ts']);
  assert.deepEqual(badges.agents.get('src/lib'), ['claude']);
  assert.deepEqual(badges.agents.get(ROOT_FOLDER), ['codex']);
});

test('only running agents get a badge, and an overlord shell counts as claude', () => {
  const badges = deriveBadges('/repo', [
    terminal('/repo/a', 'shell'),
    terminal('/repo/b', 'custom'),
    terminal('/repo/c', 'claude', { status: 'exited', exitCode: 0 }),
    terminal('/repo/d', 'shell', { lineage: { kind: 'overlord' } }),
    terminal('/repo/e', 'codex', { lineage: { kind: 'spawned', overlordId: 'x' } }),
    terminal('/repo/f', 'agy', { minimized: true }),
  ]);
  assert.deepEqual(Object.fromEntries(badges.agents), { d: ['claude'], e: ['codex'], f: ['agy'] });
});

test('two terminals of the same agent in one folder give one badge', () => {
  const { agents } = deriveBadges('/repo', [
    terminal('/repo/src', 'claude'),
    terminal('/repo/src', 'claude', { id: 'second' }),
  ]);
  assert.deepEqual(agents.get('src'), ['claude']);
});

test('a closed folder also shows the agents of the folders inside it', () => {
  const agents = new Map([
    ['src', ['claude']],
    ['src/lib', ['codex']],
    ['src/lib/deep', ['claude']],
    ['src2', ['agy']],
  ]);
  assert.deepEqual(agentsAt(agents, 'src', false), ['claude']);
  assert.deepEqual(sorted(agentsAt(agents, 'src', true)), ['claude', 'codex']);
  assert.deepEqual(agentsAt(agents, 'electron', true), []);
});

test('agents whose folder has no box on the canvas are listed apart', () => {
  const graph = repo([file('src/lib/a.ts'), file('web/b.ts')]);
  const agents = new Map([
    [ROOT_FOLDER, ['claude']],
    ['src/lib', ['codex']],
    ['web/inner', ['agy']],
    ['docs', ['codex']],
  ]);
  const view = deriveView(graph, state({ collapsed: new Set(['web']) }));
  const off = agentsOffCanvas(agents, view).map((a) => `${a.folder}: ${a.kinds}`);
  assert.deepEqual(sorted(off), ['.: claude', 'docs: codex']);
});

test('agents in a folder that only holds other folders show on its box, not apart as well', () => {
  const graph = repo([file('src/ui/a.ts'), file('src/lib/b.ts')]);
  const agents = new Map([['src', ['claude']]]);
  const apart = (overrides) =>
    agentsOffCanvas(agents, deriveView(graph, state(overrides))).map((a) => a.folder);
  assert.deepEqual(apart({}), []);
  assert.deepEqual(apart({ collapsed: new Set(['src/ui', 'src/lib']) }), []);
  assert.deepEqual(apart({ scope: 'src/ui' }), ['src'], 'a folder above the scope has no box');
});

// ---------------------------------------------------------------------------
// 8. Layout
// ---------------------------------------------------------------------------

const overlaps = (a, b) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Absolute boxes of every card, after checking nested containment and that no siblings or cards overlap. */
function checkedLayout(view, direction) {
  const layout = layoutGraph(view, direction);
  const cards = new Map();
  const siblingsByContainer = new Map([[null, []]]);
  for (const folder of layout.groups.keys()) siblingsByContainer.set(folder, []);

  for (const [folder, box] of layout.groups) {
    assert.ok([box.x, box.y, box.width, box.height].every(Number.isFinite), `box ${folder}`);
    const parent = layout.groupParents.get(folder) ?? null;
    if (parent !== null) {
      const parentBox = layout.groups.get(parent);
      assert.ok(parentBox, `parent box ${parent} exists for ${folder}`);
      assert.ok(
        box.x >= 0 && box.y >= 0 && box.x + box.width <= parentBox.width && box.y + box.height <= parentBox.height,
        `folder box ${folder} lies inside ${parent}`
      );
    }
    siblingsByContainer.get(parent).push([`box ${folder}`, box]);
  }

  for (const node of view.nodes) {
    const box = layout.nodes.get(node.id);
    assert.ok(box, `${node.id} has a place`);
    assert.ok([box.x, box.y, box.width, box.height].every(Number.isFinite), node.id);
    const parent = layout.nodeParents.get(node.id) ?? null;
    if (node.type === 'file') {
      assert.equal(parent, node.folder, `${node.id} belongs to its folder box`);
    }
    if (parent !== null) {
      const parentBox = layout.groups.get(parent);
      assert.ok(parentBox, `${parent} has a box`);
      assert.ok(
        box.x >= 0 && box.y >= 0 && box.x + box.width <= parentBox.width && box.y + box.height <= parentBox.height,
        `${node.id} lies inside its folder box ${parent}`
      );
    }
    siblingsByContainer.get(parent).push([node.id, box]);
    cards.set(node.id, absoluteNodeBox(layout, node.id));
  }

  for (const boxes of [[...cards], ...siblingsByContainer.values()]) {
    boxes.forEach(([idA, a], i) => {
      for (const [idB, b] of boxes.slice(i + 1)) assert.ok(!overlaps(a, b), `${idA} overlaps ${idB}`);
    });
  }
  return cards;
}

test('no cards or folder boxes overlap in either direction', () => {
  const large = largeGraph(50, 40);
  const views = [
    deriveView(appGraph(), INITIAL_VIEW),
    deriveView(appGraph(), state({ expandedCards: new Set(['src/ui/App.ts', 'src/lib/a.ts']) })),
    deriveView(appGraph(), state({ collapsed: new Set(['src/lib', 'electron']) })),
    deriveView(large, state({ collapsed: initialCollapsed(large) })),
  ];
  for (const view of views) {
    for (const direction of ['LR', 'TB']) checkedLayout(view, direction);
  }
});

test('an open card is tall enough for its rows', () => {
  const view = deriveView(appGraph(), state({ expandedCards: new Set(['src/ui/App.ts']) }));
  const { nodes } = layoutGraph(view, 'LR');
  const card = cardOf(view, 'src/ui/App.ts');
  const open = nodes.get(card.id);
  assert.ok(open.height >= CARD_HEIGHT + card.symbols.length * SYMBOL_ROW_HEIGHT);
  assert.equal(open.width, CARD_WIDTH);
  assert.equal(nodes.get(cardOf(view, 'src/ui/Button.ts').id).height, CARD_HEIGHT);
});

test('callers come before what they call: left to right, or top to bottom', () => {
  const chain = deriveView(chainGraph(), INITIAL_VIEW);
  const acrossFolders = deriveView(
    repo([file('x/a.ts'), file('y/b.ts')], [edge('x/a.ts', 'y/b.ts')]),
    INITIAL_VIEW
  );
  for (const [direction, axis, size] of [['LR', 'x', 'width'], ['TB', 'y', 'height']]) {
    for (const view of [chain, acrossFolders]) {
      const cards = checkedLayout(view, direction);
      for (const { source, target } of view.edges) {
        const from = cards.get(source);
        assert.ok(from[axis] + from[size] <= cards.get(target)[axis], `${direction} ${source}->${target}`);
      }
    }
  }
});

test('unconnected files are packed in rows, not in one endless line', () => {
  const view = deriveView(repo(Array.from({ length: 60 }, (_, i) => file(`src/f${i}.ts`))), INITIAL_VIEW);
  for (const direction of ['LR', 'TB']) {
    const { groups } = layoutGraph(view, direction);
    const { width, height } = groups.get('src');
    assert.ok(Math.max(width / height, height / width) < 6, `${direction}: ${width} x ${height}`);
  }
});

// The cycles lens is left out: it isolates loops, so it may take other cards away.
test('edge filters, highlighting lenses, and focus never move a card', () => {
  const graph = appGraph({ 'src/lib/a.ts': { gitStatus: 'M' } });
  const place = (overrides, direction) =>
    layoutGraph(deriveView(graph, state({ collapsed: new Set(['electron']), ...overrides })), direction);
  const variants = [
    { show: { calls: false, apis: false, imports: false, cycles: false } },
    { show: { calls: true, apis: true, imports: true, cycles: true } },
    { lens: 'unused' },
    { lens: 'impact' },
    { focus: { fileId: 'src/lib/a.ts', hops: 1 } },
  ];
  for (const direction of ['LR', 'TB']) {
    const base = place({}, direction);
    for (const variant of variants) {
      assert.deepEqual(place(variant, direction), base, `${direction} ${JSON.stringify(variant)}`);
    }
  }
});

function cardPorts(x, y, width = CARD_WIDTH, height = CARD_HEIGHT) {
  return [
    { side: 'top', x: x + width / 2, y },
    { side: 'right', x: x + width, y: y + height / 2 },
    { side: 'bottom', x: x + width / 2, y: y + height },
    { side: 'left', x, y: y + height / 2 },
  ];
}

function symbolPorts(x, y, width = CARD_WIDTH) {
  return [
    { side: 'left', x, y },
    { side: 'right', x: x + width, y },
  ];
}

test('pickNearestPorts: connects out of the nearest facing side in all four cardinal directions', () => {
  const origin = cardPorts(0, 0);
  const cases = [
    ['right', cardPorts(272, 0), 'right', 'left'],
    ['left', cardPorts(-272, 0), 'left', 'right'],
    ['below', cardPorts(0, 82), 'bottom', 'top'],
    ['above', cardPorts(0, -82), 'top', 'bottom'],
  ];
  for (const [label, target, expectedSource, expectedTarget] of cases) {
    const picked = pickNearestPorts(origin, target, 'LR');
    assert.equal(picked.source.side, expectedSource, `${label} source`);
    assert.equal(picked.target.side, expectedTarget, `${label} target`);
  }
});

test('pickNearestPorts: stacked staggered cards use bottom->top rather than looping backward', () => {
  const picked = pickNearestPorts(cardPorts(0, 0), cardPorts(100, 82), 'LR');
  assert.equal(picked.source.side, 'bottom');
  assert.equal(picked.target.side, 'top');
});

test('pickNearestPorts: diagonal ties follow the layout direction', () => {
  const a = cardPorts(0, 0);
  const b = cardPorts(180, 120);
  const lr = pickNearestPorts(a, b, 'LR');
  assert.equal(lr.source.side, 'right');
  assert.equal(lr.target.side, 'top');
  const tb = pickNearestPorts(a, b, 'TB');
  assert.equal(tb.source.side, 'bottom');
  assert.equal(tb.target.side, 'left');
});

test('pickNearestPorts: symbol rows exit left or right toward the target component', () => {
  const sym = symbolPorts(272, 120);
  const toLeft = pickNearestPorts(sym, cardPorts(0, 90), 'LR');
  assert.equal(toLeft.source.side, 'left');
  assert.equal(toLeft.target.side, 'right');

  const toRight = pickNearestPorts(sym, cardPorts(544, 90), 'LR');
  assert.equal(toRight.source.side, 'right');
  assert.equal(toRight.target.side, 'left');

  const toDirectlyBelow = pickNearestPorts(symbolPorts(0, 200), cardPorts(0, 340), 'LR');
  assert.equal(toDirectlyBelow.source.side, toDirectlyBelow.target.side);
  assert.ok(toDirectlyBelow.source.side === 'left' || toDirectlyBelow.source.side === 'right');
});

test('pickNearestPorts: the two directions of a two-way connection meet the cards at different points', () => {
  const a = cardPorts(0, 0);
  const placements = { right: [272, 0], left: [-272, 0], below: [0, 120], above: [0, -120], diagonal: [300, 200] };
  for (const [label, [x, y]] of Object.entries(placements)) {
    const b = cardPorts(x, y);
    for (const direction of ['LR', 'TB']) {
      const there = pickNearestPorts(a, b, direction, true);
      const back = pickNearestPorts(b, a, direction, true);
      for (const [p, q] of [[there.source, back.target], [there.target, back.source]]) {
        assert.ok(Math.hypot(p.x - q.x, p.y - q.y) >= 8, `${label} ${direction}`);
      }
    }
  }
});

test('pickNearestPorts: overlapping cards still resolve cleanly', () => {
  const picked = pickNearestPorts(cardPorts(0, 0), cardPorts(50, 20), 'LR');
  assert.ok(['top', 'right', 'bottom', 'left'].includes(picked.source.side));
  assert.ok(['top', 'right', 'bottom', 'left'].includes(picked.target.side));
});

test('layoutGraph: untangles cross-folder connectors to zero crossings and zero card overlaps', () => {
  const graph = repo(
    [
      file('a/f1.ts'),
      file('a/f2.ts'),
      file('a/f3.ts'),
      file('a/f4.ts'),
      file('b/g1.ts'),
      file('b/g2.ts'),
      file('b/g3.ts'),
      file('b/g4.ts'),
    ],
    [
      edge('a/f1.ts', 'b/g3.ts'),
      edge('a/f2.ts', 'b/g1.ts'),
      edge('a/f3.ts', 'b/g4.ts'),
      edge('a/f4.ts', 'b/g2.ts'),
    ]
  );
  const view = deriveView(graph, INITIAL_VIEW);
  for (const direction of ['LR', 'TB']) {
    checkedLayout(view, direction);
    const metrics = measureLayoutCrossings(view, layoutGraph(view, direction), direction);
    assert.equal(metrics.crossings, 0, `${direction} crossings`);
    assert.equal(metrics.cardOverlaps, 0, `${direction} cardOverlaps`);
  }
});

test('layoutGraph: aligns outer folders and inner cards to eliminate crossings across three ranks', () => {
  const graph = repo(
    [
      file('entry/a.ts'),
      file('entry/b.ts'),
      file('entry/c.ts'),
      file('m1/x.ts'),
      file('m2/x.ts'),
      file('m3/x.ts'),
      file('sink/s1.ts'),
      file('sink/s2.ts'),
      file('sink/s3.ts'),
    ],
    [
      edge('entry/a.ts', 'm3/x.ts'),
      edge('entry/b.ts', 'm1/x.ts'),
      edge('entry/c.ts', 'm2/x.ts'),
      edge('m3/x.ts', 'sink/s2.ts'),
      edge('m1/x.ts', 'sink/s3.ts'),
      edge('m2/x.ts', 'sink/s1.ts'),
    ]
  );
  const view = deriveView(graph, INITIAL_VIEW);
  for (const direction of ['LR', 'TB']) {
    checkedLayout(view, direction);
    const metrics = measureLayoutCrossings(view, layoutGraph(view, direction), direction);
    assert.equal(metrics.crossings, 0, `${direction} crossings`);
    assert.equal(metrics.cardOverlaps, 0, `${direction} cardOverlaps`);
  }
});

test('layoutGraph: orders intra-folder fan-out to align with external targets', () => {
  const graph = repo(
    [
      file('app/root.ts'),
      file('app/a.ts'),
      file('app/b.ts'),
      file('app/c.ts'),
      file('ext1/t.ts'),
      file('ext2/t.ts'),
      file('ext3/t.ts'),
    ],
    [
      edge('app/root.ts', 'app/a.ts'),
      edge('app/root.ts', 'app/b.ts'),
      edge('app/root.ts', 'app/c.ts'),
      edge('app/a.ts', 'ext3/t.ts'),
      edge('app/b.ts', 'ext1/t.ts'),
      edge('app/c.ts', 'ext2/t.ts'),
    ]
  );
  const view = deriveView(graph, INITIAL_VIEW);
  for (const direction of ['LR', 'TB']) {
    checkedLayout(view, direction);
    const metrics = measureLayoutCrossings(view, layoutGraph(view, direction), direction);
    assert.equal(metrics.crossings, 0, `${direction} crossings`);
    assert.equal(metrics.cardOverlaps, 0, `${direction} cardOverlaps`);
  }
});

test('layoutGraph: opening a folder keeps both open and collapsed subfolders inside its border', () => {
  const graph = appGraph();
  const view = deriveView(graph, state({ collapsed: new Set(['src/lib']) }));
  for (const direction of ['LR', 'TB']) {
    checkedLayout(view, direction);
    const layout = layoutGraph(view, direction);
    assert.ok(layout.groups.has('src'), `${direction}: src has a parent folder border`);
    assert.equal(layout.groupParents.get('src/ui'), 'src');
    assert.equal(layout.groupParents.get('src/old'), 'src');
    assert.equal(layout.nodeParents.get(folderNodeId('src/lib')), 'src');

    const srcAbs = absoluteGroupBox(layout, 'src');
    for (const childAbs of [
      absoluteGroupBox(layout, 'src/ui'),
      absoluteGroupBox(layout, 'src/old'),
      absoluteNodeBox(layout, folderNodeId('src/lib')),
    ]) {
      assert.ok(
        childAbs.x >= srcAbs.x &&
          childAbs.y >= srcAbs.y &&
          childAbs.x + childAbs.width <= srcAbs.x + srcAbs.width &&
          childAbs.y + childAbs.height <= srcAbs.y + srcAbs.height,
        `${direction}: subfolder lies within src border`
      );
    }
  }
});

test('layoutGraph: opening a large parent folder wraps all collapsed child folders inside its border', () => {
  const graph = largeGraph(12, 5);
  const opened = expandFolder(graph, new Set(['packages']), 'packages');
  const view = deriveView(graph, state({ collapsed: opened }));
  for (const direction of ['LR', 'TB']) {
    checkedLayout(view, direction);
    const layout = layoutGraph(view, direction);
    assert.ok(layout.groups.has('packages'));
    for (let i = 0; i < 12; i++) {
      assert.equal(layout.nodeParents.get(folderNodeId(`packages/p${i}`)), 'packages');
    }
  }
});

test('layoutGraph: scoping to a subfolder does not create borders for folders above the scope', () => {
  const graph = repo([file('src/modules/graph/a.ts'), file('src/modules/terminal/b.ts')]);
  const view = deriveView(graph, state({ scope: 'src/modules' }));
  checkedLayout(view, 'LR');
  const layout = layoutGraph(view, 'LR');
  assert.ok(!layout.groups.has('src'));
  assert.ok(layout.groups.has('src/modules'));
  assert.equal(layout.groupParents.get('src/modules'), undefined);
  assert.equal(layout.groupParents.get('src/modules/graph'), 'src/modules');
  assert.equal(layout.groupParents.get('src/modules/terminal'), 'src/modules');
});

test('pickNearestPorts: attaches straight along a stretched card border span', () => {
  const source = cardPorts(0, 0);
  const stretchedWide = [
    { side: 'top', x: 350, y: 120, min: PORT_INSET, max: 700 - PORT_INSET },
    { side: 'right', x: 700, y: 149 },
    { side: 'bottom', x: 350, y: 178, min: PORT_INSET, max: 700 - PORT_INSET },
    { side: 'left', x: 0, y: 149 },
  ];
  const tb = pickNearestPorts(source, stretchedWide, 'TB');
  assert.equal(tb.source.side, 'bottom');
  assert.equal(tb.target.side, 'top');
  assert.equal(tb.source.x, CARD_WIDTH / 2);
  assert.equal(tb.target.x, CARD_WIDTH / 2);

  const stretchedTall = [
    { side: 'top', x: 378, y: 0 },
    { side: 'right', x: 484, y: 150, min: PORT_INSET, max: 300 - PORT_INSET },
    { side: 'bottom', x: 378, y: 300 },
    { side: 'left', x: 272, y: 150, min: PORT_INSET, max: 300 - PORT_INSET },
  ];
  const lr = pickNearestPorts(source, stretchedTall, 'LR');
  assert.equal(lr.source.side, 'right');
  assert.equal(lr.target.side, 'left');
  assert.equal(lr.source.y, CARD_HEIGHT / 2);
  assert.equal(lr.target.y, CARD_HEIGHT / 2);
});

test('layoutGraph: stretches hub cards along the cross-axis to untangle multi-caller fans', () => {
  const graph = repo(
    [
      file('src/mod/a.ts'),
      file('src/mod/b.ts'),
      file('src/mod/c.ts'),
      file('src/mod/d.ts'),
      file('src/core/hub.ts'),
    ],
    [
      edge('src/mod/a.ts', 'src/core/hub.ts'),
      edge('src/mod/b.ts', 'src/core/hub.ts'),
      edge('src/mod/c.ts', 'src/core/hub.ts'),
      edge('src/mod/d.ts', 'src/core/hub.ts'),
    ]
  );
  const view = deriveView(graph, INITIAL_VIEW);

  checkedLayout(view, 'TB');
  const tbLayout = layoutGraph(view, 'TB');
  const tbHub = absoluteNodeBox(tbLayout, 'src/core/hub.ts');
  assert.ok(tbHub.stretchedX);
  assert.ok(tbHub.width > CARD_WIDTH + 200);
  const tbMetrics = measureLayoutCrossings(view, tbLayout, 'TB');
  assert.equal(tbMetrics.crossings, 0);
  assert.equal(tbMetrics.cardOverlaps, 0);

  checkedLayout(view, 'LR');
  const lrLayout = layoutGraph(view, 'LR');
  const lrHub = absoluteNodeBox(lrLayout, 'src/core/hub.ts');
  assert.ok(lrHub.stretchedY);
  assert.ok(lrHub.height > CARD_HEIGHT + 100);
  const lrMetrics = measureLayoutCrossings(view, lrLayout, 'LR');
  assert.equal(lrMetrics.crossings, 0);
  assert.equal(lrMetrics.cardOverlaps, 0);
});

test('layoutGraph: stretched cards keep the usual gap to every other card in their folder', () => {
  const at = (n) => `src/f${n}.ts`;
  const links = [[9, 6], [5, 0], [3, 0], [5, 1], [6, 0], [3, 4], [3, 2], [3, 1], [1, 4]];
  const graph = repo(
    Array.from({ length: 10 }, (_, i) => file(at(i))),
    links.map(([from, to]) => edge(at(from), at(to)))
  );
  const cards = [...checkedLayout(deriveView(graph, INITIAL_VIEW), 'LR')];
  assert.ok(cards.some(([, box]) => box.stretchedX || box.stretchedY));
  cards.forEach(([idA, a], i) => {
    for (const [idB, b] of cards.slice(i + 1)) {
      const gap = Math.max(a.x - b.x - b.width, b.x - a.x - a.width, a.y - b.y - b.height, b.y - a.y - a.height);
      assert.ok(gap >= 23.5, `${idA} is ${gap}px from ${idB}`);
    }
  });
});

test('layoutGraph: leaves simple trees unstretched and caps huge hubs', () => {
  const tree = deriveView(
    repo([file('src/p.ts'), file('src/l.ts'), file('src/r.ts')], [edge('src/p.ts', 'src/l.ts'), edge('src/p.ts', 'src/r.ts')]),
    INITIAL_VIEW
  );
  assert.equal(checkedLayout(tree, 'TB').get('src/p.ts').width, CARD_WIDTH);
  assert.equal(checkedLayout(tree, 'LR').get('src/p.ts').height, CARD_HEIGHT);

  const callers = Array.from({ length: 10 }, (_, i) => file(`src/f${i}.ts`));
  const hugeHub = deriveView(
    repo([...callers, file('src/hub.ts')], callers.map((f) => edge(f.id, 'src/hub.ts'))),
    INITIAL_VIEW
  );
  const tbHub = checkedLayout(hugeHub, 'TB').get('src/hub.ts');
  assert.ok(tbHub.stretchedX);
  assert.ok(tbHub.width <= 920);
  const lrHub = checkedLayout(hugeHub, 'LR').get('src/hub.ts');
  assert.ok(lrHub.stretchedY);
  assert.ok(lrHub.height <= 480);
});

// ---------------------------------------------------------------------------
// 9. HostClient
// ---------------------------------------------------------------------------

test('createHostClient: graph methods degrade gracefully when the preload bridge omits them', async () => {
  const host = createHostClient({ platform: 'darwin', backdrop: 'vibrancy' });
  const built = await host.graph.build({ rootDir: '/repo' });
  assert.equal(built.ok, false);
  assert.equal(built.cancelled, false);
  assert.ok(built.error.length > 0);
  assert.equal(await host.graph.cancel('/repo'), undefined);
  assert.equal(await host.graph.getCached('/repo'), null);
  const unsubscribe = host.graph.onProgress(() => {});
  assert.doesNotThrow(() => unsubscribe());
});

test('createHostClient: graph methods pass through to the preload bridge', async () => {
  const calls = [];
  const listeners = new Set();
  const graph = chainGraph();
  const host = createHostClient({
    platform: 'darwin',
    backdrop: 'vibrancy',
    buildGraph: async (opts) => {
      calls.push(['build', opts]);
      return { ok: true, graph };
    },
    cancelGraph: async (rootDir) => {
      calls.push(['cancel', rootDir]);
    },
    getCachedGraph: async (rootDir) => {
      calls.push(['getCached', rootDir]);
      return { graph, stale: true };
    },
    onGraphProgress: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  });

  assert.deepEqual(await host.graph.build({ rootDir: '/repo', maxFiles: 50 }), { ok: true, graph });
  assert.deepEqual(await host.graph.getCached('/repo'), { graph, stale: true });
  await host.graph.cancel('/repo');
  assert.deepEqual(calls, [
    ['build', { rootDir: '/repo', maxFiles: 50 }],
    ['getCached', '/repo'],
    ['cancel', '/repo'],
  ]);

  const received = [];
  const unsubscribe = host.graph.onProgress((event) => received.push(event));
  const event = { rootDir: '/repo', stage: 'python', message: 'Parsing' };
  for (const listener of listeners) listener(event);
  assert.deepEqual(received, [event]);
  unsubscribe();
  assert.equal(listeners.size, 0);
});
