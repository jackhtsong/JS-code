import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { GraphService } from '../dist-electron/graph/graphService.js';

const execFileAsync = promisify(execFile);
const git = (cwd, ...args) => execFileAsync('git', args, { cwd });

async function writeFiles(dir, files) {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(dir, relPath);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, 'utf8');
  }
}

async function createFolder(t, files) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jscode-graph-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await writeFiles(dir, files);
  return dir;
}

async function createRepo(t, files) {
  const dir = await createFolder(t, files);
  await git(dir, 'init');
  await git(dir, 'add', '.');
  await git(
    dir,
    '-c', 'user.name=Test User', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false',
    'commit', '-m', 'initial commit'
  );
  return dir;
}

async function buildGraph(rootDir, { python, ...opts } = {}) {
  const result = await new GraphService(() => {}, python).build({ rootDir, ...opts });
  assert.equal(result.ok, true, result.error);
  return result.graph;
}

/** Edges as "source -> target", with symbols where they are known. */
function edgesOf(graph, kind) {
  return graph.edges
    .filter((e) => e.kind === kind)
    .map((e) => `${e.sourceSymbolId ?? e.sourceFileId} -> ${e.targetSymbolId ?? e.targetFileId}`)
    .sort();
}
const fileOf = (graph, id) => graph.files.find((f) => f.id === id);
const idsOf = (graph) => graph.files.map((f) => f.id).sort();

// ---------------------------------------------------------------------------
// TypeScript and JavaScript
// ---------------------------------------------------------------------------

test('typescript: resolves calls through barrels, path aliases, classes, JSX, and hooks', async (t) => {
  const dir = await createRepo(t, {
    'tsconfig.json': JSON.stringify({
      compilerOptions: { baseUrl: '.', paths: { '@lib/*': ['src/lib/*'] }, jsx: 'react-jsx', module: 'ESNext', moduleResolution: 'bundler' },
      include: ['src'],
    }),
    'src/lib/math.ts': 'export function add(a: number, b: number) {\n  return a + b;\n}\n',
    'src/lib/index.ts': "export { add as sum } from './math';\n",
    'src/lib/store.ts': 'export class Store {\n  load() { return 1; }\n}\n',
    'src/useCount.ts': "import { sum } from '@lib/index';\nexport const useCount = () => sum(1, 2) + sum(3, 4);\n",
    'src/Card.tsx': 'export const Card = () => null;\n',
    'src/main.tsx':
      "import { Card } from './Card';\nimport { useCount } from './useCount';\nimport { Store } from '@lib/store';\nexport function App() {\n  useCount();\n  const store = new Store();\n  store.load();\n  return <Card />;\n}\n",
  });
  const graph = await buildGraph(dir);

  assert.deepEqual(edgesOf(graph, 'call'), [
    'src/main.tsx#App -> src/Card.tsx#Card',
    'src/main.tsx#App -> src/lib/store.ts#Store',
    'src/main.tsx#App -> src/lib/store.ts#Store.load',
    'src/main.tsx#App -> src/useCount.ts#useCount',
    'src/useCount.ts#useCount -> src/lib/math.ts#add',
  ]);
  const sums = graph.edges.find((e) => e.targetSymbolId === 'src/lib/math.ts#add');
  assert.equal(sums.weight, 2);
  assert.deepEqual(
    sums.callSites.map((s) => [s.line, s.column]),
    [[2, 31], [2, 43]]
  );
  assert.equal(fileOf(graph, 'src/Card.tsx').symbols[0].kind, 'component');
  assert.equal(fileOf(graph, 'src/useCount.ts').symbols[0].kind, 'hook');
  assert.equal(fileOf(graph, 'src/lib/math.ts').symbols[0].signature, '(a, b)');
  assert.equal(fileOf(graph, 'src/lib/math.ts').loc, 3);
});

test('typescript: a call through an interface is not a call to the file that declares the interface', async (t) => {
  const dir = await createRepo(t, {
    'src/types.ts': 'export interface Api { ping(): void }\n',
    'src/use.ts': "import type { Api } from './types';\nexport function run(api: Api) { api.ping(); }\n",
  });
  const graph = await buildGraph(dir);
  assert.deepEqual(edgesOf(graph, 'call'), []);
  assert.deepEqual(edgesOf(graph, 'import'), ['src/use.ts -> src/types.ts']);
});

