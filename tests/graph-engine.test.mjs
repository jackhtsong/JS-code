import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { GraphService } from '../dist-electron/graph/graphService.js';

// Expected values come from graphspec.md. Lines and columns are 1-based, as `editor:open` takes them.

const execFileAsync = promisify(execFile);
const NO_PYTHON = 'jscode-no-such-python';

async function runGit(cwd, args) {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout;
}

async function createTempDir(t) {
  // realpath, because macOS's tmpdir is itself behind a symlink.
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jscode-graph-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writeFiles(root, files) {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(root, relPath);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, Array.isArray(content) ? content.join('\n') + '\n' : content);
  }
}

async function createRepo(t, files) {
  const dir = await createTempDir(t);
  await runGit(dir, ['init', '-q']);
  await runGit(dir, ['config', 'user.name', 'Test User']);
  await runGit(dir, ['config', 'user.email', 'test@example.com']);
  await writeFiles(dir, files);
  await runGit(dir, ['add', '-A']);
  await runGit(dir, ['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'initial']);
  return dir;
}

function createService(t, ...args) {
  const service = new GraphService(...args);
  t.after(() => service.cancelAll());
  return service;
}

async function buildDir(t, rootDir, { python, maxFiles } = {}) {
  const service = createService(t, () => {}, ...(python ? [python] : []));
  const result = await service.build({ rootDir, maxFiles });
  assert.equal(result.ok, true, result.error);
  return result.graph;
}

const buildRepo = async (t, files, options) => buildDir(t, await createRepo(t, files), options);

const ids = (graph) => graph.files.map((f) => f.id).sort();

function fileOf(graph, id) {
  const file = graph.files.find((f) => f.id === id);
  assert.ok(file, `no file ${id} in ${ids(graph)}`);
  return file;
}

function symbolOf(graph, id) {
  const all = graph.files.flatMap((f) => f.symbols);
  const symbol = all.find((s) => s.id === id);
  assert.ok(symbol, `no symbol ${id} in ${all.map((s) => s.id)}`);
  return symbol;
}

/** All edges of one kind between two files; the spec allows one per symbol pair. */
const edgesOf = (graph, kind, source, target) =>
  graph.edges.filter((e) => e.kind === kind && e.sourceFileId === source && e.targetFileId === target);

const weightOf = (graph, kind, source, target) =>
  edgesOf(graph, kind, source, target).reduce((sum, e) => sum + e.weight, 0);

const targetsOf = (graph, kind, source, target) =>
  [...new Set(edgesOf(graph, kind, source, target).map((e) => e.targetSymbolId))].sort();

/** File pairs as 'source -> target', so a whole kind can be compared at once. */
const pairs = (graph, kind) =>
  [
    ...new Set(
      graph.edges.filter((e) => e.kind === kind).map((e) => `${e.sourceFileId} -> ${e.targetFileId}`)
    ),
  ].sort();

const cycleSets = (graph) => graph.cycles.map((c) => [...c].sort().join(',')).sort();

function bigRepoFiles(count) {
  const files = {};
  for (let i = 0; i < count; i++) {
    files[`src/m${i}.ts`] = [
      i > 0 ? `import { f${i - 1} } from './m${i - 1}';` : '',
      `export function f${i}(): number { return ${i > 0 ? `f${i - 1}()` : '0'}; }`,
      ...Array.from({ length: 20 }, (_, j) => `export const v${i}_${j} = [${j}].map((x) => x + ${i});`),
    ];
  }
  return files;
}

describe('graph engine', { concurrency: 2 }, () => {
  // -------------------------------------------------------------------------
  // TypeScript and JavaScript
  // -------------------------------------------------------------------------

  test('ts: named, aliased, default and namespace calls link caller to callee', async (t) => {
    const graph = await buildRepo(t, {
      'src/lib.ts': [
        'export function greet(name: string) { return name; }',
        'export default function shout() { return 1; }',
        'export const arrow = () => 2;',
        'function hidden() { return 3; }',
      ],
      'src/caller.ts': [
        "import shoutNow, { greet as hello, arrow } from './lib';",
        "import * as lib from './lib';",
        'export function run() {',
        "  hello('a');",
        "  const again = hello('b');",
        '  shoutNow();',
        '  arrow();',
        "  return lib.greet('c') + again;",
        '}',
      ],
    });

    assert.deepEqual(pairs(graph, 'call'), ['src/caller.ts -> src/lib.ts']);
    assert.deepEqual(pairs(graph, 'import'), ['src/caller.ts -> src/lib.ts']);
    assert.equal(weightOf(graph, 'call', 'src/caller.ts', 'src/lib.ts'), 5);
    assert.deepEqual(targetsOf(graph, 'call', 'src/caller.ts', 'src/lib.ts'), [
      'src/lib.ts#arrow',
      'src/lib.ts#greet',
      'src/lib.ts#shout',
    ]);

    const edges = edgesOf(graph, 'call', 'src/caller.ts', 'src/lib.ts');
    for (const edge of edges) {
      assert.equal(edge.sourceSymbolId, 'src/caller.ts#run');
      assert.equal(edge.weight, edge.callSites.length);
      assert.equal(edge.isCycle, false);
    }
    const sites = edges.flatMap((e) => e.callSites).sort((a, b) => a.line - b.line);
    assert.deepEqual(sites.map((s) => s.line), [4, 5, 6, 7, 8]);
    assert.deepEqual(sites.slice(0, 4).map((s) => s.column), [3, 17, 3, 3]);
    assert.match(sites[0].snippet ?? "hello('a')", /hello\('a'\)/);

    const greet = symbolOf(graph, 'src/lib.ts#greet');
    assert.equal(greet.kind, 'function');
    assert.equal(greet.exported, true);
    assert.equal(greet.fileId, 'src/lib.ts');
    assert.equal(greet.line, 1);
    // The spec does not say whether a symbol starts at `export`, `function` or its name.
    assert.ok([1, 8, 17].includes(greet.column), `column ${greet.column}`);
    assert.equal(symbolOf(graph, 'src/lib.ts#arrow').line, 3);
    assert.equal(fileOf(graph, 'src/lib.ts').symbols.find((s) => s.name === 'hidden')?.exported ?? false, false);
  });

  test('ts: classes, methods, components and hooks', async (t) => {
    const graph = await buildRepo(t, {
      'tsconfig.json': '{ "compilerOptions": { "strict": true, "jsx": "preserve" } }',
      'src/store.ts': [
        'export class Store {',
        '  static open() { return new Store(); }',
        '  save(value: string) { return value; }',
        '}',
      ],
      'src/useThing.ts': ['export function useThing() { return 1; }'],
      'src/Button.tsx': ['export function Button() { return <button />; }'],
      'src/Panel.tsx': [
        "import { Button } from './Button';",
        "import { useThing } from './useThing';",
        "import { Store } from './store';",
        'export const Panel = () => {',
        '  useThing();',
        '  const store = new Store();',
        "  store.save('x');",
        '  Store.open();',
        '  return <div><Button /><Button></Button></div>;',
        '};',
      ],
    });

    assert.deepEqual(pairs(graph, 'call'), [
      'src/Panel.tsx -> src/Button.tsx',
      'src/Panel.tsx -> src/store.ts',
      'src/Panel.tsx -> src/useThing.ts',
    ]);
    // Two elements: a closing tag is not another use.
    assert.equal(weightOf(graph, 'call', 'src/Panel.tsx', 'src/Button.tsx'), 2);
    assert.deepEqual(targetsOf(graph, 'call', 'src/Panel.tsx', 'src/store.ts'), [
      'src/store.ts#Store',
      'src/store.ts#Store.open',
      'src/store.ts#Store.save',
    ]);
    assert.equal(symbolOf(graph, 'src/store.ts#Store').kind, 'class');
    assert.equal(symbolOf(graph, 'src/store.ts#Store.save').kind, 'method');
    assert.equal(symbolOf(graph, 'src/store.ts#Store.save').line, 3);
    assert.equal(symbolOf(graph, 'src/Button.tsx#Button').kind, 'component');
    assert.equal(symbolOf(graph, 'src/Panel.tsx#Panel').kind, 'component');
    assert.equal(symbolOf(graph, 'src/useThing.ts#useThing').kind, 'hook');
  });

  test('ts: calls through barrels resolve to the defining file', async (t) => {
    const graph = await buildRepo(t, {
      'src/lib/add.ts': ['export function add() { return 1; }'],
      'src/lib/sub.ts': ['export function sub() { return 1; }'],
      'src/lib/index.ts': ["export * from './add';", "export { sub as minus } from './sub';"],
      'src/api.ts': ["export * from './lib';"],
      'src/use.ts': ["import { add, minus } from './api';", 'add();', 'minus();'],
    });
    assert.deepEqual(pairs(graph, 'call'), ['src/use.ts -> src/lib/add.ts', 'src/use.ts -> src/lib/sub.ts']);
    assert.deepEqual(targetsOf(graph, 'call', 'src/use.ts', 'src/lib/sub.ts'), ['src/lib/sub.ts#sub']);
    const imports = pairs(graph, 'import');
    for (const pair of [
      'src/api.ts -> src/lib/index.ts',
      'src/lib/index.ts -> src/lib/add.ts',
      'src/lib/index.ts -> src/lib/sub.ts',
      'src/use.ts -> src/api.ts',
    ]) {
      assert.ok(imports.includes(pair), `missing import ${pair} in ${imports}`);
    }
  });

  test('ts: tsconfig path aliases, inherited through extends', async (t) => {
    const graph = await buildRepo(t, {
      'tsconfig.base.json': [
        '{',
        '  // comments and trailing commas are legal here',
        '  "compilerOptions": { "baseUrl": ".", "paths": { "@lib/*": ["src/lib/*"], "~config": ["src/config.ts"], } },',
        '}',
      ],
      'tsconfig.json': '{ "extends": "./tsconfig.base.json", "include": ["src"] }',
      'src/lib/math.ts': ['export function add() { return 1; }'],
      'src/config.ts': ['export function load() { return 1; }'],
      'src/feature/use.ts': ["import { add } from '@lib/math';", "import { load } from '~config';", 'add();', 'load();'],
    });
    const expected = ['src/feature/use.ts -> src/config.ts', 'src/feature/use.ts -> src/lib/math.ts'];
    assert.deepEqual(pairs(graph, 'call'), expected);
    assert.deepEqual(pairs(graph, 'import'), expected);
  });

  test('ts: path aliases in a referenced tsconfig.app.json (the Vite layout)', async (t) => {
    const graph = await buildRepo(t, {
      'tsconfig.json': '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }',
      'tsconfig.app.json':
        '{ "compilerOptions": { "composite": true, "baseUrl": ".", "paths": { "@/*": ["./src/*"] } }, "include": ["src"] }',
      'src/util.ts': ['export function util() { return 1; }'],
      'src/deep/use.ts': ["import { util } from '@/util';", 'util();'],
    });
    assert.deepEqual(pairs(graph, 'call'), ['src/deep/use.ts -> src/util.ts']);
  });

  test('ts: each package in a monorepo uses its own tsconfig aliases', async (t) => {
    const tsconfig = '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] } } }';
    const files = {};
    for (const name of ['a', 'b']) {
      files[`packages/${name}/tsconfig.json`] = tsconfig;
      files[`packages/${name}/src/util.ts`] = ['export function util() { return 1; }'];
      files[`packages/${name}/src/use.ts`] = ["import { util } from '@/util';", 'util();'];
    }
    const graph = await buildRepo(t, files);
    assert.deepEqual(pairs(graph, 'call'), [
      'packages/a/src/use.ts -> packages/a/src/util.ts',
      'packages/b/src/use.ts -> packages/b/src/util.ts',
    ]);
  });

  test('js: ES modules, CommonJS, dynamic import and .js specifiers for .ts files', async (t) => {
    const graph = await buildRepo(t, {
      'esm/lib.mjs': ['export function one() { return 1; }'],
      'esm/use.mjs': ["import { one } from './lib.mjs';", 'one();'],
      'cjs/lib.js': ['function two() { return 2; }', 'module.exports = { two };'],
      'cjs/use.js': ["const { two } = require('./lib');", 'two();'],
      'node/lib.ts': ['export function three() { return 3; }'],
      'node/use.ts': ["import { three } from './lib.js';", 'three();'],
      'lazy/page.ts': ['export const page = 1;'],
      'lazy/use.ts': ["export const load = () => import('./page');"],
    });
    assert.deepEqual(pairs(graph, 'import'), [
      'cjs/use.js -> cjs/lib.js',
      'esm/use.mjs -> esm/lib.mjs',
      'lazy/use.ts -> lazy/page.ts',
      'node/use.ts -> node/lib.ts',
    ]);
    assert.deepEqual(pairs(graph, 'call'), [
      'cjs/use.js -> cjs/lib.js',
      'esm/use.mjs -> esm/lib.mjs',
      'node/use.ts -> node/lib.ts',
    ]);
    assert.equal(fileOf(graph, 'cjs/lib.js').language, 'javascript');
    assert.equal(fileOf(graph, 'node/lib.ts').language, 'typescript');
  });

  test('ts: same-named local functions, comments and strings make no edge', async (t) => {
    const graph = await buildRepo(t, {
      'src/lib.ts': ['export function save() { return 1; }'],
      'src/other.ts': [
        'function save() { return 2; }',
        '// lib.save()',
        "export const text = \"import { save } from './lib'; save()\";",
        'export const value = save();',
      ],
      'src/param.ts': ["import { save } from './lib';", 'export const run = (save: () => void) => save();', 'export { save };'],
    });
    assert.deepEqual(pairs(graph, 'call'), []);
    assert.deepEqual(pairs(graph, 'import'), ['src/param.ts -> src/lib.ts']);
  });

  // -------------------------------------------------------------------------
  // IPC and HTTP boundaries
  // -------------------------------------------------------------------------

  test('ipc: invoke/send callers link to handle/on handlers by channel', async (t) => {
    const graph = await buildRepo(t, {
      'electron/handlers.ts': [
        "import { ipcMain } from 'electron';",
        'export function register() {',
        "  ipcMain.handle('fs:read', async () => 1);",
        "  ipcMain.on('pty:write', () => {});",
        "  ipcMain.handle('never:called', () => 1);",
        '}',
      ],
      'electron/preload.ts': [
        "import { ipcRenderer } from 'electron';",
        'export const api = {',
        "  read: () => ipcRenderer.invoke('fs:read'),",
        "  readAgain: () => ipcRenderer.invoke('fs:read'),",
        "  write: () => ipcRenderer.send('pty:write'),",
        "  missing: () => ipcRenderer.invoke('no:handler'),",
        '};',
      ],
    });
    assert.deepEqual(pairs(graph, 'ipc'), ['electron/preload.ts -> electron/handlers.ts']);
    const [from, to] = ['electron/preload.ts', 'electron/handlers.ts'];
    assert.deepEqual(targetsOf(graph, 'ipc', from, to), [`${to}#fs:read`, `${to}#pty:write`]);
    assert.equal(weightOf(graph, 'ipc', from, to), 3);
    assert.deepEqual(
      edgesOf(graph, 'ipc', from, to).flatMap((e) => e.callSites.map((s) => s.line)).sort(),
      [3, 4, 5]
    );
    const channel = symbolOf(graph, `${to}#fs:read`);
    assert.equal(channel.kind, 'ipc');
    assert.equal(channel.line, 3);
    // Reached over IPC, so not dead code.
    assert.equal(fileOf(graph, to).isUnused, false);
  });

  test('http: Express routes pair with fetch and axios by method and path', async (t) => {
    const graph = await buildRepo(t, {
      'server/users.ts': [
        "import express from 'express';",
        'const app = express();',
        "app.get('/api/users', (req, res) => res.json([]));",
        "app.post('/api/users', (req, res) => res.json({}));",
        "app.get('/api/users/:id', (req, res) => res.json({}));",
        "app.set('view engine', 'x');",
      ],
      'server/any.ts': ["import { Router } from 'express';", 'const router = Router();', "router.all('/api/any', () => {});"],
      'server/remove.ts': [
        "import { Router } from 'express';",
        'const router = Router();',
        "router.delete('/api/items/:id', () => {});",
      ],
      'web/list.ts': ["export const list = () => fetch('/api/users?page=2');"],
      'web/create.ts': ["export const create = () => fetch('/api/users', { method: 'POST', body: '{}' });"],
      'web/one.ts': ['export const one = (id: string) => fetch(`/api/users/${id}`);'],
      'web/full.ts': ["export const full = () => fetch('http://localhost:3000/api/users');"],
      'web/any.ts': ["export const any = () => fetch('/api/any', { method: 'PUT' });"],
      'web/axios.ts': ["import axios from 'axios';", 'export const remove = (id: string) => axios.delete(`/api/items/${id}`);'],
      'web/wrongMethod.ts': ["export const wrong = () => fetch('/api/users', { method: 'DELETE' });"],
      'web/wrongPath.ts': ["export const wrong = () => fetch('/api/other');"],
    });
    assert.deepEqual(pairs(graph, 'http'), [
      'web/any.ts -> server/any.ts',
      'web/axios.ts -> server/remove.ts',
      'web/create.ts -> server/users.ts',
      'web/full.ts -> server/users.ts',
      'web/list.ts -> server/users.ts',
      'web/one.ts -> server/users.ts',
    ]);
    const target = (from, to) => targetsOf(graph, 'http', from, to);
    assert.deepEqual(target('web/list.ts', 'server/users.ts'), ['server/users.ts#GET /api/users']);
    assert.deepEqual(target('web/create.ts', 'server/users.ts'), ['server/users.ts#POST /api/users']);
    assert.deepEqual(target('web/one.ts', 'server/users.ts'), ['server/users.ts#GET /api/users/*']);
    assert.deepEqual(target('web/any.ts', 'server/any.ts'), ['server/any.ts#ANY /api/any']);
    assert.deepEqual(target('web/axios.ts', 'server/remove.ts'), ['server/remove.ts#DELETE /api/items/*']);

    const route = symbolOf(graph, 'server/users.ts#GET /api/users');
    assert.equal(route.kind, 'route');
    assert.equal(route.line, 3);
    assert.deepEqual(
      fileOf(graph, 'server/users.ts').symbols.filter((s) => s.kind === 'route').map((s) => s.name).sort(),
      ['GET /api/users', 'GET /api/users/*', 'POST /api/users']
    );
    assert.equal(fileOf(graph, 'server/users.ts').isEntryPoint, true, 'route handlers are entry points');
  });

  test('http: Fastify and Next.js route handlers', async (t) => {
    const graph = await buildRepo(t, {
      'server/api.ts': [
        "import Fastify from 'fastify';",
        'const fastify = Fastify();',
        "fastify.get('/f/ping', async () => 1);",
        "fastify.route({ method: 'PUT', url: '/f/items/:id', handler: async () => 1 });",
      ],
      'app/api/posts/route.ts': [
        'export async function GET() { return Response.json([]); }',
        'export const POST = async () => Response.json({});',
      ],
      'app/api/posts/[id]/route.ts': ['export async function GET() { return Response.json({}); }'],
      'pages/api/hello.ts': ['export default function handler(req: any, res: any) { res.json({}); }'],
      'web/ping.ts': ["fetch('/f/ping');"],
      'web/put.ts': ["fetch('/f/items/7', { method: 'PUT' });"],
      'web/posts.ts': ["fetch('/api/posts');", "fetch('/api/posts', { method: 'POST' });"],
      'web/post.ts': ['export const post = (id: string) => fetch(`/api/posts/${id}`);'],
      'web/hello.ts': ["fetch('/api/hello');"],
    });
    assert.deepEqual(pairs(graph, 'http'), [
      'web/hello.ts -> pages/api/hello.ts',
      'web/ping.ts -> server/api.ts',
      'web/post.ts -> app/api/posts/[id]/route.ts',
      'web/posts.ts -> app/api/posts/route.ts',
      'web/put.ts -> server/api.ts',
    ]);
    assert.deepEqual(targetsOf(graph, 'http', 'web/posts.ts', 'app/api/posts/route.ts'), [
      'app/api/posts/route.ts#GET /api/posts',
      'app/api/posts/route.ts#POST /api/posts',
    ]);
    symbolOf(graph, 'app/api/posts/[id]/route.ts#GET /api/posts/*');
    symbolOf(graph, 'server/api.ts#PUT /f/items/*');
    symbolOf(graph, 'pages/api/hello.ts#ANY /api/hello');
    assert.equal(fileOf(graph, 'app/api/posts/route.ts').isEntryPoint, true);
  });

  // -------------------------------------------------------------------------
  // Python
  // -------------------------------------------------------------------------

  const pythonRepo = {
    'pkg/__init__.py': '',
    'pkg/util.py': ['def helper():', '    return 1', '', 'async def fetch_all():', '    return []'],
    'pkg/models.py': ['class User:', '    def save(self):', '        return True'],
    'pkg/sub/__init__.py': '',
    'pkg/sub/near.py': ['def near():', '    return 1'],
    'pkg/sub/deep.py': [
      'from ..util import helper as h',
      'from .near import near',
      'from . import near as near_mod',
      '',
      'async def go():',
      '    h()',
      '    near()',
      '    near_mod.near()',
    ],
    'run_abs.py': [
      'import pkg.util',
      'import pkg.util as u',
      'from pkg.models import User',
      'from pkg.util import fetch_all',
      '',
      'async def main():',
      '    pkg.util.helper()',
      '    u.helper()',
      '    await fetch_all()',
      '    user = User()',
      '    user.save()',
    ],
  };

  test('python: absolute and relative imports, classes, methods and async functions', async (t) => {
    const graph = await buildRepo(t, pythonRepo);
    assert.equal(graph.stats.pythonParser, 'ast');
    assert.deepEqual(pairs(graph, 'call'), [
      'pkg/sub/deep.py -> pkg/sub/near.py',
      'pkg/sub/deep.py -> pkg/util.py',
      'run_abs.py -> pkg/models.py',
      'run_abs.py -> pkg/util.py',
    ]);
    assert.equal(weightOf(graph, 'call', 'pkg/sub/deep.py', 'pkg/sub/near.py'), 2);
    assert.equal(weightOf(graph, 'call', 'run_abs.py', 'pkg/util.py'), 3);
    assert.deepEqual(targetsOf(graph, 'call', 'run_abs.py', 'pkg/util.py'), [
      'pkg/util.py#fetch_all',
      'pkg/util.py#helper',
    ]);
    assert.deepEqual(targetsOf(graph, 'call', 'run_abs.py', 'pkg/models.py'), [
      'pkg/models.py#User',
      'pkg/models.py#User.save',
    ]);
    const [edge] = edgesOf(graph, 'call', 'pkg/sub/deep.py', 'pkg/util.py');
    assert.equal(edge.sourceSymbolId, 'pkg/sub/deep.py#go');
    assert.deepEqual(edge.callSites.map(({ line, column }) => ({ line, column })), [{ line: 6, column: 5 }]);
    assert.equal(symbolOf(graph, 'pkg/util.py#fetch_all').line, 4);
    assert.equal(symbolOf(graph, 'pkg/util.py#fetch_all').kind, 'function');
    assert.equal(symbolOf(graph, 'pkg/models.py#User').kind, 'class');
    assert.equal(symbolOf(graph, 'pkg/models.py#User.save').kind, 'method');
    const imports = pairs(graph, 'import');
    for (const pair of pairs(graph, 'call')) assert.ok(imports.includes(pair), `missing import ${pair}`);
  });

  test('python: absolute imports in a src layout', async (t) => {
    const graph = await buildRepo(t, {
      'src/acme/__init__.py': '',
      'src/acme/core.py': ['def core():', '    return 1'],
      'src/acme/cli.py': ['from acme.core import core', 'core()'],
    });
    assert.deepEqual(pairs(graph, 'call'), ['src/acme/cli.py -> src/acme/core.py']);
  });

  test('python: local names, comments and strings make no edge', async (t) => {
    const graph = await buildRepo(t, {
      'lib.py': ['def save():', '    return 1'],
      'other.py': ['def save():', '    return 2', '# import lib; lib.save()', 'TEXT = """', 'import lib', 'lib.save()', '"""', 'save()'],
    });
    assert.deepEqual(graph.edges, []);
  });

  const pythonRoutes = {
    'fast.py': [
      'from fastapi import FastAPI, APIRouter',
      'app = FastAPI()',
      'router = APIRouter()',
      '',
      '@app.get("/items/{item_id}")',
      'async def read_item(item_id: int):',
      '    return {}',
      '',
      '@router.post("/items")',
      'def create_item():',
      '    return {}',
    ],
    'flask_app.py': [
      'from flask import Flask',
      'app = Flask(__name__)',
      '',
      '@app.route("/orders/<int:order_id>")',
      'def order(order_id):',
      '    return {}',
      '',
      '@app.route("/orders", methods=["POST"])',
      'def create_order():',
      '    return {}',
    ],
    'web/item.ts': ['export const item = (id: number) => fetch(`/items/${id}`);'],
    'web/create.ts': ["fetch('/items', { method: 'POST' });"],
    'web/order.ts': ["fetch('/orders/12');"],
    'web/wrong.ts': ["fetch('/orders');"],
    'client.py': ['import requests', '', 'def create():', '    return requests.post("http://localhost:5000/orders")'],
  };

  for (const [label, python] of [['ast', undefined], ['fallback', NO_PYTHON]]) {
    test(`python (${label}): FastAPI and Flask routes link to JS and Python clients`, async (t) => {
      const graph = await buildRepo(t, pythonRoutes, { python });
      assert.equal(graph.stats.pythonParser, label);
      assert.deepEqual(pairs(graph, 'http'), [
        'client.py -> flask_app.py',
        'web/create.ts -> fast.py',
        'web/item.ts -> fast.py',
        'web/order.ts -> flask_app.py',
      ]);
      assert.deepEqual(targetsOf(graph, 'http', 'web/item.ts', 'fast.py'), ['fast.py#GET /items/*']);
      assert.deepEqual(targetsOf(graph, 'http', 'web/order.ts', 'flask_app.py'), ['flask_app.py#GET /orders/*']);
      assert.deepEqual(targetsOf(graph, 'http', 'client.py', 'flask_app.py'), ['flask_app.py#POST /orders']);
      assert.equal(symbolOf(graph, 'fast.py#POST /items').kind, 'route');
      assert.equal(fileOf(graph, 'fast.py').isEntryPoint, true);
    });
  }

  test('python: Django routes link to their callers', async (t) => {
    const graph = await buildRepo(t, {
      'shop/__init__.py': '',
      'shop/views.py': ['def user_detail(request, pk):', '    return None'],
      'shop/urls.py': [
        'from django.urls import path',
        'from . import views',
        '',
        'urlpatterns = [path("users/<int:pk>/", views.user_detail)]',
      ],
      'web/user.ts': ["fetch('/users/3/');"],
    });
    const targets = pairs(graph, 'http');
    assert.equal(targets.length, 1, `http edges: ${targets}`);
    // The spec does not say whether a Django route belongs to urls.py or to the view.
    assert.match(targets[0], /^web\/user\.ts -> shop\/(urls|views)\.py$/);
  });

  test('python: without python3 the fallback parser still builds the graph', async (t) => {
    const graph = await buildRepo(t, pythonRepo, { python: NO_PYTHON });
    assert.equal(graph.stats.pythonParser, 'fallback');
    assert.deepEqual(ids(graph), Object.keys(pythonRepo).sort());
    const calls = pairs(graph, 'call');
    for (const pair of [
      'pkg/sub/deep.py -> pkg/sub/near.py',
      'pkg/sub/deep.py -> pkg/util.py',
      'run_abs.py -> pkg/models.py',
      'run_abs.py -> pkg/util.py',
    ]) {
      assert.ok(calls.includes(pair), `missing call ${pair} in ${calls}`);
      assert.ok(pairs(graph, 'import').includes(pair), `missing import ${pair}`);
    }
    assert.equal(symbolOf(graph, 'pkg/util.py#helper').line, 1);
    assert.equal(symbolOf(graph, 'pkg/util.py#fetch_all').kind, 'function');
    assert.equal(symbolOf(graph, 'pkg/models.py#User').kind, 'class');
    assert.equal(symbolOf(graph, 'pkg/models.py#User.save').kind, 'method');
  });

  // -------------------------------------------------------------------------
  // Other languages
  // -------------------------------------------------------------------------

  test('other languages: Go and Rust files connect through imports and calls', async (t) => {
    const graph = await buildRepo(t, {
      'go.mod': ['module example.com/app', '', 'go 1.22'],
      'cmd/run.go': ['package main', '', 'import "example.com/app/util"', '', 'func main() {', '\tutil.Hello()', '}'],
      'util/hello.go': ['package util', '', 'func Hello() {}'],
      'crate/src/lib.rs': ['mod shapes;', 'use crate::shapes::area;', '', 'pub fn total() -> u32 { area() }'],
      'crate/src/shapes.rs': ['pub fn area() -> u32 { 1 }'],
    });
    for (const kind of ['call', 'import']) {
      assert.deepEqual(pairs(graph, kind), ['cmd/run.go -> util/hello.go', 'crate/src/lib.rs -> crate/src/shapes.rs'], kind);
    }
    assert.equal(fileOf(graph, 'util/hello.go').language, 'go');
    assert.equal(fileOf(graph, 'crate/src/lib.rs').language, 'rust');
    assert.equal(symbolOf(graph, 'util/hello.go#Hello').line, 3);
    assert.equal(symbolOf(graph, 'crate/src/shapes.rs#area').line, 1);
  });

  // -------------------------------------------------------------------------
  // File discovery
  // -------------------------------------------------------------------------

  test('discovery: skips generated folders with no .gitignore, even when committed', async (t) => {
    const ignored = ['node_modules/p', 'dist', 'dist-electron', '.venv/lib', '__pycache__', 'pkg/node_modules/q', 'pkg/dist'];
    const files = { 'src/real.ts': ['export const a = 1;'], 'src/real.py': ['A = 1'], '.git/hooks/hook.py': ['A = 1'] };
    for (const dir of ignored) {
      files[`${dir}/x.js`] = ['export const x = 1;'];
      files[`${dir}/x.py`] = ['X = 1'];
    }
    const graph = await buildRepo(t, files);
    assert.deepEqual(ids(graph), ['src/real.py', 'src/real.ts']);
    assert.equal(graph.stats.totalFiles, 2);
  });

  test('discovery: follows root, nested and negated .gitignore rules', async (t) => {
    const dir = await createRepo(t, {
      '.gitignore': ['*.gen.ts', '/out/', '!keep.gen.ts'],
      'pkg/.gitignore': ['private.ts'],
      'src/a.ts': ['export const a = 1;'],
      'src/a.gen.ts': ['export const a = 1;'],
      'src/keep.gen.ts': ['export const a = 1;'],
      'out/built.ts': ['export const a = 1;'],
      'src/out/fine.ts': ['export const a = 1;'],
      'pkg/private.ts': ['export const a = 1;'],
      'pkg/public.ts': ['export const a = 1;'],
      'private.ts': ['export const a = 1;'],
    });
    await writeFiles(dir, { 'src/untracked.ts': ['export const a = 1;'], 'src/untracked.gen.ts': ['export const a = 1;'] });
    assert.deepEqual(ids(await buildDir(t, dir)), [
      'pkg/public.ts',
      'private.ts',
      'src/a.ts',
      'src/keep.gen.ts',
      'src/out/fine.ts',
      'src/untracked.ts',
    ]);
  });

  test('discovery: a folder inside a repo uses its own ids, the repo rules and Git status', async (t) => {
    const dir = await createRepo(t, {
      '.gitignore': ['*.gen.ts'],
      'outside.ts': ['export const o = 1;'],
      'packages/app/src/a.ts': ['export const a = 1;'],
      'packages/app/src/b.ts': ['export const b = 1;'],
      'packages/app/src/c.gen.ts': ['export const c = 1;'],
    });
    await writeFiles(dir, { 'packages/app/src/a.ts': ['export const a = 2;'] });
    const root = path.join(dir, 'packages/app');
    const graph = await buildDir(t, root);
    assert.deepEqual(ids(graph), ['src/a.ts', 'src/b.ts']);
    assert.equal(fileOf(graph, 'src/a.ts').absPath, path.join(root, 'src/a.ts'));
    assert.equal(fileOf(graph, 'src/a.ts').gitStatus, 'M');
    assert.equal(fileOf(graph, 'src/b.ts').gitStatus, undefined);
  });

  test('discovery: a folder that is not a Git repo still builds', async (t) => {
    const dir = await createTempDir(t);
    await writeFiles(dir, {
      'a.ts': ["import { b } from './b';", 'b();'],
      'b.ts': ['export function b() {}'],
      'node_modules/p/index.js': ['module.exports = 1;'],
      '__pycache__/x.py': ['X = 1'],
    });
    const graph = await buildDir(t, dir);
    assert.deepEqual(ids(graph), ['a.ts', 'b.ts']);
    assert.deepEqual(pairs(graph, 'call'), ['a.ts -> b.ts']);
  });

  test('discovery: file cap truncates with a notice and leaves no dangling edges', async (t) => {
    const dir = await createRepo(t, bigRepoFiles(6));
    const capped = await buildDir(t, dir, { maxFiles: 3 });
    assert.equal(capped.truncated, true);
    assert.equal(capped.files.length, 3);
    assert.equal(capped.stats.totalFiles, 6);
    const kept = new Set(ids(capped));
    for (const e of capped.edges) assert.ok(kept.has(e.sourceFileId) && kept.has(e.targetFileId), e.id);

    const exact = await buildDir(t, dir, { maxFiles: 6 });
    assert.equal(exact.truncated, false);
    assert.equal(exact.files.length, 6);
  });

  test('discovery: file names with spaces and non-ASCII letters', async (t) => {
    const dir = await createRepo(t, {
      'src/my file.ts': ['export function one() {}'],
      'src/naïve.ts': ["import { one } from './my file';", 'one();'],
    });
    await fs.appendFile(path.join(dir, 'src/naïve.ts'), '// edit\n');
    const graph = await buildDir(t, dir);
    assert.deepEqual(ids(graph), ['src/my file.ts', 'src/naïve.ts']);
    assert.deepEqual(pairs(graph, 'call'), ['src/naïve.ts -> src/my file.ts']);
    assert.equal(fileOf(graph, 'src/naïve.ts').gitStatus, 'M');
  });

  test('discovery: a symlinked root resolves imports, Git status and cache like the real one', async (t) => {
    const dir = await createRepo(t, {
      'src/a.ts': ["import { b } from './b';", 'b();'],
      'src/b.ts': ['export function b() {}'],
      'pkg/__init__.py': '',
      'pkg/m.py': ['def m():', '    return 1'],
      'run.py': ['from pkg.m import m', 'm()'],
    });
    await fs.appendFile(path.join(dir, 'src/b.ts'), '// edit\n');
    const link = path.join(await createTempDir(t), 'link');
    await fs.symlink(dir, link);

    const service = createService(t);
    const result = await service.build({ rootDir: link });
    assert.equal(result.ok, true, result.error);
    const { graph } = result;
    assert.deepEqual(ids(graph), ['pkg/__init__.py', 'pkg/m.py', 'run.py', 'src/a.ts', 'src/b.ts']);
    assert.deepEqual(pairs(graph, 'call'), ['run.py -> pkg/m.py', 'src/a.ts -> src/b.ts']);
    assert.equal(fileOf(graph, 'src/b.ts').gitStatus, 'M');
    assert.equal(await fs.realpath(fileOf(graph, 'src/b.ts').absPath), path.join(dir, 'src/b.ts'));
    assert.ok(await service.getCached(link));
  });

  test('discovery: a symlink inside the root that loops back adds no duplicate files', async (t) => {
    const dir = await createRepo(t, { 'src/a.ts': ['export const a = 1;'], 'b.py': ['B = 1'] });
    await fs.symlink(dir, path.join(dir, 'src', 'loop'));
    const graph = await buildDir(t, dir);
    assert.deepEqual(ids(graph), ['b.py', 'src/a.ts']);
    assert.equal(graph.stats.totalFiles, 2);
  });

  // -------------------------------------------------------------------------
  // Broken and empty input
  // -------------------------------------------------------------------------

  test('robustness: syntax errors and odd bytes do not stop the build', async (t) => {
    const good = {
      'good/a.ts': ["import { b } from './b';", 'b();'],
      'good/b.ts': ['export function b() {}'],
      'good_a.py': ['from good_b import b', 'b()'],
      'good_b.py': ['def b():', '    return 1'],
    };
    const graph = await buildRepo(t, {
      ...good,
      'bad/broken.ts': 'export function oops( { return ((; <<<<<<< HEAD',
      'bad/broken.tsx': 'export const X = () => <div><span></div>;',
      'broken.py': 'def oops(:\n  return ((\n',
      'latin1.py': Buffer.from('# caf\xe9\ndef cafe():\n    return 1\n', 'latin1'),
      'bom.py': '\ufeffdef bom():\n    return 1\n',
      'nul.py': 'x = 1\0\n',
    });
    assert.deepEqual(ids(graph), [
      ...['bad/broken.ts', 'bad/broken.tsx', 'bom.py', 'broken.py'],
      ...['good/a.ts', 'good/b.ts', 'good_a.py', 'good_b.py', 'latin1.py', 'nul.py'],
    ]);
    assert.deepEqual(pairs(graph, 'call'), ['good/a.ts -> good/b.ts', 'good_a.py -> good_b.py']);
    assert.equal(graph.stats.pythonParser, 'ast');
    symbolOf(graph, 'bom.py#bom');
  });

  test('robustness: empty files, an empty repo and a missing folder', async (t) => {
    const graph = await buildRepo(t, { 'empty.ts': '', 'empty.py': '', 'empty.go': '' });
    assert.deepEqual(ids(graph), ['empty.go', 'empty.py', 'empty.ts']);
    for (const file of graph.files) {
      assert.deepEqual(file.symbols, [], file.id);
      assert.ok(file.loc === 0 || file.loc === 1, `${file.id} loc ${file.loc}`);
    }

    const empty = await buildRepo(t, {});
    assert.deepEqual([empty.files, empty.edges, empty.cycles], [[], [], []]);
    assert.equal(empty.truncated, false);

    const missing = path.join(await createTempDir(t), 'gone');
    const service = createService(t);
    const result = await service.build({ rootDir: missing });
    assert.equal(result.ok, false);
    assert.equal(result.cancelled, false);
    assert.ok(result.error);
    assert.equal(await service.getCached(missing), null);
  });

  // -------------------------------------------------------------------------
  // Diagnostics and metadata
  // -------------------------------------------------------------------------

  test('metadata: graph, file, symbol and edge fields agree with each other', async (t) => {
    const before = Date.now();
    const dir = await createRepo(t, {
      'src/deep/a.ts': ["import { b } from '../b';", '', 'b();', 'b();'],
      'src/b.ts': ['export function b() {}', 'export class C { m() {} }'],
      'root.py': ['X = 1', 'Y = 2'],
    });
    const graph = await buildDir(t, dir);
    assert.equal(graph.rootDir, dir);
    assert.ok(graph.builtAt >= before && graph.builtAt <= Date.now());
    assert.ok(graph.durationMs >= 0);

    const a = fileOf(graph, 'src/deep/a.ts');
    assert.equal(a.relPath, 'src/deep/a.ts');
    assert.equal(a.absPath, path.join(dir, 'src/deep/a.ts'));
    assert.equal(a.dir, 'src/deep');
    assert.equal(a.name, 'a.ts');
    assert.match(a.ext, /^\.?ts$/);
    assert.equal(a.loc, 4);
    assert.equal(fileOf(graph, 'root.py').loc, 2);
    assert.equal(fileOf(graph, 'root.py').language, 'python');

    assert.equal(weightOf(graph, 'call', 'src/deep/a.ts', 'src/b.ts'), 2);
    const symbolIds = graph.files.flatMap((f) => f.symbols.map((s) => s.id));
    assert.equal(new Set(symbolIds).size, symbolIds.length, 'symbol ids are unique');
    assert.equal(new Set(graph.edges.map((e) => e.id)).size, graph.edges.length, 'edge ids are unique');
    assert.equal(graph.stats.totalFiles, 3);
    assert.equal(graph.stats.symbols, symbolIds.length);
    assert.equal(graph.stats.edges, graph.edges.length);
    for (const e of graph.edges) {
      for (const id of [e.sourceSymbolId, e.targetSymbolId]) {
        if (id !== undefined) assert.ok(symbolIds.includes(id), `edge points at unknown symbol ${id}`);
      }
    }
  });

  test('cycles: loops are found and only their edges are flagged', async (t) => {
    const graph = await buildRepo(t, {
      'two/a.ts': ["import { b } from './b';", 'export function a() { b(); }'],
      'two/b.ts': ["import { a } from './a';", 'export function b() { a(); }'],
      'three/x.ts': ["import { y } from './y';", 'export const x = () => y;'],
      'three/y.ts': ["import { z } from './z';", 'export const y = () => z;'],
      'three/z.ts': ["import { x } from './x';", 'export const z = () => x;'],
      'py/__init__.py': '',
      'py/p.py': ['from . import q'],
      'py/q.py': ['from . import p'],
      'outside.ts': ["import { a } from './two/a';", "import { leaf } from './leaf';", 'a();', 'leaf();'],
      'leaf.ts': ['export function leaf() {}'],
      'recursive.ts': ['export function self(n: number): number { return n ? self(n - 1) : 0; }'],
    });
    assert.deepEqual(cycleSets(graph), ['py/p.py,py/q.py', 'three/x.ts,three/y.ts,three/z.ts', 'two/a.ts,two/b.ts']);
    const looped = [
      ...new Set(graph.edges.filter((e) => e.isCycle).map((e) => `${e.sourceFileId} -> ${e.targetFileId}`)),
    ].sort();
    assert.deepEqual(looped, [
      'py/p.py -> py/q.py',
      'py/q.py -> py/p.py',
      'three/x.ts -> three/y.ts',
      'three/y.ts -> three/z.ts',
      'three/z.ts -> three/x.ts',
      'two/a.ts -> two/b.ts',
      'two/b.ts -> two/a.ts',
    ]);
    const callLoop = edgesOf(graph, 'call', 'two/a.ts', 'two/b.ts');
    assert.ok(callLoop.length > 0 && callLoop.every((e) => e.isCycle));
  });

  test('cycles: type-only imports are not runtime cycles', async (t) => {
    const graph = await buildRepo(t, {
      'a.ts': ["import type { B } from './b';", 'export interface A { b: B }', 'export const makeA = (b: B): A => ({ b });'],
      'b.ts': ["import { makeA } from './a';", 'export interface B { n: number }', 'export const b = () => makeA({ n: 1 });'],
      'c.ts': ["import { type D } from './d';", 'export const c = (d: D) => d;'],
      'd.ts': ["import { c } from './c';", 'export type D = number;', 'export const d = () => c(1);'],
    });
    assert.deepEqual(graph.cycles, []);
    assert.deepEqual(graph.edges.filter((e) => e.isCycle), []);
  });

  test('entry points and unused files', async (t) => {
    const graph = await buildRepo(t, {
      'package.json': '{ "name": "x", "main": "lib/start.js" }',
      'lib/start.js': ["import { used } from './used.js';", 'used();'],
      'lib/used.js': ['export function used() {}'],
      'lib/orphan.js': ["import { used } from './used.js';", 'export const o = () => used();'],
      'lib/alone.js': ['export const alone = 1;'],
      'src/main.ts': ["import { App } from './App';", 'App();'],
      'src/App.tsx': ['export function App() { return 1; }'],
      'web/index.ts': ['export const i = 1;'],
      'tool/main.py': ['import helper'],
      'tool/helper.py': ['X = 1'],
      'tool/dead.py': ['X = 1'],
    });
    const entries = graph.files.filter((f) => f.isEntryPoint).map((f) => f.id).sort();
    assert.deepEqual(entries, ['lib/start.js', 'src/App.tsx', 'src/main.ts', 'tool/main.py', 'web/index.ts']);
    // Entry points have no callers by design, so only the other files are checked here.
    const unused = graph.files.filter((f) => f.isUnused && !f.isEntryPoint).map((f) => f.id).sort();
    assert.deepEqual(unused, ['lib/alone.js', 'lib/orphan.js', 'tool/dead.py']);
  });

  test('git status: modified, added, untracked and renamed files', async (t) => {
    const body = Array.from({ length: 10 }, (_, i) => `export const v${i} = ${i};`);
    const dir = await createRepo(t, {
      'clean.ts': ['export const a = 1;'],
      'modified.ts': ['export const b = 1;'],
      'deleted.ts': ['export const c = 1;'],
      'old.ts': body,
    });
    await writeFiles(dir, {
      'modified.ts': ['export const b = 2;'],
      'added.ts': ['export const d = 1;'],
      'fresh/inner/untracked.ts': ['export const e = 1;'],
    });
    await fs.rm(path.join(dir, 'deleted.ts'));
    await runGit(dir, ['add', 'added.ts']);
    await runGit(dir, ['mv', 'old.ts', 'renamed.ts']);

    const graph = await buildDir(t, dir);
    assert.deepEqual(Object.fromEntries(graph.files.map((f) => [f.id, f.gitStatus ?? null])), {
      'added.ts': 'A',
      'clean.ts': null,
      'fresh/inner/untracked.ts': '?',
      'modified.ts': 'M',
      'renamed.ts': 'R',
    });
  });

  // -------------------------------------------------------------------------
  // Caching, progress and cancellation
  // -------------------------------------------------------------------------

  test('cache: per root, normalized, stale after a change, fresh after a rebuild', async (t) => {
    const dir = await createRepo(t, { 'src/a.ts': ['export const a = 1;'] });
    const other = await createRepo(t, { 'src/b.ts': ['export const b = 1;'] });
    const service = createService(t);
    assert.equal(await service.getCached(dir), null);

    const first = await service.build({ rootDir: dir });
    assert.equal(first.ok, true);
    const cached = await service.getCached(dir);
    assert.deepEqual(cached, { graph: first.graph, stale: false });
    assert.deepEqual((await service.getCached(dir + path.sep))?.graph, first.graph);
    assert.deepEqual((await service.getCached(path.join(dir, 'src', '..')))?.graph, first.graph);
    assert.equal(await service.getCached(other), null);
    assert.equal(await service.getCached(path.join(dir, 'src')), null);

    await service.build({ rootDir: other });
    await writeFiles(dir, { 'src/new.ts': ['export const n = 1;'] });
    let after;
    for (let i = 0; i < 30; i++) {
      after = await service.getCached(dir);
      if (after?.stale) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(after?.stale, true, 'a new file on disk makes the cached graph stale');
    assert.deepEqual(ids(after.graph), ['src/a.ts'], 'no automatic rebuild');
    assert.equal((await service.getCached(other))?.stale, false);

    const second = await service.build({ rootDir: dir });
    assert.equal(second.ok, true);
    assert.deepEqual(ids(second.graph), ['src/a.ts', 'src/new.ts']);
    assert.deepEqual(await service.getCached(dir), { graph: second.graph, stale: false });
  });

  test('background: reports progress and leaves the event loop free', async (t) => {
    const dir = await createRepo(t, { ...bigRepoFiles(80), 'x.py': ['X = 1'] });
    const events = [];
    const service = createService(t, (event) => events.push(event));
    let last = performance.now();
    let longest = 0;
    let ticks = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
      ticks++;
    }, 10);
    const result = await service.build({ rootDir: dir });
    clearInterval(timer);

    assert.equal(result.ok, true, result.error);
    assert.ok(ticks > 5, `${ticks} timer ticks during the build`);
    assert.ok(longest < 500, `event loop blocked for ${Math.round(longest)}ms`);
    assert.ok(events.length > 0);
    for (const event of events) {
      assert.equal(event.rootDir, dir);
      assert.ok(event.message);
    }
    const stages = new Set(events.map((e) => e.stage));
    for (const stage of ['typescript', 'python']) assert.ok(stages.has(stage), `no ${stage} progress`);
  });

  test('cancel: stops only its own root, caches nothing and allows a rebuild', async (t) => {
    const dir = await createRepo(t, bigRepoFiles(80));
    const other = await createRepo(t, { 'a.ts': ['export const a = 1;'] });
    const service = createService(t);

    const building = service.build({ rootDir: dir });
    const otherBuilding = service.build({ rootDir: other });
    service.cancel(dir);
    const cancelled = await building;
    assert.equal(cancelled.ok, false);
    assert.equal(cancelled.cancelled, true);
    assert.equal((await otherBuilding).ok, true);
    assert.equal(await service.getCached(dir), null);

    service.cancel(dir);
    service.cancel(path.join(dir, 'never-built'));
    const rebuilt = await service.build({ rootDir: dir });
    assert.equal(rebuilt.ok, true, rebuilt.error);
    assert.equal(rebuilt.graph.files.length, 80);
  });

  test('cancel: mid-scan, once progress has started', async (t) => {
    const dir = await createRepo(t, bigRepoFiles(80));
    let started;
    const progressed = new Promise((resolve) => (started = resolve));
    const service = createService(t, started);
    const building = service.build({ rootDir: dir });
    await progressed;
    service.cancel(dir);
    const result = await building;
    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
    assert.equal(await service.getCached(dir), null);
  });

  test('cancel: cancelAll stops every build', async (t) => {
    const dirs = [await createRepo(t, bigRepoFiles(60)), await createRepo(t, bigRepoFiles(60))];
    const service = createService(t);
    const building = dirs.map((rootDir) => service.build({ rootDir }));
    service.cancelAll();
    for (const result of await Promise.all(building)) {
      assert.equal(result.ok, false);
      assert.equal(result.cancelled, true);
    }
  });

  test('concurrent builds: the same root settles every caller, and different roots stay apart', async (t) => {
    const dir = await createRepo(t, bigRepoFiles(30));
    const other = await createRepo(t, { 'only.ts': ['export const o = 1;'] });
    const service = createService(t);
    const [one, two, three] = await Promise.all([
      service.build({ rootDir: dir }),
      service.build({ rootDir: dir }),
      service.build({ rootDir: other }),
    ]);
    // The spec does not say whether a second build joins the first or replaces it.
    if (!one.ok) assert.equal(one.cancelled, true, one.error);
    assert.equal(two.ok, true, two.error);
    assert.equal(two.graph.files.length, 30);
    assert.equal(three.ok, true, three.error);
    assert.deepEqual(ids(three.graph), ['only.ts']);
    assert.deepEqual((await service.getCached(dir))?.graph, two.graph);
  });
});
