import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildEnv } from '../gitService';
import {
  Analysis,
  URL_HOLE,
  addRoute,
  clientUrlSegments,
  dropLongLines,
  mountedPrefixes,
  routeSegments,
  snippetOf,
  symbolId,
} from './analysis';
import { PYTHON_HELPER } from './pythonHelper';

interface At {
  line: number;
  column: number;
}
/** What both parsers report about one file. Names stay as written; the resolver works out what they mean. */
interface PythonFacts {
  imports: Array<
    At & { module: string; level: number; name: string | null; alias: string | null; deferred: boolean }
  >;
  symbols: Array<
    At & { qual: string; kind: 'function' | 'class' | 'method'; bases: string[]; signature: string | null }
  >;
  calls: Array<At & { expr: string; scope: string | null }>;
  /** `name = expr`, and annotated names. `self.x = ...` has the class as its scope. */
  vars: Array<{ scope: string | null; name: string; expr: string; prefix?: string | null }>;
  routes: Array<
    At & { router: string; method: string; route: string; handler: string | null; view?: string | null }
  >;
  http: Array<At & { method: string; url: string; scope: string | null }>;
  /** `urls`: the child is a Django urls module, not a router object. */
  mounts: Array<
    Partial<At> & {
      parent: string;
      child: string | null;
      prefix: string;
      urls?: boolean;
      /** Flask: the prefix given here is used in place of the blueprint's own. */
      replaces?: boolean;
    }
  >;
  main: boolean;
}

const HELPER_TIMEOUT_MS = 120_000;

/**
 * On macOS, `/usr/bin/python3` is an xcrun stub that pops up a GUI prompt to install Xcode
 * Command Line Tools when neither CLT nor Xcode is installed. Finder-launched apps also inherit a
 * minimal PATH that omits user Python managers (pyenv, uv, mise, asdf, python.org).
 */
export function resolvePythonCommand(
  pythonCommand: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = fs.existsSync,
  homeDir: string = os.homedir()
): string | null {
  if (platform !== 'darwin' || pythonCommand !== 'python3') return pythonCommand;
  const pathDirs = (env.PATH ?? '').split(':').filter(Boolean);
  const extraDirs = [
    path.join(homeDir, '.pyenv', 'shims'),
    path.join(homeDir, '.local', 'share', 'mise', 'shims'),
    path.join(homeDir, '.asdf', 'shims'),
    path.join(homeDir, '.local', 'bin'),
    '/Library/Frameworks/Python.framework/Versions/Current/bin',
  ];
  const hasApplePython =
    exists('/Library/Developer/CommandLineTools/usr/bin/python3') ||
    exists('/Applications/Xcode.app/Contents/Developer/usr/bin/python3');
  const seen = new Set<string>();
  for (const dir of [...pathDirs, ...extraDirs]) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    const candidate = path.join(dir, 'python3');
    if (candidate === '/usr/bin/python3' && !hasApplePython) continue;
    if (exists(candidate)) return candidate;
  }
  return null;
}