test('javascript: resolves require() without any tsconfig', async (t) => {
  const dir = await createRepo(t, {
    'lib/util.js': 'function shout(s) { return s; }\nmodule.exports = { shout };\n',
    'index.js': "const { shout } = require('./lib/util');\nshout('hi');\n",
  });
  const graph = await buildGraph(dir);
  assert.deepEqual(edgesOf(graph, 'import'), ['index.js -> lib/util.js']);
});

test('electron: pairs IPC channels in both directions, and window globals with the preload', async (t) => {
  const dir = await createRepo(t, {
    'electron/channels.ts': "export const SAVE = 'notes:save';\n",
    'electron/main.ts':
      "import { ipcMain, BrowserWindow } from 'electron';\nimport { SAVE } from './channels';\nipcMain.handle('notes:load', () => 1);\nipcMain.on(SAVE, () => {});\nexport function push(win: BrowserWindow) { win.webContents.send('notes:changed', 1); }\n",
    'electron/preload.ts':
      "import { contextBridge, ipcRenderer } from 'electron';\nimport { SAVE } from './channels';\ncontextBridge.exposeInMainWorld('notes', {\n  load: () => ipcRenderer.invoke('notes:load'),\n  save: () => ipcRenderer.send(SAVE),\n  onChange: (cb: () => void) => ipcRenderer.on('notes:changed', cb),\n  orphan: () => ipcRenderer.invoke('notes:missing'),\n});\n",
    'src/view.ts': 'export const load = () => (window as any).notes ?? window.notes.load();\n',
  });
  const graph = await buildGraph(dir);
  assert.deepEqual(edgesOf(graph, 'ipc'), [
    'electron/main.ts#push -> electron/preload.ts#notes:changed',
    'electron/preload.ts -> electron/main.ts#notes:load',
    'electron/preload.ts -> electron/main.ts#notes:save',
    'src/view.ts#load -> electron/preload.ts#notes',
  ]);
});

test('http: pairs Express, Fastify, and Next.js routes with the calls that reach them', async (t) => {
  const dir = await createRepo(t, {
    'server/users.ts':
      "import { Router } from 'express';\nconst users = Router();\nusers.get('/:id', (req, res) => res.json({}));\nusers.route('/').post((req, res) => res.json({}));\nexport default users;\n",
    'server/app.ts':
      "import express from 'express';\nimport users from './users';\nconst app = express();\napp.use('/api/users', users);\napp.get('/health', (req, res) => res.send('ok'));\n",
    'server/fast.ts':
      "import Fastify from 'fastify';\nconst fastify = Fastify();\nfastify.route({ method: 'GET', url: '/metrics', handler: async () => 1 });\n",
    'web/app/api/(shop)/orders/[id]/route.ts': 'export async function DELETE() { return new Response(); }\n',
    'web/client.ts': [
      "const BASE = process.env.API;",
      'export const getUser = (id: string) => fetch(`${BASE}/api/users/${id}`);',
      "export const addUser = () => fetch('/api/users', { method: 'POST' });",
      "export const health = () => axios.get('http://localhost:3000/health?deep=1');",
      "export const metrics = () => fetch('/metrics');",
      "export const cancel = (id: string) => fetch(`/api/orders/${id}`, { method: 'DELETE' });",
      "export const other = () => fetch('https://api.github.com/health');",
      "export const wrongMethod = () => fetch('/health', { method: 'POST' });",
      'declare const axios: any;',
    ].join('\n'),
  });
  const graph = await buildGraph(dir);
  assert.deepEqual(edgesOf(graph, 'http'), [
    'web/client.ts#addUser -> server/users.ts#POST /api/users',
    'web/client.ts#cancel -> web/app/api/(shop)/orders/[id]/route.ts#DELETE /api/orders/*',
    'web/client.ts#getUser -> server/users.ts#GET /api/users/*',
    'web/client.ts#health -> server/app.ts#GET /health',
    'web/client.ts#metrics -> server/fast.ts#GET /metrics',
  ]);
  assert.equal(fileOf(graph, 'server/users.ts').isEntryPoint, true);
});

// ---------------------------------------------------------------------------
// Python: both parsers must agree on ordinary code
// ---------------------------------------------------------------------------

