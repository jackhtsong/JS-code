import * as path from 'path';
import ts from 'typescript';
import {
  Analysis,
  URL_HOLE,
  addRoute,
  clientUrlSegments,
  mountedPrefixes,
  routeSegments,
  snippetOf,
  symbolId,
} from './analysis';
import type { GraphSymbolKind } from './types';

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'all']);
const NEXT_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const SERVER_FACTORY = /\b(express|Router|fastify|Fastify|Hono|KoaRouter|restify|polka)\b[\w.]*\s*\(/;
const SERVER_NAME = /(^|\.)(app|router|server|fastify|routes?)$|(Router|App|Server)$/;
const CLIENT_NAME = /axios|http|client|api|request|fetch|^\$?ky$|^got$|superagent|^\$$|^jQuery$/i;
/** Never a server, even when its last argument is a callback: `$.get('/users', render)`. */
const ONLY_CLIENT_NAME = /^\$$|jquery|axios|client|request|superagent/i;

const DEFAULT_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.Preserve,
  esModuleInterop: true,
};

/** Files that share compiler options, and so one type checker. */
interface ProgramGroup {
  options: ts.CompilerOptions;
  files: string[];
}

/** Express-style routers: a route's full path depends on where its router is mounted. */
interface PendingRoute {
  fileId: string;
  router: string;
  method: string;
  route: string;
  line: number;
  column: number;
}
interface Mount {
  parent: string;
  child: string;
  prefix: string;
}

const toPosix = (p: string) => p.split(path.sep).join('/');

function readConfig(rootDir: string, relPath: string): ts.ParsedCommandLine | null {
  const absPath = path.join(rootDir, relPath);
  const { config } = ts.readConfigFile(absPath, ts.sys.readFile);
  if (!config) return null;
  return ts.parseJsonConfigFileContent(config, ts.sys, path.dirname(absPath), undefined, absPath);
}

/**
 * Without a `moduleResolution`, an ES module config gets the `classic` lookup, which finds no
 * `./lib/index.ts`. Repos configured like that are built by a bundler.
 */
function withBundlerLookup(options: ts.CompilerOptions): ts.CompilerOptions {
  const { ESNext, ES2015, CommonJS } = ts.ModuleKind;
  const target = options.target ?? ts.ScriptTarget.ES5;
  const module = options.module ?? (target >= ts.ScriptTarget.ES2015 ? ES2015 : CommonJS);
  const isClassic =
    options.moduleResolution === ts.ModuleResolutionKind.Classic ||
    (options.moduleResolution === undefined && module !== CommonJS && module <= ESNext);
  return isClassic
    ? { ...options, module: ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler }
    : options;
}

type PackageJson = Record<string, unknown>;

function readPackage(absPath: string): PackageJson {
  try {
    const json: unknown = JSON.parse((ts.sys.readFile(absPath) ?? '').replace(/^\uFEFF/, ''));
    return json && typeof json === 'object' ? (json as PackageJson) : {};
  } catch {
    return {};
  }
}

