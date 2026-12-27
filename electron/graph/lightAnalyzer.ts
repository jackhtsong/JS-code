import * as path from 'path';
import { Analysis, dropLongLines, snippetOf } from './analysis';
import type { SourceFile } from './discover';
import type { GraphLanguage, GraphSymbolKind } from './types';

interface LanguageRules {
  /** Each pattern's first group is the defined name. Matched per line. */
  definitions: Array<[RegExp, GraphSymbolKind]>;
  /** First group is what is imported, in the language's own notation. */
  imports: RegExp[];
  isExported: (line: string, name: string) => boolean;
  lineComment: RegExp;
}

const SLASHES = /\/\/.*$/;
const TYPE_WORDS = '(?:class|interface|enum|struct|record|object|trait|protocol)';
const JVM_IMPORT = /^\s*import\s+(?:static\s+)?([\w.]+)/;
const C_LIKE_METHOD =
  /^\s+(?:(?:public|private|protected|internal|static|final|abstract|override|async|virtual|synchronized)\s+)+[\w<>[\],.? ]+\s+(\w+)\s*\(/;

const jvm: LanguageRules = {
  definitions: [
    [new RegExp(`^\\s*(?:[\\w@]+\\s+)*${TYPE_WORDS}\\s+(\\w+)`), 'class'],
    [C_LIKE_METHOD, 'method'],
    [/^\s*(?:\w+\s+)*fun\s+(?:<[^>]*>\s*)?(?:\w+\.)?(\w+)\s*\(/, 'function'],
  ],
  imports: [JVM_IMPORT],
  isExported: (line) => !/\b(private|protected)\b/.test(line),
  lineComment: SLASHES,
};

const RULES: Partial<Record<GraphLanguage, LanguageRules>> = {
  go: {
    definitions: [
      [/^func\s+(\w+)\s*[([]/, 'function'],
      [/^func\s+\([^)]*\)\s*(\w+)\s*\(/, 'method'],
      [/^type\s+(\w+)\s+(?:struct|interface)\b/, 'class'],
    ],
    imports: [/^\s*(?:import\s+)?(?:[\w.]+\s+)?"([\w./-]+)"\s*$/],
    isExported: (_line, name) => /^[A-Z]/.test(name),
    lineComment: SLASHES,
  },
  rust: {
    definitions: [
      [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+|async\s+|unsafe\s+)*fn\s+(\w+)/, 'function'],
      [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait)\s+(\w+)/, 'class'],
    ],
    imports: [/^\s*(?:pub\s+)?use\s+([\w:]+)/, /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/],
    isExported: (line) => /^\s*pub\b/.test(line),
    lineComment: SLASHES,
  },
  java: jvm,
  kotlin: jvm,
  csharp: { ...jvm, imports: [] },
  swift: {
    definitions: [
      [new RegExp(`^\\s*(?:\\w+\\s+)*${TYPE_WORDS}\\s+(\\w+)`), 'class'],
      [/^\s*(?:\w+\s+)*func\s+(\w+)/, 'function'],
    ],
    imports: [],
    isExported: (line) => !/\bprivate\b/.test(line),
    lineComment: SLASHES,
  },
  php: {
    definitions: [
      [/^\s*(?:\w+\s+)*(?:class|interface|trait)\s+(\w+)/, 'class'],
      [/^\s*(?:\w+\s+)*function\s+(\w+)/, 'function'],
    ],
    imports: [/^\s*use\s+([\w\\]+)/, /\b(?:require|include)(?:_once)?\b[^'"]*['"]([^'"]+)/],
    isExported: (line) => !/\bprivate\b/.test(line),
    lineComment: /(\/\/|#).*$/,
  },
  ruby: {
    definitions: [
      [/^\s*(?:class|module)\s+(?:\w+::)*(\w+)/, 'class'],
      [/^\s*def\s+(?:self\.)?(\w+[?!]?)/, 'method'],
    ],
    imports: [/^\s*require(?:_relative)?\s*\(?\s*['"]([^'"]+)/],
    isExported: () => true,
    lineComment: /#.*$/,
  },
  c: {
    definitions: [
      [/^(?:[A-Za-z_][\w:<>,*&]*\s+)+[*&]*(?:\w+::)?(\w+)\s*\([^;]*$/, 'function'],
      [/^\s*(?:typedef\s+)?(?:class|struct|enum)\s+(\w+)[^;]*$/, 'class'],
    ],
    imports: [/^\s*#\s*include\s+"([^"]+)"/],
    isExported: (line) => !/^static\b/.test(line),
    lineComment: SLASHES,
  },
};

const KEYWORDS = new Set(
  'if for while switch return catch sizeof match fn func function def new throw else elif when super this assert defer go select unless until foreach using lock typeof print println printf'.split(' ')
);

/** Strings and line comments are matched too, so a `/*` inside one starts nothing. */
const STRING_OR_COMMENT =
  /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`[^`]*`|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;

interface Definition {
  fileId: string;
  id: string;
  /** The type a method belongs to. */
  owner?: string;
}

interface Parsed {
  fileId: string;
  language: GraphLanguage;
  lines: string[];
  code: string[];
  /** Definitions in line order; the latest one above a line is the scope of that line. */
  definitions: Array<{ line: number; name: string; id: string }>;
}

const stemPath = (file: string) => file.replace(/\/mod\.rs$/, '').replace(/\.[^./]+$/, '');

/** One language's files, and the same files by the last part of their path without its extension. */
interface FileIndex {
  all: string[];
  byStem: Map<string, string[]>;
}

/** Files an import could mean: those whose path ends with the imported path. */
function resolveImport(spec: string, from: Parsed, index: FileIndex): string[] {
  const files = index.all;
  const dir = path.posix.dirname(from.fileId);
  if (from.language === 'go') {
    // An import names a folder: "example.com/app/internal/store". Its first folders are the module name.
    const segments = spec.split('/');
    for (let i = 0; i < segments.length; i++) {
      const folder = segments.slice(i).join('/');
      const found = files.filter((f) => path.posix.dirname(f) === folder && !f.endsWith('_test.go') && f !== from.fileId);
      if (found.length > 0) return found;
    }
    return [];
  }
  if (/[/.]/.test(spec) && (from.language === 'c' || from.language === 'ruby' || from.language === 'php')) {
    const relative = path.posix.join(dir, spec);
    const direct = files.filter((f) => f !== from.fileId && (f === relative || f === `${relative}.rb`));
    if (direct.length > 0) return direct;
    // #include "util.h", found through an include path
    const named = files.filter((f) => f !== from.fileId && f.endsWith(`/${spec}`));
    if (named.length === 1) return named;
  }
  const parts = spec
    .replace(/\.(h|hpp|php|rb)$/, '')
    .split(/::|\\|\/|(?<=\w)\.(?=\w)/)
    .filter((p) => p && !/^(crate|self|super|\.+)$/.test(p));
  // The last parts can be an item inside the file (`use crate::store::Store`).
  for (let length = parts.length; length > 0; length--) {
    const suffix = parts.slice(0, length).join('/');
    const found = (index.byStem.get(parts[length - 1]) ?? []).filter((f) => {
      const stem = stemPath(f);
      return f !== from.fileId && (stem === suffix || stem.endsWith(`/${suffix}`));
    });
    if (found.length === 1) return found;
    const near = found.filter((f) => path.posix.dirname(f).startsWith(dir === '.' ? '' : dir));
    if (near.length === 1) return near;
    if (from.language !== 'rust') break;
  }
  return [];
}

/** Regex scan for languages without a real parser here. It prefers a missing edge to a wrong one. */
export function analyzeLightly(
  files: SourceFile[],
  texts: Map<string, string>,
  analysis: Analysis
): void {
  const parsed: Parsed[] = [];
  const indexes = new Map<GraphLanguage, FileIndex>();
  const definers = new Map<string, Definition[]>();

  for (const { relPath: fileId, language } of files) {
    const rules = RULES[language];
    if (!rules) continue;
    const index = indexes.get(language) ?? { all: [], byStem: new Map<string, string[]>() };
    indexes.set(language, index);
    index.all.push(fileId);
    const stem = path.posix.basename(stemPath(fileId));
    index.byStem.set(stem, [...(index.byStem.get(stem) ?? []), fileId]);
    const text = texts.get(fileId)!;
    const lines = text.split(/\r?\n/);
    const code = dropLongLines(text)
      .replace(STRING_OR_COMMENT, (s) => (s.startsWith('/*') ? s.replace(/[^\n]/g, ' ') : s))
      .split(/\r?\n/)
      .map((l) => (/["'][^"']*(\/\/|#)/.test(l) ? l : l.replace(rules.lineComment, '')));
    const file: Parsed = { fileId, language, lines, code, definitions: [] };
    let lastType: string | undefined;
    code.forEach((line, i) => {
      const implemented = language === 'rust' && /^\s*(?:unsafe\s+)?impl\b(?:<.*?>)?\s+(?:.*\sfor\s+)?(?:\w+::)*(\w+)/.exec(line);
      if (implemented) lastType = implemented[1];
      for (const [pattern, kind] of rules.definitions) {
        const name = pattern.exec(line)?.[1];
        if (!name || KEYWORDS.has(name)) continue;
        const column = line.indexOf(name) + 1;
        const id = analysis.addSymbol(fileId, name, kind, {
          line: i + 1,
          column,
          exported: rules.isExported(line, name),
        });
        file.definitions.push({ line: i + 1, name, id });
        const key = `${language}:${name}`;
        const goReceiver = /^func\s+\([^)]*?(\w+)(?:\[[^\]]*\])?\)/.exec(line)?.[1];
        // A Kotlin extension or a top-level function belongs to no type, wherever it is written.
        const isFree = !/^\s/.test(line) || /\bfun\s+(?:<[^>]*>\s*)?\w+\./.test(line);
        const owner =
          kind === 'class' ? undefined : language === 'go' ? goReceiver : isFree ? undefined : lastType;
        if (kind === 'class') lastType = name;
        definers.set(key, [...(definers.get(key) ?? []), { fileId, id, owner }]);
        break;
      }
    });
    if (/^(fn|func)\s+main\s*\(/m.test(text) || /\bstatic\s+(async\s+)?(void|int|Task)\s+[Mm]ain\s*\(/.test(text)) {
      analysis.entryFiles.add(fileId);
    }
    parsed.push(file);
  }

  for (const file of parsed) {
    const { fileId, language, lines, code, definitions } = file;
    const dir = path.posix.dirname(fileId);
    const rules = RULES[language]!;
    const text = code.join('\n');
    const imported = new Set<string>();
    const pending: Array<{ targets: string[]; line: number }> = [];
    code.forEach((line, i) => {
      for (const pattern of rules.imports) {
        const spec = pattern.exec(line)?.[1];
        if (!spec) continue;
        const targets = resolveImport(spec, file, indexes.get(language)!);
        targets.forEach((t) => imported.add(t));
        if (targets.length > 0) pending.push({ targets, line: i + 1 });
        break;
      }
    });

    /** Whether the code says anything about the type a method belongs to. */
    const mentions = new Map<string, boolean>();
    const mentionsOwner = ({ owner, fileId: target }: Definition): boolean => {
      if (!owner) return true;
      const key = `${owner}|${target}`;
      let known = mentions.get(key);
      if (known === undefined) {
        const stem = path.posix.basename(stemPath(target)).replace(/\W/g, '.');
        const named = new RegExp(`\\b((?:new)?${owner}|${stem})\\b`, 'i');
        // A Go field's type is often declared in another file of the same package.
        const samePackage =
          language === 'go'
            ? parsed.filter((p) => p.fileId !== target && path.posix.dirname(p.fileId) === dir)
            : [];
        known = named.test(text) || samePackage.some((p) => named.test(p.code.join('\n')));
        mentions.set(key, known);
      }
      return known;
    };
    // The body of what a C header declares is in the source file of the same name.
    const headers = new Set(
      language === 'c' ? [...imported].map((f) => path.posix.basename(stemPath(f))) : []
    );
    const isReachable = (c: Definition) =>
      imported.has(c.fileId) ||
      path.posix.dirname(c.fileId) === dir ||
      headers.has(path.posix.basename(stemPath(c.fileId)));

    const called = new Set<string>();
    let scope = 0;
    code.forEach((line, i) => {
      while (scope < definitions.length && definitions[scope].line <= i + 1) scope++;
      const current = definitions[scope - 1];
      const withoutStrings = line.replace(/"(?:[^"\\]|\\.)*"/g, (s) => '"'.padEnd(s.length, ' '));
      const pattern = /(?<!\w)(?:(\w+)(\.|::|->))?(?<!\w)(\w+)\s*(?:::<[^>]*>)?[({]/g;
      for (let m = pattern.exec(withoutStrings); m; m = pattern.exec(withoutStrings)) {
        const name = m[3];
        const isCall = withoutStrings[m.index + m[0].length - 1] === '(';
        if (KEYWORDS.has(name) || !isCall || (current?.line === i + 1 && current.name === name)) continue;
        const candidates = definers.get(`${language}:${name}`) ?? [];
        if (candidates.some((c) => c.fileId === fileId)) continue;
        const reachable = candidates.filter((c) => isReachable(c) && (!m[1] || mentionsOwner(c)));
        const targets = new Set(reachable.map((c) => c.fileId));
        if (targets.size !== 1) continue;
        const [target] = reachable;
        called.add(target.fileId);
        const at = m.index + m[0].indexOf(name, m[1] ? m[1].length : 0) + 1;
        analysis.addReference({
          kind: 'call',
          sourceFileId: fileId,
          targetFileId: target.fileId,
          sourceSymbolId: current?.id,
          targetSymbolId: target.id,
          line: i + 1,
          column: at,
          snippet: snippetOf(lines, i + 1),
        });
      }
    });

    for (const { targets, line } of pending) {
      // A Go import covers a whole folder. Point at the files it is used for, or at one if unclear.
      const used = targets.filter((t) => called.has(t));
      for (const target of used.length > 0 ? used : targets.slice(0, 1)) {
        analysis.addReference({
          kind: 'import',
          sourceFileId: fileId,
          targetFileId: target,
          line,
          column: 1,
          snippet: snippetOf(lines, line),
        });
      }
    }
  }
}