const PYTHON_REPO = {
  'app/__init__.py': '',
  'app/models.py': 'class Base:\n    def save(self):\n        return 1\n\n\nclass User(Base):\n    def rename(self, name):\n        return name\n',
  'app/services/__init__.py': '',
  'app/services/users.py':
    'from ..models import User as Account\nfrom app import helpers\n\n\nasync def create(name):\n    user = Account()\n    user.rename(name)\n    user.save()\n    return helpers.slug(name)\n',
  'app/helpers.py': 'def slug(text):\n    return text\n',
  'app/api.py':
    "from fastapi import APIRouter\nfrom app.services import users\n\nrouter = APIRouter(prefix='/users')\n\n\n@router.get('/{user_id}')\nasync def read(user_id):\n    return await users.create(user_id)\n",
  'main.py': "from fastapi import FastAPI\nfrom app.api import router\n\napp = FastAPI()\napp.include_router(router, prefix='/v1')\n",
  'flask_app.py':
    "from flask import Flask\n\napp = Flask(__name__)\n\n\n@app.route('/login', methods=['POST'])\ndef login():\n    return ''\n",
  'client.py':
    "import requests\n\n\ndef fetch(user_id):\n    requests.post('http://localhost/login')\n    return requests.get(f'http://localhost/v1/users/{user_id}')\n",
};

for (const [name, python, parser] of [
  ['ast', 'python3', 'ast'],
  ['no python3 on PATH', 'python3-is-not-installed', 'fallback'],
]) {
  test(`python (${name}): resolves imports, methods, inheritance, and routes`, async (t) => {
    const graph = await buildGraph(await createRepo(t, PYTHON_REPO), { python });
    assert.equal(graph.stats.pythonParser, parser);
    assert.deepEqual(edgesOf(graph, 'call'), [
      'app/api.py#read -> app/services/users.py#create',
      'app/services/users.py#create -> app/helpers.py#slug',
      'app/services/users.py#create -> app/models.py#Base.save',
      'app/services/users.py#create -> app/models.py#User',
      'app/services/users.py#create -> app/models.py#User.rename',
    ].sort());
    assert.deepEqual(edgesOf(graph, 'http'), [
      'client.py#fetch -> app/api.py#GET /v1/users/*',
      'client.py#fetch -> flask_app.py#POST /login',
    ]);
    assert.deepEqual(edgesOf(graph, 'import'), [
      'app/api.py -> app/services/users.py',
      'app/services/users.py -> app/helpers.py',
      'app/services/users.py -> app/models.py',
      'main.py -> app/api.py',
    ]);
  });
}

test('python: connects Django urls to views, and a JS client to them', async (t) => {
  const dir = await createRepo(t, {
    'site/urls.py': "from django.urls import include, path\n\nurlpatterns = [path('api/', include('blog.urls'))]\n",
    'blog/__init__.py': '',
    'blog/urls.py': "from django.urls import path\nfrom . import views\n\nurlpatterns = [path('posts/<int:pk>/', views.detail)]\n",
    'blog/views.py': 'def detail(request, pk):\n    return pk\n',
    'web/posts.js': 'export const load = (id) => fetch(`/api/posts/${id}/`);\n',
  });
  const graph = await buildGraph(dir);
  assert.deepEqual(edgesOf(graph, 'http'), ['web/posts.js#load -> blog/views.py#ANY /api/posts/*']);
});

test('python: a file the ast module rejects still contributes, and repo files cannot shadow the standard library', async (t) => {
  const dir = await createRepo(t, {
    'json.py': "raise SystemExit('the analyzer ran repo code')\n",
    'util.py': 'def go():\n    pass\n',
    'legacy.py': "from util import go\n\ndef old():\n    print 'python 2'\n    go()\n",
  });
  const graph = await buildGraph(dir);
  assert.equal(graph.stats.pythonParser, 'ast');
  assert.deepEqual(edgesOf(graph, 'call'), ['legacy.py#old -> util.py#go']);
});

// ---------------------------------------------------------------------------
// Other languages
// ---------------------------------------------------------------------------

