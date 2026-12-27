import * as path from 'path';
import ts from 'typescript';
import {
  Analysis,
  URL_HOLE,
  clientUrlSegments,
  routeLabel,
  routeSegments,
  snippetOf,
} from './analysis';
import type { GraphSymbolKind } from './types';

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'all']);
const NEXT_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const SERVER_FACTORY = /\b(express|Router|fastify|Fastify|Hono|KoaRouter|restify|polka)\b[\w.]*\s*\(/;
const SERVER_NAME = /(^|\.)(app|router|server|fastify|routes?)$|(Router|App|Server)$/;
const CLIENT_NAME = /axios|http|client|api|request|fetch|^\$?ky$|^got$|superagent/i;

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
 * Gives every file the options of the tsconfig that includes it, else of the closest one above it
 * (tests often sit outside `include` but use the same path aliases), else defaults.
 */
function groupByConfig(rootDir: string, files: string[], manifests: string[]): ProgramGroup[] {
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
          options: parsed.options,
          includes: new Set(parsed.fileNames.map((f) => toPosix(path.relative(rootDir, f)))),
          files: [] as string[],
        },
      ];
    });
  const rest: ProgramGroup = { options: DEFAULT_OPTIONS, files: [] };
  for (const file of files) {
    const group =
      configs.find((c) => c.includes.has(file)) ??
      configs.find((c) => file.startsWith(c.prefix)) ??
      rest;
    group.files.push(file);
  }
  return [...configs, rest].filter((g) => g.files.length > 0);
}

function isFunctionLike(node: ts.Expression | undefined): boolean {
  if (!node) return false;
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return true;
  // memo(() => ...), forwardRef((props, ref) => ...)
  return ts.isCallExpression(node) && /(^|\.)(memo|forwardRef)$/.test(node.expression.getText())
    ? true
    : false;
}

function functionKind(name: string, fileId: string): GraphSymbolKind {
  if (/^use[A-Z]/.test(name)) return 'hook';
  if (/^[A-Z]/.test(name) && /\.[jt]sx$/.test(fileId)) return 'component';
  return 'function';
}

function signatureOf(node: ts.Node, source: ts.SourceFile): string | undefined {
  let fn: ts.Node | undefined = node;
  if (ts.isVariableDeclaration(node)) fn = node.initializer;
  if (fn && ts.isCallExpression(fn)) fn = fn.arguments[0];
  if (!fn || !ts.isFunctionLike(fn)) return undefined;
  const params = fn.parameters.map((p) => p.name.getText(source).replace(/\s+/g, ' ')).join(', ');
  return `(${params})`;
}

/** Finds declarations by position, so a symbol from one program can be named in another. */
const declKey = (fileId: string, node: ts.Node) => `${fileId}:${node.pos}:${node.kind}`;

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
    }
  }
}

