import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import ts from 'typescript';
import { GraphService } from '../dist-electron/graph/graphService.js';
import { resolvePythonCommand } from '../dist-electron/graph/pythonAnalyzer.js';

// One fixture per defect found in review. Expected values come from how each language or framework
// behaves, not from the analyzer.

const execFileAsync = promisify(execFile);
const NO_PYTHON = 'jscode-no-such-python';

const runGit = (cwd, args) => execFileAsync('git', args, { cwd });

async function writeFiles(root, files) {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(root, relPath);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, Array.isArray(content) ? content.join('\n') + '\n' : content);
  }
}

async function createRepo(t, files) {
  // realpath, because macOS's tmpdir is itself behind a symlink.
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jscode-graph-reg-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await runGit(dir, ['init', '-q']);
  await writeFiles(dir, files);
  await runGit(dir, ['add', '-A']);
  return dir;
}

async function buildDir(t, rootDir, { python, maxFiles, onProgress = () => {} } = {}) {
  const service = new GraphService(onProgress, ...(python ? [python] : []));
  t.after(() => service.cancelAll());
  const result = await service.build({ rootDir, maxFiles });
  assert.equal(result.ok, true, result.error);
  return result.graph;
}

const buildRepo = async (t, files, options) => buildDir(t, await createRepo(t, files), options);

const ids = (graph) => graph.files.map((f) => f.id).sort();
const unused = (graph) => graph.files.filter((f) => f.isUnused).map((f) => f.id).sort();
const cycleSets = (graph) => graph.cycles.map((c) => [...c].sort().join(',')).sort();

/** File pairs as 'source -> target', so a whole kind can be compared at once. */
const pairs = (graph, kind) =>
  [
    ...new Set(graph.edges.filter((e) => e.kind === kind).map((e) => `${e.sourceFileId} -> ${e.targetFileId}`)),
  ].sort();

/** HTTP edges as 'source -> target route'. */
const httpTargets = (graph) =>
  [
    ...new Set(
      graph.edges.filter((e) => e.kind === 'http').map((e) => `${e.sourceFileId} -> ${e.targetSymbolId}`)
    ),
  ].sort();

const PYTHONS = [
  ['ast', undefined],
  ['fallback', NO_PYTHON],
];