/** Folders that npm, yarn, or pnpm treat as packages of this repo. */
function workspacePatterns(
  rootDir: string,
  packages: Array<{ dir: string; json: PackageJson }>
): RegExp[] {
  const globs = packages.flatMap(({ dir, json }) => {
    const { workspaces } = json;
    const listed = Array.isArray(workspaces) ? workspaces : (workspaces as PackageJson | undefined)?.packages;
    return Array.isArray(listed) ? listed.map((g) => path.posix.join(dir, String(g))) : [];
  });
  const pnpm = ts.sys.readFile(path.join(rootDir, 'pnpm-workspace.yaml')) ?? '';
  const pnpmPackages = /^packages:[ \t]*\r?\n((?:[ \t]*(?:-.*|#.*)?\r?\n?)*)/m.exec(pnpm)?.[1] ?? '';
  for (const m of pnpmPackages.matchAll(/^\s*-\s*["']?([^"'#\s]+)/gm)) globs.push(path.posix.normalize(m[1]));
  return globs
    .filter((g) => !g.startsWith('!'))
    .map((g) => {
      const pattern = g
        .replace(/\/$/, '')
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*+/g, (stars) => (stars.length > 1 ? '.*' : '[^/]*'));
      return new RegExp(`^${pattern}$`);
    });
}

/** Points the packages of a monorepo at their source: their `main` is build output, or not installed. */
function workspacePaths(rootDir: string, files: Set<string>, manifests: string[]): ts.MapLike<string[]> {
  const paths: ts.MapLike<string[]> = {};
  const packages = manifests
    .filter((m) => path.posix.basename(m) === 'package.json')
    .map((m) => ({ dir: path.posix.dirname(m), json: readPackage(path.join(rootDir, m)) }));
  const members = workspacePatterns(rootDir, packages);
  // Without a workspace list, a name that is installed from the registry means that package.
  const installed = new Set(
    packages.flatMap(({ json }) =>
      Object.entries({ ...(json.dependencies as object), ...(json.devDependencies as object) })
        .filter(([, version]) => !/^(workspace|file|link|portal):|^\*$/.test(String(version)))
        .map(([name]) => name)
    )
  );
  for (const { dir, json } of packages) {
    const { name } = json;
    if (dir === '.' || typeof name !== 'string' || !name) continue;
    if (members.length > 0 ? !members.some((m) => m.test(dir)) : installed.has(name)) continue;
    const own = (json.exports as Record<string, unknown> | undefined)?.['.'] ?? json.exports;
    const declared = [json.source, json.module, json.main, json.types, own, ...Object.values(Object(own))]
      .filter((v) => typeof v === 'string')
      .map((v) => path.posix.join(dir, v));
    const guessed = ['src/index', 'index', 'src/main', 'lib/index'].flatMap((stem) =>
      ['.ts', '.tsx', '.js', '.jsx', '.mjs'].map((ext) => `${dir}/${stem}${ext}`)
    );
    const entry = [...declared, ...guessed].find((f) => files.has(f));
    if (entry) paths[name] = [path.join(rootDir, entry)];
    paths[`${name}/*`] = [path.join(rootDir, dir, '*'), path.join(rootDir, dir, 'src/*')];
  }
  return paths;
}

/** Options that change where output goes, and nothing about what the code means. */
const OUTPUT_OPTIONS = [
  'configFilePath',
  'outDir',
  'outFile',
  'rootDir',
  'declaration',
  'declarationDir',
  'declarationMap',
  'emitDeclarationOnly',
  'sourceMap',
  'tsBuildInfoFile',
];

/**
 * Gives every file the options of the tsconfig that includes it, else of the closest one above it
 * (tests often sit outside `include` but use the same path aliases), else defaults.
 */
function groupByConfig(
  rootDir: string,
  files: string[],
  manifests: string[],
  /** Files without imports or exports. What they declare is global in their program. */
  scripts: Set<string>
): ProgramGroup[] {
  const packages = workspacePaths(rootDir, new Set(files), manifests);
  const prepare = (raw: ts.CompilerOptions): ts.CompilerOptions => {
    const options: ts.CompilerOptions = {
      ...withBundlerLookup(raw),
      paths: { ...packages, ...raw.paths },
      allowJs: true,
      checkJs: false,
      noEmit: true,
      composite: false,
      incremental: false,
      skipLibCheck: true,
      types: [],
    };
    for (const name of OUTPUT_OPTIONS) delete options[name];
    return options;
  };
  const configs = manifests
    .filter((m) => /(^|\/)(tsconfig[^/]*|jsconfig)\.json$/.test(m))
    .sort(
      (a, b) =>
        b.split('/').length - a.split('/').length ||
        Number(/\/?tsconfig\.json$/.test(b)) - Number(/\/?tsconfig\.json$/.test(a)) ||
        a.localeCompare(b)
    )
    .flatMap((relPath) => {
      const parsed = readConfig(rootDir, relPath);
      if (!parsed) return [];
      const dir = path.posix.dirname(relPath);
      return [
        {
          prefix: dir === '.' ? '' : `${dir}/`,
          options: prepare(parsed.options),
          includes: new Set(parsed.fileNames.map((f) => toPosix(path.relative(rootDir, f)))),
          files: [] as string[],
        },
      ];
    });
  const rest: ProgramGroup = { options: prepare(DEFAULT_OPTIONS), files: [] };
  for (const file of files) {
    const group =
      configs.find((c) => c.includes.has(file)) ??
      configs.find((c) => file.startsWith(c.prefix)) ??
      rest;
    group.files.push(file);
  }
  // A program costs a fifth of a second before it reads any code, so equal configs share one.
  const merged = new Map<string, ProgramGroup>();
  for (const { options, files: members } of [...configs, rest]) {
    if (members.length === 0) continue;
    const isShareable = !members.some((f) => scripts.has(f));
    const key = isShareable ? JSON.stringify(options) : `own:${merged.size}`;
    const group = merged.get(key);
    if (group) group.files.push(...members);
    else merged.set(key, { options, files: members });
  }
  return [...merged.values()];
}

function isFunctionLike(node: ts.Expression | undefined): boolean {
  if (!node) return false;
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return true;
  // memo(() => ...), forwardRef((props, ref) => ...)
  return ts.isCallExpression(node) && /(^|\.)(memo|forwardRef)$/.test(node.expression.getText())
    ? true
    : false;
}

/** `(req, res) => ...`, which only a server calls. */
function takesRequest(node: ts.Expression): boolean {
  return (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    node.parameters.length >= 2 &&
    /^_?(req|request)$/.test(node.parameters[0].name.getText())
  );
}

function functionKind(name: string, fileId: string): GraphSymbolKind {
  if (/^use[A-Z]/.test(name)) return 'hook';
  if (/^[A-Z]/.test(name) && /\.[jt]sx$/.test(fileId)) return 'component';
  return 'function';
}

function signatureOf(node: ts.Node, source: ts.SourceFile): string | undefined {
  let fn: ts.Node | undefined = node;
  if (ts.isVariableDeclaration(node)) fn = node.initializer;
  else if (ts.isBinaryExpression(node)) fn = node.right;
  if (fn && ts.isCallExpression(fn)) fn = fn.arguments[0];
  if (!fn || !ts.isFunctionLike(fn)) return undefined;
  const params = fn.parameters.map((p) => p.name.getText(source).replace(/\s+/g, ' ')).join(', ');
  return `(${params})`;
}

const MAX_DEPTH = 5000;

/** Generated code this deep takes the type checker minutes, or overflows its stack and loses the whole group. */
function isTooDeep(source: ts.SourceFile): boolean {
  let level: ts.Node[] = [source];
  for (let depth = 0; level.length > 0; depth++) {
    if (depth > MAX_DEPTH) return true;
    const next: ts.Node[] = [];
    for (const node of level) ts.forEachChild(node, (child) => void next.push(child));
    level = next;
  }
  return false;
}

/** Finds declarations by position, so a symbol from one program can be named in another. */
const declKey = (fileId: string, node: ts.Node) => `${fileId}:${node.pos}:${node.kind}`;

/** `module.exports = value` gives '', and `exports.name = value` gives the name. Null for anything else. */
function commonJsExport(node: ts.Node): { name: string; value: ts.Expression; assignment: ts.BinaryExpression } | null {
  if (!ts.isExpressionStatement(node) || !ts.isBinaryExpression(node.expression)) return null;
  const { left, right, operatorToken } = node.expression;
  if (operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isPropertyAccessExpression(left)) return null;
  const match = /^(?:module\.exports|(?:module\.)?exports\.(\w+))$/.exec(left.getText());
  return match && { name: match[1] ?? '', value: right, assignment: node.expression };
}

/** Records a file's top-level symbols and returns which declaration each one is. */
function collectSymbols(
  source: ts.SourceFile,
  fileId: string,
  analysis: Analysis,
  declared: Map<string, string>
): void {
  const exportedNames = new Set<string>();
  for (const statement of source.statements) {
    if (
      ts.isExportDeclaration(statement) &&
      !statement.moduleSpecifier &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const e of statement.exportClause.elements) {
        exportedNames.add((e.propertyName ?? e.name).text);
      }
    } else if (ts.isExportAssignment(statement) && ts.isIdentifier(statement.expression)) {
      exportedNames.add(statement.expression.text);
    }
    const cjs = commonJsExport(statement);
    if (cjs && ts.isIdentifier(cjs.value)) exportedNames.add(cjs.value.text);
    if (cjs && !cjs.name && ts.isObjectLiteralExpression(cjs.value)) {
      for (const p of cjs.value.properties) {
        if (ts.isShorthandPropertyAssignment(p)) exportedNames.add(p.name.text);
        else if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.initializer)) {
          exportedNames.add(p.initializer.text);
        }
      }
    }
  }

  const add = (
    node: ts.Node,
    nameNode: ts.Node,
    name: string,
    kind: GraphSymbolKind,
    exported: boolean
  ) => {
    const { line, character } = source.getLineAndCharacterOfPosition(nameNode.getStart(source));
    const id = analysis.addSymbol(fileId, name, kind, {
      line: line + 1,
      column: character + 1,
      exported,
      signature: signatureOf(node, source),
    });
    declared.set(declKey(fileId, node), id);
  };
  const isExported = (node: ts.Node, name: string) =>
    exportedNames.has(name) ||
    (ts.canHaveModifiers(node) &&
      Boolean(ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)));

  const addClass = (node: ts.ClassLikeDeclaration, name: string, exported: boolean) => {
    add(node, node.name ?? node, name, 'class', exported);
    for (const member of node.members) {
      const isMethod =
        ts.isMethodDeclaration(member) ||
        (ts.isPropertyDeclaration(member) && isFunctionLike(member.initializer));
      if (isMethod && member.name) {
        add(member, member.name, `${name}.${member.name.getText(source)}`, 'method', exported);
      }
    }
  };

  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement)) {
      const name = statement.name?.text ?? 'default';
      if (!statement.body) continue; // overload signature
      add(statement, statement.name ?? statement, name, functionKind(name, fileId), isExported(statement, name));
    } else if (ts.isClassDeclaration(statement)) {
      const name = statement.name?.text ?? 'default';
      addClass(statement, name, isExported(statement, name));
    } else if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        const name = decl.name.text;
        const exported = isExported(statement, name);
        if (isFunctionLike(decl.initializer)) {
          add(decl, decl.name, name, functionKind(name, fileId), exported);
        } else if (exported) {
          add(decl, decl.name, name, 'variable', true);
        }
      }
    } else if (
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement)
    ) {
      const name = statement.name.text;
      if (isExported(statement, name)) add(statement, statement.name, name, 'type', true);
    } else if (ts.isExportAssignment(statement) && isFunctionLike(statement.expression)) {
      add(statement, statement, 'default', 'function', true);
    } else {
      const cjs = commonJsExport(statement);
      if (cjs && isFunctionLike(cjs.value)) {
        const name = cjs.name || 'default';
        add(cjs.assignment, cjs.assignment.left, name, functionKind(name, fileId), true);
      }
    }
  }
}