test('go and rust: connects imports and calls across files', async (t) => {
  const dir = await createRepo(t, {
    'go.mod': 'module example.com/shop\n',
    'main.go':
      'package main\n\nimport (\n\t"fmt"\n\t"example.com/shop/internal/store"\n)\n\nfunc main() {\n\tfmt.Println(store.Open("x"))\n}\n',
    'internal/store/store.go': 'package store\n\nfunc Open(name string) string {\n\treturn clean(name)\n}\n',
    'internal/store/clean.go': 'package store\n\n// Open( in a comment is not a call\nfunc clean(s string) string { return s }\n',
    'rs/src/main.rs': 'mod parser;\nuse crate::parser::parse;\n\nfn main() {\n    parse("x");\n}\n',
    'rs/src/parser.rs': 'pub fn parse(s: &str) {}\n',
  });
  const graph = await buildGraph(dir);
  assert.deepEqual(edgesOf(graph, 'call'), [
    'internal/store/store.go#Open -> internal/store/clean.go#clean',
    'main.go#main -> internal/store/store.go#Open',
    'rs/src/main.rs#main -> rs/src/parser.rs#parse',
  ]);
  assert.deepEqual(edgesOf(graph, 'import'), [
    'main.go -> internal/store/store.go',
    'rs/src/main.rs -> rs/src/parser.rs',
  ]);
  assert.equal(fileOf(graph, 'main.go').isEntryPoint, true);
});

// ---------------------------------------------------------------------------
// Files, diagnostics, Git status
// ---------------------------------------------------------------------------

test('files: follows .gitignore and skips generated and dependency folders', async (t) => {
  const dir = await createRepo(t, {
    '.gitignore': 'secret/\n*.gen.ts\n',
    'src/a.ts': 'export {};\n',
    'src/build/plan.ts': 'export {};\n',
    'src/b.gen.ts': 'export {};\n',
    'secret/x.ts': 'export {};\n',
    'dist/out.js': '1;\n',
    'node_modules/dep/index.js': '1;\n',
    '.venv/lib/x.py': '1\n',
    'pkg/__pycache__/y.py': '1\n',
    'src/lib.min.js': '1;\n',
    'README.md': '# hi\n',
  });
  await writeFiles(dir, { 'src/untracked.ts': 'export {};\n' });
  assert.deepEqual(idsOf(await buildGraph(dir)), ['src/a.ts', 'src/build/plan.ts', 'src/untracked.ts']);
});

test('files: a plain folder of repos uses each repo’s own ignore rules', async (t) => {
  const dir = await createFolder(t, {
    'loose.ts': 'export {};\n',
    'build/generated.ts': 'export {};\n',
    'one/.gitignore': 'skip.ts\n',
    'one/keep.ts': 'export {};\n',
    'one/skip.ts': 'export {};\n',
  });
  await git(path.join(dir, 'one'), 'init');
  assert.deepEqual(idsOf(await buildGraph(dir)), ['loose.ts', 'one/keep.ts']);
});

test('files: the cap keeps the shallowest files and says the graph is cut', async (t) => {
  const dir = await createRepo(t, { 'a/b/deep.ts': '1;\n', 'top.ts': '1;\n', 'a/mid.ts': '1;\n' });
  const graph = await buildGraph(dir, { maxFiles: 2 });
  assert.deepEqual(idsOf(graph), ['a/mid.ts', 'top.ts']);
  assert.equal(graph.truncated, true);
  assert.equal(graph.stats.totalFiles, 3);
  assert.equal((await buildGraph(dir)).truncated, false);
});

test('diagnostics: flags runtime import cycles but not type-only ones', async (t) => {
  const dir = await createRepo(t, {
    'src/a.ts': "import { b } from './b';\nexport const a = () => b();\n",
    'src/b.ts': "import { c } from './c';\nexport const b = () => c();\n",
    'src/c.ts': "import { a } from './a';\nexport const c = (): unknown => a;\n",
    'src/entry.ts': "import { a } from './a';\na();\n",
    'src/t1.ts': "import type { T2 } from './t2';\nexport type T1 = T2;\n",
    'src/t2.ts': "import type { T1 } from './t1';\nexport type T2 = T1 | null;\n",
  });
  const graph = await buildGraph(dir);
  assert.deepEqual(graph.cycles, [['src/a.ts', 'src/b.ts', 'src/c.ts']]);
  const cyclic = graph.edges.filter((e) => e.isCycle).map((e) => `${e.kind} ${e.sourceFileId} ${e.targetFileId}`);
  assert.deepEqual(cyclic.sort(), [
    'call src/a.ts src/b.ts',
    'call src/b.ts src/c.ts',
    'import src/a.ts src/b.ts',
    'import src/b.ts src/c.ts',
    'import src/c.ts src/a.ts',
  ]);
});