/** Facts for each file python could parse. Rejects when python itself can't run. */
function runAstHelper(
  rootDir: string,
  files: string[],
  pythonCommand: string
): Promise<Map<string, PythonFacts>> {
  const env = { ...buildEnv(), PYTHONIOENCODING: 'utf-8' };
  const resolved = resolvePythonCommand(pythonCommand, env);
  if (!resolved) return Promise.reject(new Error('python3 not found'));
  return new Promise((resolve, reject) => {
    const child = spawn(resolved, ['-I', '-c', PYTHON_HELPER], {
      cwd: rootDir,
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: HELPER_TIMEOUT_MS,
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', reject);
    child.stdin.on('error', () => {}); // the 'close' handler reports an early exit
    child.on('close', (code) => {
      const facts = new Map<string, PythonFacts>();
      for (const line of Buffer.concat(chunks).toString('utf-8').split('\n')) {
        try {
          const parsed = JSON.parse(line) as { path: string; facts?: PythonFacts };
          if (parsed.facts) facts.set(parsed.path, parsed.facts);
        } catch {
          // The last line is cut short when the helper times out.
        }
      }
      if (facts.size === 0 && code !== 0) reject(new Error(`python exited with ${code}`));
      else resolve(facts);
    });
    child.stdin.end(JSON.stringify(files));
  });
}

/** The same as from_regex in the helper. */
function fromRegex(route: string): string {
  return route
    .replace(/^\^|\$$/g, '')
    .replace(/\(\?P<(\w+)>(?:[^()]|\([^()]*\))*\)/g, '<$1>')
    .replace(/\((?:[^()]|\([^()]*\))*\)/g, '<x>')
    .replace(/\/\?/g, '/')
    .replace(/\\(\W)/g, '$1');
}

/** Line-based stand-in for the AST helper: no python on this machine, or a file it can't parse. */
export function parsePythonLightly(source: string): PythonFacts {
  const facts: PythonFacts = {
    imports: [],
    symbols: [],
    calls: [],
    vars: [],
    routes: [],
    http: [],
    mounts: [],
    main: false,
  };
  // Blank out docstrings, but keep their newlines so line numbers hold.
  const text = dropLongLines(source).replace(/("""|''')[\s\S]*?\1/g, (s) => s.replace(/[^\n]/g, ' '));
  // Join `from x import (\n a,\n b\n)` onto its first line.
  const joined = text.replace(
    /^([ \t]*from[^\n(]*import[ \t]*)\(([^)]*)\)/gm,
    (_m, head: string, names: string) =>
      head + names.replace(/#[^\n]*/g, '').replace(/\n/g, ' ') + '\n'.repeat(names.split('\n').length - 1)
  );
  const scopes: Array<{ indent: number; qual: string; kind: 'class' | 'function' | 'method' }> = [];
  let decorators: Array<Omit<PythonFacts['routes'][number], 'handler'>> = [];

  joined.split(/\r?\n/).forEach((raw, i) => {
    const code = raw.replace(/(^|\s)#.*$/, '$1');
    if (!code.trim()) return;
    const indent = code.length - code.trimStart().length;
    while (scopes.length > 0 && indent <= scopes[scopes.length - 1].indent) scopes.pop();
    const scope = scopes[scopes.length - 1];
    const at = { line: i + 1, column: indent + 1 };
    let m: RegExpExecArray | null;

    if ((m = /^\s*from\s+(\.*)([\w.]*)\s+import\s+(.+)$/.exec(code))) {
      for (const part of m[3].split(',')) {
        const [name, alias] = part.trim().split(/\s+as\s+/);
        if (!name) continue;
        facts.imports.push({ ...at, module: m[2], level: m[1].length, name, alias: alias ?? null, deferred: Boolean(scope) && scope.kind !== 'class' });
      }
      return;
    }
    if ((m = /^\s*import\s+(.+)$/.exec(code))) {
      for (const part of m[1].split(',')) {
        const [module, alias] = part.trim().split(/\s+as\s+/);
        facts.imports.push({ ...at, module, level: 0, name: null, alias: alias ?? null, deferred: Boolean(scope) && scope.kind !== 'class' });
      }
      return;
    }
    if (/^if\s+__name__\s*==/.test(code)) facts.main = true;

    if ((m = /^\s*@([\w.]+)\.(get|post|put|patch|delete|route)\(\s*["']([^"']*)["'](.*)$/.exec(code))) {
      const listed = /methods\s*=\s*[[(]([^\])]*)/.exec(m[4])?.[1].match(/\w+/g);
      const methods = m[2] === 'route' ? (listed ?? ['GET']) : [m[2]];
      for (const method of methods) {
        decorators.push({ ...at, router: m[1], method: method.toUpperCase(), route: m[3] });
      }
      return;
    }
    if ((m = /^\s*(?:async\s+)?(def|class)\s+(\w+)\s*(?:\(([^)]*))?/.exec(code))) {
      const isMethod = scope?.kind === 'class' && m[1] === 'def';
      if (!scope || isMethod) {
        const qual = isMethod ? `${scope.qual}.${m[2]}` : m[2];
        const kind = m[1] === 'class' ? 'class' : isMethod ? 'method' : 'function';
        const args = (m[3] ?? '').split(',').map((a) => a.trim()).filter(Boolean);
        facts.symbols.push({
          ...at,
          qual,
          kind,
          bases: kind === 'class' ? args.filter((a) => !a.includes('=')) : [],
          signature: kind === 'class' ? null : `(${args.map((a) => a.split(/[:=]/)[0].trim()).join(', ')})`,
        });
        for (const d of decorators) facts.routes.push({ ...d, handler: qual });
        scopes.push({ indent, qual, kind });
      }
      decorators = [];
      return;
    }

    const where = scope?.qual ?? null;
    if ((m = /^\s*(self\.)?(\w+)\s*(?::[^=]+)?=\s*([\w.]+)\(/.exec(code))) {
      const prefix = /(?:url_)?prefix\s*=\s*["']([^"']*)/.exec(code)?.[1];
      facts.vars.push({
        scope: m[1] ? (where?.split('.')[0] ?? null) : where,
        name: m[2],
        expr: `${m[3]}()`,
        prefix,
      });
    }
    if ((m = /(?<![\w.])([\w.]+)\.(include_router|register_blueprint)\(\s*([\w.]+)(.*)$/.exec(code))) {
      const prefix = /prefix\s*=\s*["']([^"']*)/.exec(m[4])?.[1];
      const replaces = m[2] === 'register_blueprint' && prefix !== undefined;
      facts.mounts.push({ parent: m[1], child: m[3], prefix: prefix ?? '', replaces });
    }
    if ((m = /\b(path|re_path|url)\(\s*r?["']([^"']*)["']\s*,\s*(include\(\s*["']?)?([\w.]+)/.exec(code))) {
      const route = m[1] === 'path' ? m[2] : fromRegex(m[2]);
      if (m[3]) facts.mounts.push({ ...at, parent: 'urlpatterns', child: m[4], prefix: route, urls: true });
      else {
        const view = m[4].replace(/\.as_view$/, '');
        facts.routes.push({ ...at, router: 'urlpatterns', method: 'ANY', route, handler: null, view });
      }
    }
    const http = /(?<![\w.])([\w.]*(?:request|http|client|session|api)\w*)\.(get|post|put|patch|delete)\(\s*(f?)["']([^"']+)/gi;
    while ((m = http.exec(code))) {
      const url = m[3] ? m[4].replace(/\{[^}]*\}/g, URL_HOLE) : m[4];
      facts.http.push({ line: i + 1, column: m.index + 1, method: m[2].toUpperCase(), url, scope: where });
    }
    const withoutStrings = code.replace(/"[^"\n]*"|'[^'\n]*'/g, (s) => '"'.padEnd(s.length, ' '));
    const call = /(?<![\w.])([A-Za-z_][\w.]*)\s*\(/g;
    while ((m = call.exec(withoutStrings))) {
      facts.calls.push({ line: i + 1, column: m.index + 1, expr: m[1], scope: where });
    }
  });
  return facts;
}

/** What a dotted name turned out to be. */
type Target =
  | { kind: 'module'; fileId: string }
  | { kind: 'class' | 'function' | 'variable'; fileId: string; qual: string };

const MAX_HOPS = 12;

/** Top-level modules of Python itself. A file of the repo with the same name is not what an import means. */
const STANDARD_MODULES = new Set(
  (
    'abc antigravity argparse array ast asyncio atexit base64 bdb ' +
    'binascii bisect builtins bz2 cProfile calendar cmath cmd code ' +
    'codecs codeop collections colorsys compileall concurrent configparser contextlib contextvars ' +
    'copy copyreg csv ctypes curses dataclasses datetime dbm decimal ' +
    'difflib dis doctest email encodings ensurepip enum errno faulthandler ' +
    'fcntl filecmp fileinput fnmatch fractions ftplib functools gc genericpath ' +
    'getopt getpass gettext glob graphlib grp gzip hashlib heapq ' +
    'hmac html http idlelib imaplib importlib inspect io ipaddress ' +
    'itertools json keyword linecache locale logging lzma mailbox marshal ' +
    'math mimetypes mmap modulefinder msvcrt multiprocessing netrc nt ntpath ' +
    'nturl2path numbers opcode operator optparse os pathlib pdb pickle ' +
    'pickletools pkgutil platform plistlib poplib posix posixpath pprint profile ' +
    'pstats pty pwd py_compile pyclbr pydoc pydoc_data pyexpat queue ' +
    'quopri random re readline reprlib resource rlcompleter runpy sched ' +
    'secrets select selectors shelve shlex shutil signal site smtplib ' +
    'socket socketserver sqlite3 sre_compile sre_constants sre_parse ssl stat statistics ' +
    'string stringprep struct subprocess symtable sys sysconfig syslog tabnanny ' +
    'tarfile tempfile termios textwrap this threading time timeit tkinter ' +
    'token tokenize tomllib trace traceback tracemalloc tty turtle turtledemo ' +
    'types typing unicodedata unittest urllib uuid venv warnings wave ' +
    'weakref webbrowser winreg winsound wsgiref xml xmlrpc zipapp zipfile ' +
    'zipimport zlib zoneinfo'
  ).split(' ')
);

class PythonResolver {
  private readonly symbols = new Map<string, Map<string, PythonFacts['symbols'][number]>>();
  private readonly bySuffix = new Map<string, string[]>();

  constructor(private readonly facts: Map<string, PythonFacts>) {
    for (const [fileId, f] of facts) {
      this.symbols.set(fileId, new Map(f.symbols.map((s) => [s.qual, s])));
      const segments = fileId.replace(/(\/__init__)?\.py$/, '').split('/');
      for (let i = 0; i < segments.length; i++) {
        const suffix = segments.slice(i).join('/');
        this.bySuffix.set(suffix, [...(this.bySuffix.get(suffix) ?? []), fileId]);
      }
    }
  }

  private fileAt(modulePath: string): string | null {
    for (const candidate of [`${modulePath}.py`, `${modulePath}/__init__.py`]) {
      if (this.facts.has(candidate)) return candidate;
    }
    return null;
  }

  module(fromFile: string, name: string, level: number): string | null {
    const asPath = name.split('.').filter(Boolean).join('/');
    const dir = path.posix.dirname(fromFile);
    if (level > 0) {
      const base = path.posix.join(dir, ...Array<string>(level - 1).fill('..'));
      const joined = asPath ? path.posix.join(base, asPath) : base;
      return joined === '.' ? this.fileAt('__init__') : this.fileAt(joined);
    }
    if (!asPath) return null;
    // The root comes before Python's own modules, so a package there can share a name: profile.models
    if (STANDARD_MODULES.has(name.split('.')[0])) return asPath.includes('/') ? this.fileAt(asPath) : null;
    const isScript = this.facts.get(fromFile)?.main;
    // The folder on sys.path may be the repo root or any folder above the importing file.
    for (let base = dir; ; base = path.posix.dirname(base)) {
      const prefix = base === '.' ? '' : `${base}/`;
      // A package's own folder is only searched for a script run from it. Elsewhere in a package,
      // `import redis` never means a sibling redis.py.
      const isPackage = !(isScript && base === dir) && this.facts.has(`${prefix}__init__.py`);
      const found = isPackage ? null : this.fileAt(prefix + asPath);
      if (found && found !== fromFile) return found;
      if (base === '.') break;
    }
    if (!asPath.includes('/')) return null; // one word is more likely an installed package
    const matches = (this.bySuffix.get(asPath) ?? []).filter((f) => f !== fromFile);
    return matches.length === 1 ? matches[0] : null;
  }

  /** The file an import statement loads: a submodule when the imported name is one. */
  importTarget(fromFile: string, imp: PythonFacts['imports'][number]): string | null {
    if (imp.name) {
      const prefix = imp.module ? `${imp.module}.` : '';
      const submodule = this.module(fromFile, prefix + imp.name, imp.level);
      if (submodule) return submodule;
    }
    return this.module(fromFile, imp.module, imp.level);
  }

  /** A name defined or imported at the top of a module. */
  private inModule(fileId: string, name: string, hops: number): Target | null {
    if (hops > MAX_HOPS) return null;
    const facts = this.facts.get(fileId);
    if (!facts) return null;
    const symbol = this.symbols.get(fileId)?.get(name);
    if (symbol) return { kind: symbol.kind === 'class' ? 'class' : 'function', fileId, qual: name };
    if (facts.vars.some((v) => v.scope === null && v.name === name)) {
      return { kind: 'variable', fileId, qual: name };
    }
    for (const imp of facts.imports) {
      if (imp.name === '*') {
        const source = this.module(fileId, imp.module, imp.level);
        const found = source && source !== fileId ? this.inModule(source, name, hops + 1) : null;
        if (found) return found;
      } else if (imp.name && (imp.alias ?? imp.name) === name) {
        const source = this.module(fileId, imp.module, imp.level);
        const found = source && source !== fileId ? this.inModule(source, imp.name, hops + 1) : null;
        if (found) return found;
        const submodule = this.importTarget(fileId, imp);
        if (submodule && submodule !== source) return { kind: 'module', fileId: submodule };
      } else if (!imp.name && imp.alias === name) {
        const source = this.module(fileId, imp.module, 0);
        if (source) return { kind: 'module', fileId: source };
      }
    }
    const child = fileId.endsWith('__init__.py') ? this.module(fileId, name, 1) : null;
    return child ? { kind: 'module', fileId: child } : null;
  }

  private member(target: Target, name: string, hops: number): Target | null {
    if (hops > MAX_HOPS) return null;
    if (target.kind === 'module') return this.inModule(target.fileId, name, hops + 1);
    if (target.kind === 'variable') {
      const variable = this.facts
        .get(target.fileId)
        ?.vars.find((v) => v.scope === null && v.name === target.qual);
      const type = variable && this.resolve(target.fileId, variable.expr, null, hops + 1);
      return type && type.kind !== 'variable' ? this.member(type, name, hops + 1) : null;
    }
    if (target.kind !== 'class') return null;
    const method = this.symbols.get(target.fileId)?.get(`${target.qual}.${name}`);
    if (method) return { kind: 'function', fileId: target.fileId, qual: method.qual };
    const attribute = this.facts
      .get(target.fileId)
      ?.vars.find((v) => v.scope === target.qual && v.name === name);
    if (attribute) return this.resolve(target.fileId, attribute.expr, `${target.qual}.__init__`, hops + 1);
    for (const base of this.symbols.get(target.fileId)?.get(target.qual)?.bases ?? []) {
      const parent = this.resolve(target.fileId, base, null, hops + 1);
      const found = parent && this.member(parent, name, hops + 1);
      if (found) return found;
    }
    return null;
  }

  /** Resolves `expr` as written in `scope` of a file. An instance counts as its class. */
  resolve(fileId: string, expr: string, scope: string | null, hops = 0): Target | null {
    if (hops > MAX_HOPS) return null;
    const parts = expr.split('.');
    const head = parts[0].replace(/\(\)$/, '');
    const facts = this.facts.get(fileId);
    if (!facts) return null;

    let current: Target | null = null;
    let used = 1;
    const className = scope?.split('.')[0];
    if ((head === 'self' || head === 'cls' || head === 'super') && className) {
      current = { kind: 'class', fileId, qual: className };
      if (head === 'super') {
        const base = this.symbols.get(fileId)?.get(className)?.bases[0];
        current = base ? this.resolve(fileId, base, null, hops + 1) : null;
      }
    } else {
      const local = scope && facts.vars.find((v) => v.scope === scope && v.name === head);
      if (local) {
        // `user = user.reload()` would look itself up forever.
        current =
          local.expr.split(/[.(]/)[0] === head
            ? this.inModule(fileId, local.expr.replace(/\(\)$/, ''), hops + 1)
            : this.resolve(fileId, local.expr, scope, hops + 1);
      } else {
        current = this.inModule(fileId, head, hops);
        if (!current) {
          // `import a.b.c` binds `a`, but the code says a.b.c.f()
          for (const imp of facts.imports) {
            if (imp.name || imp.alias || !(expr === imp.module || expr.startsWith(`${imp.module}.`))) continue;
            const length = imp.module.split('.').length;
            const module = this.module(fileId, imp.module, 0);
            if (module && length >= used) {
              current = { kind: 'module', fileId: module };
              used = length;
            }
          }
        }
      }
      if (parts[0].endsWith('()') && current?.kind === 'function') return null; // return types are unknown
    }
    for (let i = used; current && i < parts.length; i++) {
      current = this.member(current, parts[i].replace(/\(\)$/, ''), hops);
      if (parts[i].endsWith('()') && i < parts.length - 1 && current?.kind === 'function') return null;
    }
    return current;
  }
}

/** Loaded by Django by name. */
const DJANGO_FILE =
  /(^|\/)(settings|urls|admin|apps|models)\.py$|(^|\/)(settings|management\/commands|templatetags)\/[^/]+\.py$/;

export async function analyzePython(
  rootDir: string,
  files: string[],
  texts: Map<string, string>,
  analysis: Analysis,
  pythonCommand: string
): Promise<'ast' | 'fallback'> {
  const parsed = await runAstHelper(rootDir, files, pythonCommand).catch(() => null);
  const facts = new Map<string, PythonFacts>();
  const sources = new Map<string, string[]>();
  for (const fileId of files) {
    const text = texts.get(fileId)!;
    sources.set(fileId, text.split(/\r?\n/));
    facts.set(fileId, parsed?.get(fileId) ?? parsePythonLightly(text));
  }

  for (const [fileId, f] of facts) {
    for (const s of f.symbols) {
      analysis.addSymbol(fileId, s.qual, s.kind, {
        line: s.line,
        column: s.column,
        exported: !s.qual.split('.').some((part) => part.startsWith('_') && !part.endsWith('__')),
        signature: s.signature ?? undefined,
      });
    }
    if (f.main) analysis.entryFiles.add(fileId);
  }

  const resolver = new PythonResolver(facts);
  const symbolOf = (fileId: string, qual: string | null): string | undefined => {
    const id = qual ? symbolId(fileId, qual) : undefined;
    return id && analysis.symbols.has(id) ? id : undefined;
  };
  const routerKey = (fileId: string, expr: string): string => {
    const target = resolver.resolve(fileId, expr, null);
    return target?.kind === 'variable' ? `${target.fileId}:${target.qual}` : `${fileId}:${expr}`;
  };
  const mounts = new Map<string, Array<{ parent: string; prefix: string; replaces?: boolean }>>();

  if (files.some((f) => path.posix.basename(f) === 'manage.py')) {
    for (const file of files) if (DJANGO_FILE.test(file)) analysis.entryFiles.add(file);
  }

  for (const [fileId, f] of facts) {
    const lines = sources.get(fileId)!;
    for (const imp of f.imports) {
      const target = resolver.importTarget(fileId, imp);
      if (!target) continue;
      analysis.addReference({
        kind: 'import',
        sourceFileId: fileId,
        targetFileId: target,
        deferred: imp.deferred,
        line: imp.line,
        column: imp.column,
        snippet: snippetOf(lines, imp.line),
      });
    }
    for (const call of f.calls) {
      const target = resolver.resolve(fileId, call.expr, call.scope);
      if (!target || target.kind === 'module' || target.kind === 'variable') continue;
      analysis.addReference({
        kind: 'call',
        sourceFileId: fileId,
        targetFileId: target.fileId,
        sourceSymbolId: symbolOf(fileId, call.scope),
        targetSymbolId: symbolOf(target.fileId, target.qual),
        line: call.line,
        column: call.column,
        snippet: snippetOf(lines, call.line),
      });
    }
    for (const call of f.http) {
      const segments = clientUrlSegments(call.url);
      if (!segments) continue;
      analysis.endpoints.push({
        protocol: 'http',
        role: 'caller',
        method: call.method,
        segments,
        fileId,
        symbolId: symbolOf(fileId, call.scope),
        line: call.line,
        column: call.column,
        snippet: snippetOf(lines, call.line),
      });
    }
    for (const m of f.mounts) {
      if (!m.child) continue;
      const urls = m.urls ? resolver.module(fileId, m.child, 0) : null;
      const child = urls ? `${urls}:urlpatterns` : routerKey(fileId, m.child);
      const mount = { parent: routerKey(fileId, m.parent), prefix: m.prefix, replaces: m.replaces };
      mounts.set(child, [...(mounts.get(child) ?? []), mount]);
      if (urls && m.line && m.column) {
        const { line, column } = m;
        // Django loads it once the app runs, not while this file is being imported.
        analysis.addReference({
          kind: 'import',
          sourceFileId: fileId,
          targetFileId: urls,
          deferred: true,
          line,
          column,
          snippet: snippetOf(lines, line),
        });
      }
    }
  }

  const ownPrefix = (key: string): string => {
    const split = key.lastIndexOf(':');
    const router = facts
      .get(key.slice(0, split))
      ?.vars.find((v) => v.scope === null && v.name === key.slice(split + 1));
    return router?.prefix ?? '';
  };
  /** Every path a router is served under: one per place it is mounted. */
  const prefixesOf = (key: string): string[] =>
    mountedPrefixes(
      key,
      (k) => mounts.get(k) ?? [],
      (k, mount) => `${mount?.prefix ?? ''}/${mount?.replaces ? '' : ownPrefix(k)}`
    );

  for (const [fileId, f] of facts) {
    for (const r of f.routes) {
      // A Django route is declared in urls.py, but the code that runs is the view.
      const view = r.view ? resolver.resolve(fileId, r.view, null) : null;
      const served = view && view.kind !== 'module' ? view.fileId : fileId;
      const declared = view
        ? facts.get(served)?.symbols.find((s) => 'qual' in view && s.qual === view.qual)
        : undefined;
      const { line, column } = declared ?? r;
      for (const prefix of prefixesOf(routerKey(fileId, r.router))) {
        addRoute(analysis, served, r.method, routeSegments(`${prefix}/${r.route}`), { line, column });
      }
    }
  }
  return parsed ? 'ast' : 'fallback';
}