describe('graph regressions', { concurrency: 4 }, () => {
  // -------------------------------------------------------------------------
  // Cycles
  // -------------------------------------------------------------------------

  test('cycles: type-only and unused imports make none in TypeScript', async (t) => {
    const graph = await buildRepo(t, {
      // `import { B }` without `type`, but only used as a type, so tsc drops it.
      'typed/a.ts': ["import { B } from './b';", 'export class A { b?: B; }'],
      'typed/b.ts': ["import { A } from './a';", 'export class B { make() { return new A(); } }'],
      'spare/c.ts': ["import { d } from './d';", 'export const c = 1;'],
      'spare/d.ts': ["import { c } from './c';", 'export const d = c + 1;'],
      'real/e.ts': ["import { f } from './f';", 'export const e = () => f;'],
      'real/f.ts': ["import { e } from './e';", 'export const f = () => e;'],
    });
    assert.deepEqual(cycleSets(graph), ['real/e.ts,real/f.ts']);
    assert.equal(
      graph.edges.some((e) => e.isCycle && !e.sourceFileId.startsWith('real/')),
      false
    );
    // Still a dependency, only not a loop at run time.
    assert.ok(pairs(graph, 'import').includes('typed/a.ts -> typed/b.ts'));
  });

  test('cycles: unused imports still load the file in plain JavaScript', async (t) => {
    const graph = await buildRepo(t, {
      'c.js': ["import { d } from './d.js';", 'export const c = 1;'],
      'd.js': ["import { c } from './c.js';", 'export const d = c + 1;'],
    });
    assert.deepEqual(cycleSets(graph), ['c.js,d.js']);
  });

  for (const [label, python] of PYTHONS) {
    test(`cycles (python ${label}): an import inside a function makes none`, async (t) => {
      const graph = await buildRepo(
        t,
        {
          'lazy/__init__.py': '',
          'lazy/a.py': ['from lazy import b', '', 'def a():', '    return b.b()'],
          'lazy/b.py': ['def b():', '    from lazy.a import a', '    return a'],
          'eager/__init__.py': '',
          'eager/c.py': ['from eager import d'],
          'eager/d.py': ['from eager import c'],
        },
        { python }
      );
      assert.equal(graph.stats.pythonParser, label);
      assert.deepEqual(cycleSets(graph), ['eager/c.py,eager/d.py']);
      assert.ok(pairs(graph, 'import').includes('lazy/b.py -> lazy/a.py'));
    });
  }

  // -------------------------------------------------------------------------
  // Python names
  // -------------------------------------------------------------------------

  for (const [label, python] of PYTHONS) {
    test(`python (${label}): standard library imports do not lead to repo files`, async (t) => {
      const graph = await buildRepo(
        t,
        {
          'app/__init__.py': '',
          'app/logging.py': ['def getLogger(name):', '    return name'],
          'app/utils/__init__.py': '',
          'app/utils/json.py': ['def dumps(x):', '    return x'],
          'app/main.py': [
            'import logging',
            'import json',
            'from logging import getLogger',
            'logging.getLogger("x")',
            'getLogger("y")',
            'json.dumps({})',
          ],
          'app/own.py': ['from app.logging import getLogger', 'from .utils import json', 'getLogger("z")', 'json.dumps(1)'],
        },
        { python }
      );
      assert.equal(graph.stats.pythonParser, label);
      const fromMain = graph.edges.filter((e) => e.sourceFileId === 'app/main.py').map((e) => e.id);
      assert.deepEqual(fromMain, []);
      assert.deepEqual(pairs(graph, 'call'), ['app/own.py -> app/logging.py', 'app/own.py -> app/utils/json.py']);
    });
  }

  // -------------------------------------------------------------------------
  // Files that cannot be read or parsed
  // -------------------------------------------------------------------------

  test('robustness: files deleted or unreadable mid-scan do not fail it', async (t) => {
    const files = {
      'a.ts': ["import { b } from './b';", 'b();'],
      'b.ts': ['export function b() {}'],
      'good_a.py': ['from good_b import b', 'b()'],
      'good_b.py': ['def b():', '    return 1'],
    };
    const doomed = [];
    for (const ext of ['ts', 'js', 'py', 'go']) doomed.push(`gone.${ext}`, `blocked.${ext}`);
    for (const id of doomed) files[id] = '\n';
    // For each stage, take the files away when it is announced.
    for (const stage of ['discover', 'typescript', 'python', 'other']) {
      const dir = await createRepo(t, files);
      let done;
      const graph = await buildDir(t, dir, {
        onProgress: (event) => {
          if (event.stage !== stage || done) return;
          done = Promise.all(
            doomed.map(async (id) => {
              await fs.rm(path.join(dir, id), { force: true });
              // A folder in its place fails to read even for root, which chmod does not.
              if (id.startsWith('blocked')) await fs.mkdir(path.join(dir, id));
            })
          );
        },
      });
      await done;
      assert.ok(done, `no ${stage} progress`);
      assert.deepEqual(pairs(graph, 'call'), ['a.ts -> b.ts', 'good_a.py -> good_b.py'], stage);
      for (const id of ['a.ts', 'b.ts', 'good_a.py', 'good_b.py']) assert.ok(ids(graph).includes(id), `${stage}: ${id}`);
    }
  });

  test('robustness: a tracked file deleted before the scan does not fail it', async (t) => {
    const dir = await createRepo(t, {
      'a.ts': ["import { b } from './b';", "import { gone } from './gone';", 'b();', 'gone();'],
      'b.ts': ['export function b() {}'],
      'gone.ts': ['export function gone() {}'],
      'gone.py': ['x = 1'],
    });
    await fs.rm(path.join(dir, 'gone.ts'));
    await fs.rm(path.join(dir, 'gone.py'));
    const graph = await buildDir(t, dir);
    assert.deepEqual(ids(graph), ['a.ts', 'b.ts']);
    assert.deepEqual(pairs(graph, 'call'), ['a.ts -> b.ts']);
  });

  test('robustness: very deeply nested generated code does not fail the scan', async (t) => {
    const depth = 6000;
    const graph = await buildRepo(t, {
      'a.ts': ["import { b } from './b';", 'b();'],
      'b.ts': ['export function b() {}'],
      'p.py': ['from q import q', 'q()'],
      'q.py': ['def q():', '    return 1'],
      'gen/sum.ts': `export const sum = ${Array(depth).fill('1').join(' + ')};\n`,
      'gen/array.js': `export const nested = ${'['.repeat(depth)}${']'.repeat(depth)};\n`,
      'gen/calls.js': `export const chain = x${'.then()'.repeat(depth)};\n`,
      'gen/sum.py': `total = ${Array(depth).fill('1').join(' + ')}\n`,
      'gen/array.py': `nested = ${'['.repeat(depth)}${']'.repeat(depth)}\n`,
    });
    assert.deepEqual(pairs(graph, 'call'), ['a.ts -> b.ts', 'p.py -> q.py']);
    assert.equal(graph.stats.pythonParser, 'ast');
    assert.equal(graph.files.length, 9);
  });

  // -------------------------------------------------------------------------
  // HTTP servers
  // -------------------------------------------------------------------------

  test('http: Express routers mounted behind middleware, via require, nested and twice', async (t) => {
    const router = (route) => [
      "import { Router } from 'express';",
      'const router = Router();',
      `router.get('${route}', (req, res) => res.json([]));`,
      'export default router;',
    ];
    const graph = await buildRepo(t, {
      'server/app.js': [
        "import express from 'express';",
        "import { auth } from './auth.js';",
        "import guarded from './guarded.js';",
        "import outer from './outer.js';",
        "import twice from './twice.js';",
        'const app = express();',
        "app.use('/guarded', auth, express.json(), guarded);",
        "app.use('/outer', outer);",
        "app.use('/v1', twice);",
        "app.use('/v2', twice);",
      ],
      'server/auth.js': ['export const auth = (req, res, next) => next();'],
      'server/guarded.js': router('/list'),
      'server/outer.js': [
        "import { Router } from 'express';",
        "import inner from './inner.js';",
        'const router = Router();',
        "router.use('/inner', inner);",
        'export default router;',
      ],
      'server/inner.js': router('/leaf'),
      'server/twice.js': router('/things'),
      'cjs/app.js': [
        "const express = require('express');",
        'const app = express();',
        "const users = require('./users');",
        "app.use('/users', users);",
        "app.use('/orders', require('./orders'));",
      ],
      'cjs/users.js': [
        "const express = require('express');",
        'const router = express.Router();',
        "router.get('/all', (req, res) => res.json([]));",
        'module.exports = router;',
      ],
      'cjs/orders.js': [
        "const router = require('express').Router();",
        "router.get('/open', (req, res) => res.json([]));",
        'module.exports = router;',
      ],
      'web/guarded.js': ["fetch('/guarded/list');"],
      'web/inner.js': ["fetch('/outer/inner/leaf');"],
      'web/v1.js': ["fetch('/v1/things');"],
      'web/v2.js': ["fetch('/v2/things');"],
      'web/users.js': ["fetch('/users/all');"],
      'web/orders.js': ["fetch('/orders/open');"],
      'web/unmounted.js': ["fetch('/v3/things');"],
    });
    assert.deepEqual(httpTargets(graph), [
      'web/guarded.js -> server/guarded.js#GET /guarded/list',
      'web/inner.js -> server/inner.js#GET /outer/inner/leaf',
      'web/orders.js -> cjs/orders.js#GET /orders/open',
      'web/users.js -> cjs/users.js#GET /users/all',
      'web/v1.js -> server/twice.js#GET /v1/things',
      'web/v2.js -> server/twice.js#GET /v2/things',
    ]);
  });

  test('http: a Fastify plugin function takes the prefix it is registered with', async (t) => {
    const graph = await buildRepo(t, {
      'server/app.ts': [
        "import Fastify from 'fastify';",
        "import users from './users';",
        'const app = Fastify();',
        "app.register(users, { prefix: '/api/users' });",
      ],
      'server/users.ts': [
        "import type { FastifyInstance } from 'fastify';",
        'export default async function users(fastify: FastifyInstance) {',
        "  fastify.get('/list', async () => []);",
        '}',
      ],
      'web/list.ts': ["fetch('/api/users/list');"],
    });
    assert.deepEqual(httpTargets(graph), ['web/list.ts -> server/users.ts#GET /api/users/list']);
  });

  const djangoSite = {
    'manage.py': ['import sys'],
    'conf/__init__.py': '',
    'shop/__init__.py': '',
    'shop/views.py': ['def archive(request, year):', '    return None', '', 'def detail(request, pk):', '    return None'],
  };
  // The spec does not say whether a Django route belongs to urls.py or to the view.
  for (const [label, python] of PYTHONS) {
    test(`http (python ${label}): Django include and + static()`, async (t) => {
      const graph = await buildRepo(
        t,
        {
          ...djangoSite,
          'conf/urls.py': [
            'from django.conf import settings',
            'from django.conf.urls.static import static',
            'from django.urls import include, path',
            '',
            'urlpatterns = [',
            '    path("shop/", include("shop.urls")),',
            '] + static(settings.MEDIA_URL, document_root=settings.MEDIA_ROOT)',
          ],
          'shop/urls.py': [
            'from django.urls import path',
            'from . import views',
            '',
            'urlpatterns = [path("items/<int:pk>/", views.detail)]',
          ],
          'web/detail.ts': ["fetch('/shop/items/3/');"],
        },
        { python }
      );
      assert.equal(graph.stats.pythonParser, label);
      const targets = pairs(graph, 'http');
      assert.equal(targets.length, 1, `http edges: ${targets}`);
      assert.match(targets[0], /^web\/detail\.ts -> shop\/(urls|views)\.py$/);
    });

    test(`http (python ${label}): Django re_path`, async (t) => {
      const graph = await buildRepo(
        t,
        {
          ...djangoSite,
          'conf/urls.py': [
            'from django.urls import re_path',
            'from shop import views',
            '',
            'urlpatterns = [',
            '    re_path(r"^archive/(?P<year>[0-9]{4})/$", views.archive),',
            ']',
          ],
          'web/archive.ts': ["fetch('/archive/2024/');"],
        },
        { python }
      );
      assert.equal(graph.stats.pythonParser, label);
      const targets = pairs(graph, 'http');
      assert.equal(targets.length, 1, `http edges: ${targets}`);
      assert.match(targets[0], /^web\/archive\.ts -> (conf\/urls|shop\/views)\.py$/);
    });
  }

  // -------------------------------------------------------------------------
  // HTTP and IPC clients
  // -------------------------------------------------------------------------

  test('http: fetch with a const URL, and window.fetch', async (t) => {
    const graph = await buildRepo(t, {
      'server.ts': [
        "import express from 'express';",
        'const app = express();',
        "app.get('/api/one', () => {});",
        "app.get('/api/two', () => {});",
        "app.get('/api/three', () => {});",
        "app.get('/api/four/:id', () => {});",
      ],
      'web/urls.ts': ["export const TWO_URL = '/api/two';", "export const API = '/api';"],
      'web/local.ts': ["const URL_ONE = '/api/one';", 'export const one = () => fetch(URL_ONE);'],
      'web/imported.ts': ["import { TWO_URL } from './urls';", 'export const two = () => fetch(TWO_URL);'],
      'web/window.ts': ["export const three = () => window.fetch('/api/three');"],
      'web/template.ts': ["import { API } from './urls';", 'export const four = (id: string) => fetch(`${API}/four/${id}`);'],
    });
    assert.deepEqual(httpTargets(graph), [
      'web/imported.ts -> server.ts#GET /api/two',
      'web/local.ts -> server.ts#GET /api/one',
      'web/template.ts -> server.ts#GET /api/four/*',
      'web/window.ts -> server.ts#GET /api/three',
    ]);
  });

  test('http: $.get is a client, not a route', async (t) => {
    const graph = await buildRepo(t, {
      'server.js': ["const express = require('express');", 'const app = express();', "app.get('/api/list', () => {});"],
      'web/page.js': ["$.get('/api/list', (data) => data);"],
      'web/orphan.js': ["$.get('/api/none', (data) => data);"],
    });
    assert.deepEqual(httpTargets(graph), ['web/page.js -> server.js#GET /api/list']);
    const routes = graph.files.flatMap((f) => f.symbols.filter((s) => s.kind === 'route').map((s) => s.id));
    assert.deepEqual(routes, ['server.js#GET /api/list']);
  });

  test('ipc: channels named in a constants object', async (t) => {
    const graph = await buildRepo(t, {
      'shared/channels.ts': ["export const CHANNELS = { READ: 'fs:read', WRITE: 'fs:write' };"],
      'electron/main.ts': [
        "import { ipcMain } from 'electron';",
        "import { CHANNELS } from '../shared/channels';",
        'ipcMain.handle(CHANNELS.READ, () => 1);',
        'ipcMain.on(CHANNELS.WRITE, () => {});',
      ],
      'electron/preload.ts': [
        "import { ipcRenderer } from 'electron';",
        "import { CHANNELS } from '../shared/channels';",
        'export const read = () => ipcRenderer.invoke(CHANNELS.READ);',
        "export const write = () => ipcRenderer.send('fs:write');",
      ],
    });
    assert.deepEqual(pairs(graph, 'ipc'), ['electron/preload.ts -> electron/main.ts']);
    assert.deepEqual(
      graph.edges.filter((e) => e.kind === 'ipc').map((e) => e.targetSymbolId).sort(),
      ['electron/main.ts#fs:read', 'electron/main.ts#fs:write']
    );
  });

  // -------------------------------------------------------------------------
  // Unused files
  // -------------------------------------------------------------------------

  test('unused: files Next.js loads by name are not', async (t) => {
    const component = ['export default function Page() { return null; }'];
    const graph = await buildRepo(t, {
      'package.json': '{ "name": "site", "dependencies": { "next": "15.0.0" } }',
      'next.config.mjs': ['export default {};'],
      'middleware.ts': ['export function middleware() {}'],
      'app/layout.tsx': component,
      'app/page.tsx': component,
      'app/blog/[slug]/page.tsx': component,
      'app/blog/loading.tsx': component,
      'app/blog/error.tsx': component,
      'app/not-found.tsx': component,
      'pages/about.tsx': component,
      'pages/_app.tsx': component,
      'lib/dead.ts': ['export const dead = 1;'],
    });
    assert.deepEqual(unused(graph), ['lib/dead.ts']);
  });

  test('unused: files Django loads by name are not', async (t) => {
    const graph = await buildRepo(t, {
      'manage.py': ['import os', 'os.environ.setdefault("DJANGO_SETTINGS_MODULE", "conf.settings")'],
      'conf/__init__.py': '',
      'conf/settings.py': ['ROOT_URLCONF = "conf.urls"'],
      'conf/urls.py': ['urlpatterns = []'],
      'conf/wsgi.py': ['application = None'],
      'conf/asgi.py': ['application = None'],
      'shop/__init__.py': '',
      'shop/admin.py': ['X = 1'],
      'shop/apps.py': ['X = 1'],
      'shop/models.py': ['X = 1'],
      'shop/migrations/__init__.py': '',
      'shop/migrations/0001_initial.py': ['X = 1'],
      'shop/management/__init__.py': '',
      'shop/management/commands/__init__.py': '',
      'shop/management/commands/sync.py': ['X = 1'],
      'shop/dead.py': ['X = 1'],
    });
    assert.deepEqual(unused(graph), ['shop/dead.py']);
  });

  test('unused: a capped scan reports none', async (t) => {
    const files = {};
    for (let i = 0; i < 8; i++) files[`src/m${i}.ts`] = [`export const m${i} = 1;`];
    const dir = await createRepo(t, files);
    const capped = await buildDir(t, dir, { maxFiles: 4 });
    assert.equal(capped.truncated, true);
    assert.deepEqual(unused(capped), []);
    assert.equal(unused(await buildDir(t, dir)).length, 8);
  });

  test('unused: a scan of a folder inside a repo reports none, because the rest may use its files', async (t) => {
    const dir = await createRepo(t, {
      'src/app.ts': ["import { helper } from './lib/helper';", 'helper();'],
      'src/lib/helper.ts': ['export const helper = () => 1;'],
      'src/lib/dead.ts': ['export const dead = 1;'],
    });
    const inside = await buildDir(t, path.join(dir, 'src', 'lib'));
    assert.equal(inside.isInsideRepo, true);
    assert.deepEqual(unused(inside), []);
    const whole = await buildDir(t, dir);
    assert.equal(whole.isInsideRepo, false);
    assert.deepEqual(unused(whole), ['src/lib/dead.ts']);
  });

  // -------------------------------------------------------------------------
  // Module resolution
  // -------------------------------------------------------------------------

  test('ts: a tsconfig without moduleResolution still resolves imports', async (t) => {
    // For module ES2015 and later, TypeScript's own default here is `classic`, which ignores node_modules
    // and index files.
    for (const module of ['ESNext', 'ES2020']) {
      const graph = await buildRepo(t, {
        'tsconfig.json': JSON.stringify({ compilerOptions: { module, target: 'ES2020' }, include: ['src'] }),
        'src/lib/index.ts': ['export function lib() { return 1; }'],
        'src/use.ts': ["import { lib } from './lib';", 'lib();'],
      });
      assert.deepEqual(pairs(graph, 'call'), ['src/use.ts -> src/lib/index.ts'], module);
      assert.deepEqual(pairs(graph, 'import'), ['src/use.ts -> src/lib/index.ts'], module);
    }
  });

  test('ts: monorepo packages import each other by package name', async (t) => {
    const graph = await buildRepo(t, {
      'package.json': '{ "name": "root", "private": true, "workspaces": ["packages/*"] }',
      'packages/core/package.json': '{ "name": "@acme/core", "main": "dist/index.js", "types": "dist/index.d.ts" }',
      'packages/core/src/index.ts': ['export function core() { return 1; }'],
      'packages/plain/package.json': '{ "name": "plain", "main": "src/index.ts" }',
      'packages/plain/src/index.ts': ['export function plain() { return 1; }'],
      'packages/web/package.json': '{ "name": "@acme/web", "dependencies": { "@acme/core": "*", "plain": "*" } }',
      'packages/web/src/use.ts': [
        "import { core } from '@acme/core';",
        "import { plain } from 'plain';",
        "import { other } from '@acme/core-other';",
        'core();',
        'plain();',
        'other();',
      ],
    });
    const expected = [
      'packages/web/src/use.ts -> packages/core/src/index.ts',
      'packages/web/src/use.ts -> packages/plain/src/index.ts',
    ];
    assert.deepEqual(pairs(graph, 'import'), expected);
    assert.deepEqual(pairs(graph, 'call'), expected);
  });

  test('js: foo.js beside foo.d.ts resolves to the source', async (t) => {
    const graph = await buildRepo(t, {
      'foo.js': ['export function foo() { return 1; }'],
      'foo.d.ts': ['export declare function foo(): number;'],
      'use.ts': ["import { foo } from './foo';", 'foo();'],
      'useJs.js': ["import { foo } from './foo.js';", 'foo();'],
    });
    for (const kind of ['import', 'call']) {
      const found = pairs(graph, kind);
      for (const pair of ['use.ts -> foo.js', 'useJs.js -> foo.js']) {
        assert.ok(found.includes(pair), `missing ${kind} ${pair} in ${found}`);
      }
    }
    assert.equal(unused(graph).includes('foo.js'), false);
  });

  // -------------------------------------------------------------------------
  // Other languages
  // -------------------------------------------------------------------------

  test('go: /* inside a string does not start a comment', async (t) => {
    const graph = await buildRepo(t, {
      'go.mod': ['module example.com/app', '', 'go 1.22'],
      'main.go': [
        'package main',
        '',
        'import "example.com/app/util"',
        '',
        'var glob = "assets/*"',
        'var raw = `more/*`',
        '',
        'func main() {',
        '\tutil.Hello()',
        '}',
        '',
        'var end = "*/x"',
      ],
      'util/hello.go': ['package util', '', 'func Hello() {}'],
    });
    assert.deepEqual(pairs(graph, 'call'), ['main.go -> util/hello.go']);
    assert.ok(graph.files.find((f) => f.id === 'main.go').symbols.some((s) => s.name === 'main'));
  });

  test('go: f.Close() on another type makes no edge', async (t) => {
    const graph = await buildRepo(t, {
      'go.mod': ['module example.com/app', '', 'go 1.22'],
      'main.go': [
        'package main',
        '',
        'import "os"',
        '',
        'func main() {',
        '\tf, _ := os.Open("x")',
        '\tf.Close()',
        '}',
      ],
      // The same package, so nothing but the type of f tells them apart.
      'conn.go': ['package main', '', 'type Conn struct{}', '', 'func (c *Conn) Close() {}'],
    });
    assert.deepEqual(graph.edges.map((e) => e.id), []);
  });

  // -------------------------------------------------------------------------
  // Discovery and speed
  // -------------------------------------------------------------------------

  test('discovery: a submodule folder with a dot in its name', async (t) => {
    const sub = await createRepo(t, { 'lib.ts': ['export function lib() { return 1; }'] });
    const commit = ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'x'];
    await runGit(sub, commit);
    const dir = await createRepo(t, { 'use.ts': ["import { lib } from './vendor/lib.js/lib';", 'lib();'] });
    await runGit(dir, ['-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', sub, 'vendor/lib.js']);
    const graph = await buildDir(t, dir);
    assert.deepEqual(ids(graph), ['use.ts', 'vendor/lib.js/lib.ts']);
    assert.deepEqual(pairs(graph, 'call'), ['use.ts -> vendor/lib.js/lib.ts']);
  });

  test('ts: case-mismatched imports still link and detect cycles on case-insensitive filesystems', async (t) => {
    if (ts.sys.useCaseSensitiveFileNames) return;
    const graph = await buildRepo(t, {
      'MyFile.ts': ["import { run } from './APP';", 'export function helper() { return run(); }'],
      'app.ts': ["import { helper } from './myfile';", 'export function run() { return helper(); }'],
    });
    assert.deepEqual(pairs(graph, 'import').sort(), ['MyFile.ts -> app.ts', 'app.ts -> MyFile.ts']);
    assert.deepEqual(graph.cycles, [['MyFile.ts', 'app.ts']]);
  });

  test('python (darwin): skips Apple /usr/bin/python3 stub without CLT and finds user shims', () => {
    const finderEnv = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
    // Without CLT or user Python, /usr/bin/python3 is Apple's GUI stub and must be skipped.
    assert.equal(
      resolvePythonCommand('python3', finderEnv, 'darwin', (p) => p === '/usr/bin/python3', '/Users/u'),
      null
    );
    // With CLT installed, /usr/bin/python3 is usable.
    assert.equal(
      resolvePythonCommand(
        'python3',
        finderEnv,
        'darwin',
        (p) => p === '/usr/bin/python3' || p === '/Library/Developer/CommandLineTools/usr/bin/python3',
        '/Users/u'
      ),
      '/usr/bin/python3'
    );
    // With pyenv installed and Finder's minimal PATH, finds pyenv shim instead of the stub.
    assert.equal(
      resolvePythonCommand(
        'python3',
        finderEnv,
        'darwin',
        (p) => p === '/usr/bin/python3' || p === '/Users/u/.pyenv/shims/python3',
        '/Users/u'
      ),
      '/Users/u/.pyenv/shims/python3'
    );
  });

  test('speed: very long lines finish fast', async (t) => {
    const calls = 'a(1);'.repeat(60_000);
    const dir = await createRepo(t, {
      'min.js': `function a(){}${calls}\n`,
      'spaces.go': `package main\nvar x = "${' '.repeat(300_000)}"\n`,
      'word.go': `package main\nvar y = "${'a'.repeat(300_000)}"\n`,
      'calls.rs': `fn a() {}\nfn b() { ${calls} }\n`,
      'long.py': `x = "${'a '.repeat(150_000)}"\n`,
      'word.py': `x = "${'a'.repeat(300_000)}"\n`,
      'dots.py': `x = ${'a.'.repeat(100_000)}b\n`,
    });
    for (const python of [undefined, NO_PYTHON]) {
      const start = performance.now();
      const graph = await buildDir(t, dir, { python });
      const took = performance.now() - start;
      assert.equal(graph.files.length, 7);
      assert.ok(took < 6000, `took ${Math.round(took)}ms`);
    }
  });
});