/** Text of a string-valued expression. Unknown parts become URL_HOLE. Null when nothing is known. */
function textOf(node: ts.Expression, checker: ts.TypeChecker): string | null {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return (
      node.head.text +
      node.templateSpans
        .map((span) => (textOf(span.expression, checker) ?? URL_HOLE) + span.literal.text)
        .join('')
    );
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = textOf(node.left, checker);
    const right = textOf(node.right, checker);
    return left === null && right === null ? null : (left ?? URL_HOLE) + (right ?? URL_HOLE);
  }
  if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
    const type = checker.getTypeAtLocation(node);
    if (type.isStringLiteral()) return type.value;
  }
  return null;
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
  manifests: string[],
  analysis: Analysis,
  onProgress: (message: string) => void
): void {
  const known = new Set(files);
  const declared = new Map<string, string>();
  const routes: PendingRoute[] = [];
  const mounts: Mount[] = [];
  const toFileId = (absPath: string): string | null => {
    const rel = toPosix(path.relative(rootDir, absPath));
    return known.has(rel) ? rel : null;
  };

  // Symbols first, for every file, because a call can target a file in another program.
  onProgress(`Reading ${files.length} TypeScript and JavaScript files...`);
  for (const fileId of files) {
    const text = ts.sys.readFile(path.join(rootDir, fileId)) ?? '';
    const source = ts.createSourceFile(fileId, text, ts.ScriptTarget.Latest, true);
    collectSymbols(source, fileId, analysis, declared);
  }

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

    const addImport = (specifier: ts.Expression, typeOnly: boolean) => {
      if (!ts.isStringLiteralLike(specifier)) return;
      const target = resolveModule(specifier.text, source);
      if (!target) return;
      analysis.addReference({
        kind: 'import',
        sourceFileId: fileId,
        targetFileId: target,
        typeOnly,
        ...siteOf(specifier),
      });
    };

    const addCall = (callee: ts.Expression | ts.JsxTagNameExpression) => {
      const nameNode = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
      if (!ts.isIdentifier(nameNode)) return;
      const decl = declarationOf(nameNode);
      // A method of an interface or an inline type is a shape. The code it runs is somewhere else.
      if (!decl || ts.isInterfaceDeclaration(decl.parent) || ts.isTypeLiteralNode(decl.parent)) return;
      const target = toFileId(decl.getSourceFile().fileName);
      if (!target || decl.getSourceFile().isDeclarationFile) return;
      analysis.addReference({
        kind: 'call',
        sourceFileId: fileId,
        targetFileId: target,
        sourceSymbolId: symbolAround(fileId, callee),
        targetSymbolId: symbolAround(target, decl),
        ...siteOf(nameNode),
      });
    };

    /** Identifies the router object behind an expression, across files. */
    const routerKey = (node: ts.Expression): { key: string; init: string } => {
      const decl = declarationOf(ts.isPropertyAccessExpression(node) ? node.name : node);
      if (!decl) return { key: `${fileId}:${node.getText(source)}`, init: '' };
      const file = toFileId(decl.getSourceFile().fileName) ?? '';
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
      if (/(webContents|sender)$/.test(receiverText) && method === 'send' && first) {
        return addIpc('caller', 'toRenderer', textOf(first, checker), node);
      }
      if (method === 'exposeInMainWorld' && first) {
        return addIpc('handler', 'bridge', textOf(first, checker), node);
      }

      if (method === 'use' || method === 'register' || method === 'route') {
        // app.use('/api', usersRouter), fastify.register(users, { prefix: '/api' }), hono.route('/api', users)
        const routed = node.arguments.find(
          (a, i) => (i > 0 || method === 'register') && (ts.isIdentifier(a) || ts.isPropertyAccessExpression(a))
        );
        const prefixNode = method === 'register' ? propertyOf(second, 'prefix') : first;
        const prefix = prefixNode ? textOf(prefixNode, checker) : null;
        if (routed && prefix?.startsWith('/')) {
          mounts.push({ parent: routerKey(receiver).key, child: routerKey(routed).key, prefix });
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
          (SERVER_FACTORY.test(init) || SERVER_NAME.test(routerNode.getText(source)) || isFunctionLike(last));
        if (isServer) {
          const { line, column } = siteOf(callee.name);
          const name = method === 'all' ? 'ANY' : method.toUpperCase();
          routes.push({ fileId, router: key, method: name, route, line, column });
          return;
        }
      }
      if (CLIENT_NAME.test(receiverText)) addHttpCall(method, first, node);
    };

    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node)) {
        const clause = node.importClause;
        const named = clause?.namedBindings;
        const typeOnly = Boolean(
          clause &&
            (clause.isTypeOnly ||
              (!clause.name &&
                named &&
                ts.isNamedImports(named) &&
                named.elements.length > 0 &&
                named.elements.every((e) => e.isTypeOnly)))
        );
        addImport(node.moduleSpecifier, typeOnly);
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
        addImport(node.moduleSpecifier, node.isTypeOnly);
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
        addImport(node.moduleReference.expression, node.isTypeOnly);
      } else if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const [first, second] = node.arguments;
        if (callee.kind === ts.SyntaxKind.ImportKeyword && first) {
          addImport(first, false);
        } else if (ts.isIdentifier(callee)) {
          if (callee.text === 'require' && first) addImport(first, false);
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
      if (!ts.isTypeNode(node)) ts.forEachChild(node, visit);
    };
    visit(source);

    const next = nextRoute(fileId);
    if (next) {
      const handlers = source.statements.flatMap((s) =>
        ts.isFunctionDeclaration(s) && s.name
          ? [s.name]
          : ts.isVariableStatement(s)
            ? s.declarationList.declarations.map((d) => d.name)
            : []
      );
      const methods =
        next.style === 'pages'
          ? [{ method: 'ANY', node: source.statements[0] as ts.Node | undefined }]
          : handlers
              .filter((h) => NEXT_METHODS.has(h.getText(source)))
              .map((h) => ({ method: h.getText(source), node: h as ts.Node }));
      for (const { method, node } of methods) {
        const { line, column } = node ? siteOf(node) : { line: 1, column: 1 };
        routes.push({ fileId, router: '', method, route: next.route, line, column });
      }
    }
  };

  let done = 0;
  for (const group of groupByConfig(rootDir, files, manifests)) {
    const options: ts.CompilerOptions = {
      ...group.options,
      allowJs: true,
      checkJs: false,
      noEmit: true,
      composite: false,
      incremental: false,
      skipLibCheck: true,
      types: [],
    };
    const host = ts.createCompilerHost(options, true);
    onProgress(`Resolving types (${done} of ${files.length} files done)...`);
    const program = ts.createProgram(
      group.files.map((f) => path.join(rootDir, f)),
      options,
      host
    );
    const checker = program.getTypeChecker();
    const cache = ts.createModuleResolutionCache(rootDir, (f) => f, options);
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
      return resolvedModule ? toFileId(resolvedModule.resolvedFileName) : null;
    };
    for (const fileId of group.files) {
      const source = program.getSourceFile(path.join(rootDir, fileId));
      if (source) analyzeFile(fileId, source, checker, resolveModule);
      if (++done % 100 === 0) onProgress(`Tracing calls (${done} of ${files.length} files)...`);
    }
  }

  const mountOf = new Map(mounts.map((m) => [m.child, m]));
  for (const { fileId, router, method, route, line, column } of routes) {
    let full = route;
    const seen = new Set<string>();
    for (let m = mountOf.get(router); m && !seen.has(m.child); m = mountOf.get(m.parent)) {
      seen.add(m.child);
      full = `${m.prefix}/${full}`;
    }
    const segments = routeSegments(full);
    const id = analysis.addSymbol(fileId, routeLabel(method, segments), 'route', { line, column, exported: true });
    analysis.endpoints.push({ protocol: 'http', role: 'handler', method, segments, fileId, symbolId: id, line, column });
  }
}