const MAX_TEXT_HOPS = 8;

/** An empty value is a placeholder, and one set elsewhere in its file is only a starting value. */
function isReassigned(property: ts.PropertyAssignment): boolean {
  if (ts.isStringLiteralLike(property.initializer) && !property.initializer.text) return true;
  const name = property.name.getText().replace(/\W/g, '\\$&');
  return new RegExp(`\\.${name}\\s*(?:[+?|&]{0,2}=(?![=>]))`).test(property.getSourceFile().text);
}

/** What a name stands for: the value of a `const`, or of a property in an object literal. */
function constantValue(node: ts.Expression, checker: ts.TypeChecker): ts.Expression | undefined {
  let symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const decl = symbol?.valueDeclaration;
  if (!decl) return undefined;
  if (ts.isPropertyAssignment(decl)) return isReassigned(decl) ? undefined : decl.initializer;
  const isConst = ts.isVariableDeclaration(decl) && ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const;
  const isFixed =
    ts.isPropertyDeclaration(decl) &&
    Boolean(ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Readonly);
  return isConst || isFixed
    ? (decl as ts.VariableDeclaration | ts.PropertyDeclaration).initializer
    : undefined;
}

/** Text of a string-valued expression. Unknown parts become URL_HOLE. Null when nothing is known. */
function textOf(node: ts.Expression, checker: ts.TypeChecker, hops = 0): string | null {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
    return textOf(node.expression, checker, hops);
  }
  if (ts.isTemplateExpression(node)) {
    return (
      node.head.text +
      node.templateSpans
        .map((span) => (textOf(span.expression, checker, hops) ?? URL_HOLE) + span.literal.text)
        .join('')
    );
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = textOf(node.left, checker, hops);
    const right = textOf(node.right, checker, hops);
    return left === null && right === null ? null : (left ?? URL_HOLE) + (right ?? URL_HOLE);
  }
  if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
    const type = checker.getTypeAtLocation(node);
    if (type.isStringLiteral()) return type.value;
    const value = hops < MAX_TEXT_HOPS ? constantValue(node, checker) : undefined;
    return value ? textOf(value, checker, hops + 1) : null;
  }
  return null;
}