test('diagnostics: separates entry points from unused files', async (t) => {
  const dir = await createRepo(t, {
    'package.json': JSON.stringify({ main: 'lib/start.js', scripts: { gen: 'node tools/gen.mjs' } }),
    'index.html': '<script type="module" src="/src/boot.ts"></script>',
    'lib/start.js': '1;\n',
    'tools/gen.mjs': '1;\n',
    'src/boot.ts': "import './used';\n",
    'src/used.ts': '1;\n',
    'src/dead.ts': 'export const x = 1;\n',
    'src/used.test.ts': "import './used';\n",
  });
  const graph = await buildGraph(dir);
  assert.deepEqual(graph.files.filter((f) => f.isUnused).map((f) => f.id), ['src/dead.ts']);
  assert.deepEqual(graph.files.filter((f) => f.isEntryPoint).map((f) => f.id).sort(), [
    'lib/start.js',
    'src/boot.ts',
    'src/used.test.ts',
    'tools/gen.mjs',
  ]);
});

test('git status: marks modified, added, and untracked files, also when the root is a subfolder', async (t) => {
  const dir = await createRepo(t, { 'pkg/a.ts': '1;\n', 'pkg/b.ts': '1;\n' });
  await writeFiles(dir, { 'pkg/a.ts': '2;\n', 'pkg/new.ts': '1;\n', 'pkg/staged.ts': '1;\n' });
  await git(dir, 'add', 'pkg/staged.ts');
  const graph = await buildGraph(path.join(dir, 'pkg'));
  assert.deepEqual(
    Object.fromEntries(graph.files.map((f) => [f.id, f.gitStatus])),
    { 'a.ts': 'M', 'b.ts': undefined, 'new.ts': '?', 'staged.ts': 'A' }
  );
});

// ---------------------------------------------------------------------------
// Service: cache, staleness, cancellation
// ---------------------------------------------------------------------------

test('cache: is stale only after a source file changes, and always reports current Git status', async (t) => {
  const dir = await createRepo(t, { 'a.ts': 'export const a = 1;\n', 'notes.md': 'x\n' });
  const service = new GraphService();
  assert.equal(await service.getCached(dir), null);
  await service.build({ rootDir: dir });

  await writeFiles(dir, { 'notes.md': 'y\n' });
  await git(dir, 'status');
  assert.equal((await service.getCached(dir)).stale, false);

  await writeFiles(dir, { 'a.ts': 'export const a = 100;\n' });
  const cached = await service.getCached(`${dir}/`);
  assert.equal(cached.stale, true);
  assert.equal(fileOf(cached.graph, 'a.ts').gitStatus, 'M');

  await service.build({ rootDir: dir });
  assert.equal((await service.getCached(dir)).stale, false);
  await writeFiles(dir, { 'b.ts': '1;\n' });
  assert.equal((await service.getCached(dir)).stale, true);
});

test('cancel: ends the build it names, leaves others running, and allows a new one', async (t) => {
  const first = await createRepo(t, { 'a.ts': '1;\n' });
  const second = await createRepo(t, { 'b.ts': '1;\n' });
  const service = new GraphService();
  const cancelled = service.build({ rootDir: first });
  const kept = service.build({ rootDir: second });
  service.cancel(first);
  assert.deepEqual(await cancelled, { ok: false, cancelled: true, error: 'Graph scan cancelled.' });
  assert.equal((await kept).ok, true);
  assert.equal(await service.getCached(first), null);
  assert.equal((await service.build({ rootDir: first })).ok, true);
});

test('errors: a folder that is gone gives an error, not a hang', async (t) => {
  const dir = await createFolder(t, {});
  const result = await new GraphService().build({ rootDir: path.join(dir, 'missing') });
  assert.equal(result.ok, false);
  assert.equal(result.cancelled, false);
});

test('worker: ends as soon as the graph is ready, even when python could not start', async (t) => {
  const dir = await createRepo(t, { 'a.py': '1\n' });
  const service = new GraphService(() => {}, 'python3-is-not-installed');
  const before = process.getActiveResourcesInfo().filter((r) => r === 'MessagePort').length;
  await service.build({ rootDir: dir });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(process.getActiveResourcesInfo().filter((r) => r === 'MessagePort').length, before);
});