function isInFunction(node: ts.Node): boolean {
  for (let n = node.parent; n; n = n.parent) if (ts.isFunctionLike(n)) return true;
  return false;
}

function propertyOf(node: ts.Expression | undefined, name: string): ts.Expression | undefined {
  if (!node || !ts.isObjectLiteralExpression(node)) return undefined;
  for (const p of node.properties) {
    if (ts.isPropertyAssignment(p) && p.name.getText() === name) return p.initializer;
  }
  return undefined;
}

/** Route served by a Next.js file, from its place under `app/` or `pages/api/`. */
function nextRoute(fileId: string): { route: string; style: 'app' | 'pages' } | null {
  const app = /(?:^|\/)app\/((?:.+\/)?)route\.[jt]sx?$/.exec(fileId);
  if (app) {
    const segments = app[1].split('/').filter((s) => s && !/^\(.*\)$|^@/.test(s));
    return { route: `/${segments.join('/')}`, style: 'app' };
  }
  const pages = /(?:^|\/)pages\/(api\/.+)\.[jt]sx?$/.exec(fileId);
  return pages ? { route: `/${pages[1].replace(/\/index$/, '')}`, style: 'pages' } : null;
}

export function analyzeTypeScript(
  rootDir: string,
  files: string[],
  texts: Map<string, string>,
  manifests: string[],
  analysis: Analysis,
  onProgress: (message: string) => void
): void {
  const known = new Set(files);
  const knownLower = ts.sys.useCaseSensitiveFileNames
    ? null
    : new Map(files.map((f) => [f.toLowerCase(), f]));
  const declared = new Map<string, string>();
  const routes: PendingRoute[] = [];
  const mounts: Mount[] = [];
  const toFileId = (absPath: string): string | null => {
    const rel = toPosix(path.relative(rootDir, absPath));
    if (known.has(rel)) return rel;
    return knownLower?.get(rel.toLowerCase()) ?? null;
  };

  // Symbols first, for every file, because a call can target a file in another program.
  onProgress(`Reading ${files.length} TypeScript and JavaScript files...`);
  const scripts = new Set<string>();
  const parseable = files.filter((fileId) => {
    try {
      const source = ts.createSourceFile(fileId, texts.get(fileId)!, ts.ScriptTarget.Latest, true);
      collectSymbols(source, fileId, analysis, declared);
      if (!ts.isExternalModule(source) && !/\brequire\s*\(|\bexports\b/.test(source.text)) scripts.add(fileId);
      return !isTooDeep(source);
    } catch {
      return false; // Generated code nested too deep for the parser. It keeps its card, without details.
    }
  });
  const checkable = new Set(parseable);

  /** The JavaScript file that a hand-written `foo.d.ts` next to it describes. */
  const implementationOf = (fileId: string): string => {
    if (!/\.d\.[cm]?ts$/.test(fileId)) return fileId;
    const stem = fileId.replace(/\.d\.[cm]?ts$/, '');
    return ['.js', '.mjs', '.cjs', '.jsx'].map((ext) => stem + ext).find((f) => known.has(f)) ?? fileId;
  };

  /** The recorded symbol a node is in, or is. */
  const symbolAround = (fileId: string, node: ts.Node): string | undefined => {
    for (let n: ts.Node | undefined = node; n; n = n.parent) {
      const id = declared.get(declKey(fileId, n));
      if (id) return id;
    }
    return undefined;
  };

  const analyzeFile = (
    fileId: string,
    source: ts.SourceFile,
    checker: ts.TypeChecker,
    getSource: (fileId: string) => ts.SourceFile | undefined,
    options: ts.CompilerOptions,
    resolveModule: (specifier: string, source: ts.SourceFile) => string | null
  ) => {
    const lines = source.text.split(/\r?\n/);
    const siteOf = (node: ts.Node) => {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      return { line: line + 1, column: character + 1, snippet: snippetOf(lines, line + 1) };
    };
    const declarationOf = (node: ts.Node): ts.Declaration | undefined => {
      let symbol = checker.getSymbolAtLocation(node);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      return symbol?.valueDeclaration ?? symbol?.declarations?.[0];
    };

    // JavaScript runs every import. TypeScript drops those it only needs for types, unless told not to.
    const dropsUnusedImports =
      !/\.[cm]?jsx?$/.test(fileId) &&
      !options.verbatimModuleSyntax &&
      !options.preserveValueImports &&
      options.importsNotUsedAsValues === undefined;
    const usedAsValue = new Set<string>();
    const isType = (name: ts.Identifier): boolean => {
      let symbol = checker.getSymbolAtLocation(name);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      // A package that isn't installed has no declarations, so nothing is known about it.
      return Boolean(symbol?.declarations?.length) && !(symbol!.flags & ts.SymbolFlags.Value);
    };
    /** Whether an import is gone at runtime. Call it once the rest of the file was visited. */
    const isErased = (node: ts.ImportDeclaration): boolean => {
      const clause = node.importClause;
      if (!clause) return false;
      if (clause.isTypeOnly) return true;
      const named = clause.namedBindings;
      const elements = named && ts.isNamedImports(named) ? named.elements : [];
      if (named && ts.isNamedImports(named) && elements.length === 0 && !clause.name) return false;
      if (!clause.name && elements.length > 0 && elements.every((e) => e.isTypeOnly)) return true;
      if (!dropsUnusedImports) return false;
      const names = [
        ...(clause.name ? [clause.name] : []),
        ...(named && ts.isNamespaceImport(named) ? [named.name] : []),
        ...elements.filter((e) => !e.isTypeOnly).map((e) => e.name),
      ];
      return names.every((name) => !usedAsValue.has(name.text) || isType(name));
    };
    const isErasedExport = (node: ts.ExportDeclaration): boolean => {
      if (node.isTypeOnly) return true;
      if (!node.exportClause || !ts.isNamedExports(node.exportClause)) return false;
      const { elements } = node.exportClause;
      return (
        elements.length > 0 &&
        elements.every(
          (e) => e.isTypeOnly || (dropsUnusedImports && ts.isIdentifier(e.name) && isType(e.name))
        )
      );
    };

    const addImport = (specifier: ts.Expression, deferred: boolean) => {
      if (!ts.isStringLiteralLike(specifier)) return;
      const target = resolveModule(specifier.text, source);
      if (!target) return;
      analysis.addReference({
        kind: 'import',
        sourceFileId: fileId,
        targetFileId: target,
        deferred,
        ...siteOf(specifier),
      });
    };

    const addCall = (callee: ts.Expression | ts.JsxTagNameExpression) => {
      const nameNode = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
      if (!ts.isIdentifier(nameNode)) return;
      const decl = declarationOf(nameNode);
      // A method of an interface or an inline type is a shape. The code it runs is somewhere else.
      if (!decl || ts.isInterfaceDeclaration(decl.parent) || ts.isTypeLiteralNode(decl.parent)) return;
      const declaredIn = toFileId(decl.getSourceFile().fileName);
      if (!declaredIn) return;
      const target = implementationOf(declaredIn);
      if (target === declaredIn && decl.getSourceFile().isDeclarationFile) return;
      const described = symbolId(target, nameNode.text);
      analysis.addReference({
        kind: 'call',
        sourceFileId: fileId,
        targetFileId: target,
        sourceSymbolId: symbolAround(fileId, callee),
        targetSymbolId:
          target === declaredIn
            ? symbolAround(target, decl)
            : analysis.symbols.has(described)
              ? described
              : undefined,
        ...siteOf(nameNode),
      });
    };

    /** Keys a function by the declaration that names it, which is what an import of it leads to. */
    const functionKey = (file: string, fn: ts.Node): string => {
      const named =
        ts.isVariableDeclaration(fn.parent) || ts.isExportAssignment(fn.parent) || ts.isBinaryExpression(fn.parent);
      return declKey(file, named ? fn.parent : fn);
    };

    /** Identifies the router object behind an expression, across files. */
    const routerKey = (node: ts.Expression): { key: string; init: string } => {
      const decl = declarationOf(ts.isPropertyAccessExpression(node) ? node.name : node);
      if (!decl) return { key: `${fileId}:${node.getText(source)}`, init: '' };
      const file = toFileId(decl.getSourceFile().fileName) ?? '';
      // `export default function users(fastify)`: its first parameter is the router it is mounted on.
      if (ts.isParameter(decl) && decl.parent.parameters[0] === decl) {
        return { key: functionKey(file, decl.parent), init: '' };
      }
      if (ts.isBinaryExpression(decl) && ts.isIdentifier(decl.right)) {
        const local = declarationOf(decl.right); // module.exports = router
        if (local) return { key: declKey(file, local), init: '' };
      }
      // `export default router` declares the export, not the router.
      if (ts.isExportAssignment(decl) && ts.isIdentifier(decl.expression)) {
        const local = declarationOf(decl.expression);
        if (local) return { key: declKey(file, local), init: '' };
      }
      const init =
        (ts.isVariableDeclaration(decl) || ts.isPropertyDeclaration(decl)) && decl.initializer
          ? decl.initializer.getText()
          : '';
      return { key: declKey(file, decl), init };
    };

    /** The router in one argument of `app.use(...)`. Null for middleware options and the like. */
    const mountedRouter = (node: ts.Expression): string | null => {
      if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) return routerKey(node).key;
      if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return functionKey(fileId, node);
      // app.use('/posts', require('./posts'))
      const [specifier] = ts.isCallExpression(node) ? node.arguments : [];
      if (!specifier || (node as ts.CallExpression).expression.getText(source) !== 'require') return null;
      const target = ts.isStringLiteralLike(specifier) ? resolveModule(specifier.text, source) : null;
      const module = target && getSource(target);
      const exported = module && module.statements.map(commonJsExport).find((e) => e?.name === '');
      if (!exported) return null;
      const local = ts.isIdentifier(exported.value) ? declarationOf(exported.value) : undefined;
      return declKey(target, local ?? exported.assignment);
    };

    const addIpc = (
      role: 'handler' | 'caller',
      direction: 'toMain' | 'toRenderer' | 'bridge',
      channel: string | null,
      node: ts.Node
    ) => {
      if (!channel || channel.includes(URL_HOLE)) return;
      const site = siteOf(node);
      const around = symbolAround(fileId, node);
      const id =
        role === 'handler'
          ? analysis.addSymbol(fileId, channel, 'ipc', { ...site, exported: true })
          : around;
      analysis.endpoints.push({ protocol: 'ipc', role, direction, channel, fileId, symbolId: id, ...site });
    };

    const addHttpCall = (method: string, urlNode: ts.Expression | undefined, node: ts.Node): boolean => {
      const url = urlNode && textOf(urlNode, checker);
      const segments = url ? clientUrlSegments(url) : null;
      if (!segments) return false;
      analysis.endpoints.push({
        protocol: 'http',
        role: 'caller',
        method: method.toUpperCase(),
        segments,
        fileId,
        symbolId: symbolAround(fileId, node),
        ...siteOf(node),
      });
      return true;
    };
    const methodIn = (options: ts.Expression | undefined, fallback: string): string => {
      const value = propertyOf(options, 'method');
      return value ? (textOf(value, checker) ?? 'ANY') : fallback;
    };

    const visitMemberCall = (node: ts.CallExpression, callee: ts.PropertyAccessExpression) => {
      const receiver = callee.expression;
      const receiverText = receiver.getText(source);
      const method = callee.name.text;
      const [first, second] = node.arguments;

      if (/(^|\.)ipcMain$/.test(receiverText) && /^(handle|on|once|handleOnce)$/.test(method) && first) {
        return addIpc('handler', 'toMain', textOf(first, checker), node);
      }
      if (/(^|\.)ipcRenderer$/.test(receiverText) && first) {
        if (/^(invoke|send|sendSync)$/.test(method)) {
          return addIpc('caller', 'toMain', textOf(first, checker), node);
        }
        if (/^(on|once)$/.test(method)) {
          return addIpc('handler', 'toRenderer', textOf(first, checker), node);
        }
      }
      if (/^(window|globalThis|self)$/.test(receiverText) && method === 'fetch') {
        addHttpCall(methodIn(second, 'GET'), first, node);
        return;
      }
      const isReply = method === 'reply' && /^_?(e|evt|event)$/.test(receiverText);
      if (first && (isReply || (/(webContents|sender)$/.test(receiverText) && method === 'send'))) {
        return addIpc('caller', 'toRenderer', textOf(first, checker), node);
      }
      if (method === 'exposeInMainWorld' && first) {
        return addIpc('handler', 'bridge', textOf(first, checker), node);
      }

      if (method === 'use' || method === 'register' || method === 'route') {
        // app.use('/api', usersRouter), fastify.register(users, { prefix: '/api' }), hono.route('/api', users)
        const prefixNode = method === 'register' ? propertyOf(second, 'prefix') : first;
        const prefix = prefixNode ? textOf(prefixNode, checker) : null;
        const hasPrefix = Boolean(prefix?.startsWith('/'));
        // Middleware between the prefix and the router serves no routes, so mounting it does no harm.
        const routers = method === 'register' ? [first] : node.arguments.slice(hasPrefix ? 1 : 0);
        const children = routers.flatMap((a) => (a ? [mountedRouter(a)] : [])).filter((key) => key !== null);
        if (children.length > 0 && (hasPrefix || method !== 'route')) {
          const parent = routerKey(receiver).key;
          for (const child of children) mounts.push({ parent, child, prefix: hasPrefix ? prefix! : '' });
          return;
        }
      }
      if (method === 'route' && first && ts.isObjectLiteralExpression(first)) {
        const url = propertyOf(first, 'url');
        const route = url && textOf(url, checker);
        if (route) {
          const { line, column } = siteOf(node);
          const router = routerKey(receiver).key;
          routes.push({ fileId, router, method: methodIn(first, 'ANY').toUpperCase(), route, line, column });
        }
        return;
      }
      if (!HTTP_METHODS.has(method)) return;

      // router.route('/users').get(list).post(create)
      let chain: ts.Expression = receiver;
      while (
        ts.isCallExpression(chain) &&
        ts.isPropertyAccessExpression(chain.expression) &&
        chain.expression.name.text !== 'route'
      ) {
        chain = chain.expression.expression;
      }
      const isChain =
        ts.isCallExpression(chain) &&
        ts.isPropertyAccessExpression(chain.expression) &&
        chain.arguments.length === 1;
      const routeNode = isChain ? (chain as ts.CallExpression).arguments[0] : first;
      const routerNode = isChain
        ? ((chain as ts.CallExpression).expression as ts.PropertyAccessExpression).expression
        : receiver;
      const route = routeNode ? textOf(routeNode, checker) : null;
      const last = node.arguments[node.arguments.length - 1];
      if (route?.startsWith('/') && last) {
        const { key, init } = routerKey(routerNode);
        const hasHandler = isChain || node.arguments.length > 1;
        const isServer =
          hasHandler &&
          (SERVER_FACTORY.test(init) ||
            SERVER_NAME.test(routerNode.getText(source)) ||
            (isFunctionLike(last) &&
              (takesRequest(last) || !ONLY_CLIENT_NAME.test(routerNode.getText(source)))));
        if (isServer) {
          const { line, column } = siteOf(callee.name);
          const name = method === 'all' ? 'ANY' : method.toUpperCase();
          routes.push({ fileId, router: key, method: name, route, line, column });
          return;
        }
      }
      if (CLIENT_NAME.test(receiverText)) addHttpCall(method, first, node);
    };

    /** Types run nothing, but `import('./types').Options` still refers to a file. */
    let decoratedClasses = 0;
    const visitType = (node: ts.Node): void => {
      // emitDecoratorMetadata keeps the types that decorated code mentions, and so their imports.
      if (decoratedClasses > 0 && ts.isIdentifier(node)) usedAsValue.add(node.text);
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
        addImport(node.argument.literal as ts.Expression, true);
      }
      ts.forEachChild(node, visitType);
    };
    const visit = (node: ts.Node): void => {
      const isDecorated =
        Boolean(options.emitDecoratorMetadata) &&
        ts.isClassLike(node) &&
        [node, ...node.members].some((n) => ts.canHaveDecorators(n) && ts.getDecorators(n)?.length);
      if (isDecorated) decoratedClasses++;
      visitNode(node);
      if (isDecorated) decoratedClasses--;
    };
    const visitNode = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) {
        usedAsValue.add(node.text);
        return;
      }
      if (ts.isImportDeclaration(node)) return; // handled last, when it is known what the file uses
      if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
        addImport(node.moduleSpecifier, isErasedExport(node));
        return;
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
        addImport(node.moduleReference.expression, node.isTypeOnly);
      } else if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const [first, second] = node.arguments;
        if (callee.kind === ts.SyntaxKind.ImportKeyword && first) {
          addImport(first, true);
        } else if (ts.isIdentifier(callee)) {
          if (callee.text === 'require' && first) addImport(first, isInFunction(node));
          else if (callee.text === 'fetch') addHttpCall(methodIn(second, 'GET'), first, node);
          else if (callee.text === 'axios' && first) {
            const isConfig = ts.isObjectLiteralExpression(first);
            addHttpCall(
              methodIn(isConfig ? first : second, 'GET'),
              isConfig ? propertyOf(first, 'url') : first,
              node
            );
          }
          addCall(callee);
        } else if (ts.isPropertyAccessExpression(callee)) {
          visitMemberCall(node, callee);
          addCall(callee);
        }
      } else if (ts.isNewExpression(node)) {
        const [first] = node.arguments ?? [];
        // new Worker(new URL('./worker.ts', import.meta.url))
        if (node.expression.getText(source) === 'URL' && first) addImport(first, false);
        addCall(node.expression);
      } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        if (!/^[a-z]/.test(node.tagName.getText(source)) || ts.isPropertyAccessExpression(node.tagName)) {
          addCall(node.tagName);
        }
      } else if (
        ts.isPropertyAccessExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'window'
      ) {
        addIpc('caller', 'bridge', node.name.text, node);
      }
      if (ts.isExpressionWithTypeArguments(node)) {
        // `extends mix(Base)` runs. `implements Shape` is erased.
        const isErasedClause =
          ts.isHeritageClause(node.parent) && node.parent.token === ts.SyntaxKind.ImplementsKeyword;
        if (!isErasedClause) visit(node.expression);
        node.typeArguments?.forEach(visitType);
      } else if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
        visitType(node);
      } else {
        ts.forEachChild(node, visit);
      }
    };
    visit(source);
    for (const statement of source.statements) {
      if (ts.isImportDeclaration(statement)) addImport(statement.moduleSpecifier, isErased(statement));
    }

    const next = nextRoute(fileId);
    if (next) {
      const handlers = source.statements.flatMap((s): ts.Node[] => {
        if (ts.isFunctionDeclaration(s)) return s.name ? [s.name] : [];
        if (ts.isExportDeclaration(s) && s.exportClause && ts.isNamedExports(s.exportClause)) {
          return s.exportClause.elements.map((e) => e.name);
        }
        if (!ts.isVariableStatement(s)) return [];
        // export const { GET, POST } = handlers
        return s.declarationList.declarations.flatMap((d) =>
          ts.isObjectBindingPattern(d.name) ? d.name.elements.map((e) => e.name) : [d.name]
        );
      });
      const methods =
        next.style === 'pages'
          ? [{ method: 'ANY', node: source.statements[0] as ts.Node | undefined }]
          : handlers
              .filter((h) => NEXT_METHODS.has(h.getText(source)))
              .map((h) => ({ method: h.getText(source), node: h }));
      for (const { method, node } of methods) {
        const { line, column } = node ? siteOf(node) : { line: 1, column: 1 };
        routes.push({ fileId, router: '', method, route: next.route, line, column });
      }
    }
  };

  // The compiler's own declarations, parsed once and shared by every program.
  const libraries = new Map<string, ts.SourceFile | undefined>();
  let done = 0;
  const analyzeGroup = ({ options, files: members }: ProgramGroup) => {
    const host = ts.createCompilerHost(options, true);
    const readSource = host.getSourceFile.bind(host);
    const libraryDir = host.getDefaultLibLocation?.() ?? '';
    host.getSourceFile = (fileName, target, ...rest) => {
      // Another file can import one that is too deep, and would bring it back in.
      const fileId = toFileId(fileName);
      if (fileId && !checkable.has(fileId)) return ts.createSourceFile(fileName, 'export {}', target, true);
      if (!libraryDir || !fileName.startsWith(libraryDir)) return readSource(fileName, target, ...rest);
      const key = `${fileName}|${typeof target === 'object' ? target.languageVersion : target}`;
      if (!libraries.has(key)) libraries.set(key, readSource(fileName, target, ...rest));
      return libraries.get(key);
    };
    onProgress(`Resolving types (${done} of ${files.length} files done)...`);
    const program = ts.createProgram(
      members.map((f) => path.join(rootDir, f)),
      options,
      host
    );
    const checker = program.getTypeChecker();
    const getCanonicalFileName = ts.sys.useCaseSensitiveFileNames
      ? (f: string) => f
      : (f: string) => f.toLowerCase();
    const cache = ts.createModuleResolutionCache(rootDir, getCanonicalFileName, options);
    const resolveModule = (specifier: string, source: ts.SourceFile): string | null => {
      const { resolvedModule } = ts.resolveModuleName(
        specifier,
        source.fileName,
        options,
        host,
        cache,
        undefined,
        source.impliedNodeFormat
      );
      const target = resolvedModule && toFileId(resolvedModule.resolvedFileName);
      return target ? implementationOf(target) : null;
    };
    const getSource = (fileId: string) => program.getSourceFile(path.join(rootDir, fileId));
    for (const fileId of members) {
      const source = getSource(fileId);
      try {
        if (source) analyzeFile(fileId, source, checker, getSource, options, resolveModule);
      } catch {
        // Too deep to follow, or a bug in the compiler. What was found so far stays.
      }
      if (++done % 100 === 0) onProgress(`Tracing calls (${done} of ${files.length} files)...`);
    }
  };
  for (const group of groupByConfig(rootDir, parseable, manifests, scripts)) {
    try {
      analyzeGroup(group);
    } catch {
      // The checker can't load this group. Its files keep their symbols, without connections.
    }
  }

  const mountsOf = new Map<string, Mount[]>();
  for (const m of mounts) mountsOf.set(m.child, [...(mountsOf.get(m.child) ?? []), m]);
  for (const { fileId, router, method, route, line, column } of routes) {
    const prefixes = mountedPrefixes(
      router,
      (key) => mountsOf.get(key) ?? [],
      (_key, mount) => mount?.prefix ?? ''
    );
    for (const prefix of prefixes) {
      addRoute(analysis, fileId, method, routeSegments(`${prefix}/${route}`), { line, column });
    }
  }
}
