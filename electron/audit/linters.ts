import * as fs from 'fs/promises';
import * as path from 'path';
import {
  describeFailure,
  findOnPath,
  runCommand,
  type ChangedLines,
  type PathMapper,
} from './gitDiffLines';
import type { AuditDiagnostic, AuditLinterTool } from './types';

export interface AuditContext {
  repoRoot: string;
  /** Removed when the audit ends. Tools write here so the repo stays clean. */
  tempDir: string;
  signal: AbortSignal;
}

export interface Command {
  file: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
}

export interface RawDiagnostic {
  /** As the tool printed it. Without a file, the message is about the tool run itself. */
  file?: string;
  line: number;
  column: number;
  severity: 'error' | 'warning';
  rule?: string;
  message: string;
}

interface Linter {
  detect: (repoRoot: string, rootFiles: string[]) => boolean | Promise<boolean>;
  /** Empty when the tool is not installed. */
  commands: (ctx: AuditContext) => Promise<Command[]>;
  parse: (stdout: string) => RawDiagnostic[] | null;
}

/** Reads a tool's JSON. Returns null when it is malformed or not shaped as expected. */
export function fromJson<T>(text: string, read: (json: any) => T): T | null {
  // Plugins may print to stdout before the report, even lines that start like JSON.
  for (const start of [0, ...[...text.matchAll(/^[[{]/gm)].map((match) => match.index)]) {
    try {
      return read(JSON.parse(text.slice(start)));
    } catch {
      // Not the report: try the next line that could start it.
    }
  }
  return null;
}

export async function listRootFiles(repoRoot: string): Promise<string[]> {
  return fs.readdir(repoRoot).catch(() => []);
}

export async function anyFileMentions(repoRoot: string, files: string[], pattern: RegExp): Promise<boolean> {
  const texts = await Promise.all(
    files.map((file) => fs.readFile(path.join(repoRoot, file), 'utf8').catch(() => ''))
  );
  return texts.some((text) => pattern.test(text));
}

/** Runs the package's own script with node, so no .cmd shim or shell is involved. */
export async function nodeCommand(
  repoRoot: string,
  pkg: string,
  bin: string,
  args: string[]
): Promise<Command | null> {
  const pkgDir = path.join(repoRoot, 'node_modules', pkg);
  const manifest = await fs.readFile(path.join(pkgDir, 'package.json'), 'utf8').catch(() => '');
  const script = fromJson(manifest, (json) => (typeof json.bin === 'string' ? json.bin : json.bin[bin]));
  if (typeof script !== 'string') return null;
  const node = await findOnPath('node');
  return {
    file: node ?? process.execPath,
    args: [path.join(pkgDir, script), ...args],
    env: node ? {} : { ELECTRON_RUN_AS_NODE: '1' },
  };
}

/** The repo's own virtualenv first, then PATH. */
export async function findPythonTool(repoRoot: string, names: string[]): Promise<string | null> {
  const [binDir, ext] = process.platform === 'win32' ? ['Scripts', '.exe'] : ['bin', ''];
  for (const venv of ['.venv', 'venv']) {
    for (const name of names) {
      const file = path.join(repoRoot, venv, binDir, name + ext);
      if (await fs.stat(file).catch(() => null)) return file;
    }
  }
  for (const name of names) {
    const file = await findOnPath(name);
    if (file) return file;
  }
  return null;
}

async function single(command: Promise<Command | null>): Promise<Command[]> {
  const found = await command;
  return found ? [found] : [];
}

/** Plain `tsc` checks nothing in a config that only lists references, so check those projects instead. */
async function tscCommands({ repoRoot, tempDir, signal }: AuditContext): Promise<Command[]> {
  const tsc = await nodeCommand(repoRoot, 'typescript', 'tsc', []);
  if (!tsc) return [];
  const projects: string[] = [];
  const configs = [path.join(repoRoot, 'tsconfig.json')];
  // configs grows while it is walked.
  for (const config of configs) {
    const shown = await runCommand(tsc.file, [...tsc.args, '--showConfig', '-p', config], {
      cwd: repoRoot,
      signal,
      env: tsc.env,
    });
    const references = fromJson(shown.stdout, (json): string[] =>
      json.files || json.include ? [] : json.references.map((ref: { path: string }) => ref.path)
    );
    if (!references?.length) projects.push(config);
    for (const reference of references ?? []) {
      const target = path.resolve(path.dirname(config), reference);
      const file = target.endsWith('.json') ? target : path.join(target, 'tsconfig.json');
      if (!configs.includes(file)) configs.push(file);
    }
  }
  return projects.map((project, i) => ({
    ...tsc,
    args: [
      ...tsc.args,
      '-p',
      project,
      '--noEmit',
      '--pretty',
      'false',
      // Composite projects write build info even with --noEmit.
      '--incremental',
      '--tsBuildInfoFile',
      path.join(tempDir, `tsc-${i}.tsbuildinfo`),
    ],
  }));
}

export function parseEslint(stdout: string): RawDiagnostic[] | null {
  return fromJson(stdout, (files): RawDiagnostic[] =>
    files.flatMap((file: any) =>
      file.messages.map((m: any) => ({
        file: file.filePath,
        line: m.line ?? 1,
        column: m.column ?? 1,
        severity: m.severity === 2 ? 'error' : 'warning',
        rule: m.ruleId ?? undefined,
        message: m.message,
      }))
    )
  );
}

/** Biome 1.x gives a UTF-8 byte offset where 2.x gives a line and column. */
function byteOffsetPosition(source: string, offset: number): { line: number; column: number } {
  const before = Buffer.from(source, 'utf8').subarray(0, offset).toString('utf8').split('\n');
  return { line: before.length, column: before[before.length - 1].length + 1 };
}

export function parseBiome(stdout: string): RawDiagnostic[] | null {
  return fromJson(stdout, ({ diagnostics }): RawDiagnostic[] =>
    diagnostics.map((d: any) => {
      const { path: file, start, span, sourceCode } = d.location ?? {};
      return {
        file: (typeof file === 'string' ? file : file?.file) || undefined,
        ...(start
          ? { line: start.line, column: start.column }
          : byteOffsetPosition(sourceCode ?? '', span?.[0] ?? 0)),
        severity: d.severity === 'error' || d.severity === 'fatal' ? 'error' : 'warning',
        rule: d.category?.replace(/^lint\//, ''),
        message: d.description ?? d.message,
      };
    })
  );
}

const UNBUILT_REFERENCE = 'TS6305';

export function parseTsc(stdout: string): RawDiagnostic[] {
  const found: RawDiagnostic[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^(?:(.+?)\((\d+),(\d+)\): )?(error|warning) (TS\d+): (.*)$/.exec(line);
    if (match) {
      const [, file, row, column, severity, rule, message] = match;
      found.push({
        file,
        line: Number(row ?? 1),
        column: Number(column ?? 1),
        severity: severity === 'error' ? 'error' : 'warning',
        rule,
        message,
      });
    } else if (/^\s+\S/.test(line) && found.length) {
      found[found.length - 1].message += `\n${line}`;
    }
  }
  // Not a mistake in the code: the project was never built, so its imports have no types to check.
  return found.map((d) =>
    d.rule === UNBUILT_REFERENCE
      ? {
          ...d,
          file: undefined,
          message: 'some referenced projects are not built, so imports from them were not checked. Run tsc -b first.',
        }
      : d
  );
}

export function parseRuff(stdout: string): RawDiagnostic[] | null {
  return fromJson(stdout, (violations): RawDiagnostic[] =>
    violations.map((v: any) => ({
      file: v.filename,
      line: v.location?.row ?? 1,
      column: v.location?.column ?? 1,
      severity: 'error',
      rule: v.code ?? undefined,
      message: v.message,
    }))
  );
}

const LINTERS: Record<AuditLinterTool, Linter> = {
  eslint: {
    detect: (_root, files) => files.some((f) => /^(eslint\.config\.|\.eslintrc)/.test(f)),
    commands: ({ repoRoot }) => single(nodeCommand(repoRoot, 'eslint', 'eslint', ['--format', 'json', '.'])),
    parse: parseEslint,
  },
  biome: {
    detect: (_root, files) => files.some((f) => /^biome\.jsonc?$/.test(f)),
    commands: ({ repoRoot }) =>
      single(
        nodeCommand(repoRoot, '@biomejs/biome', 'biome', ['lint', '--reporter=json', '--max-diagnostics=none'])
      ),
    parse: parseBiome,
  },
  tsc: {
    detect: (_root, files) => files.includes('tsconfig.json'),
    commands: tscCommands,
    parse: parseTsc,
  },
  ruff: {
    detect: (root, files) =>
      files.some((f) => /^\.?ruff\.toml$/.test(f)) || anyFileMentions(root, ['pyproject.toml'], /\bruff\b/),
    commands: async ({ repoRoot }) => {
      const file = await findPythonTool(repoRoot, ['ruff']);
      // --no-fix, because a repo's config can turn fixing on.
      const args = ['check', '--no-fix', '--no-cache', '--output-format', 'json', '.'];
      return file ? [{ file, args }] : [];
    },
    parse: parseRuff,
  },
};

export async function detectLinters(repoRoot: string): Promise<AuditLinterTool[]> {
  const files = await listRootFiles(repoRoot);
  const tools = Object.keys(LINTERS) as AuditLinterTool[];
  const found = await Promise.all(tools.map((tool) => LINTERS[tool].detect(repoRoot, files)));
  return tools.filter((_tool, i) => found[i]);
}

async function runLinter(
  tool: AuditLinterTool,
  ctx: AuditContext
): Promise<{ found: RawDiagnostic[]; notes: string[] }> {
  const { commands, parse } = LINTERS[tool];
  const planned = await commands(ctx);
  if (!planned.length) return { found: [], notes: [`${tool} is configured but not installed.`] };

  let found: RawDiagnostic[] = [];
  const notes: string[] = [];
  for (const { file, args, env } of planned) {
    const result = await runCommand(file, args, { cwd: ctx.repoRoot, signal: ctx.signal, env });
    const parsed = parse(result.stdout);
    found = found.concat(parsed ?? []);
    if (result.error || !parsed || (result.code !== 0 && !parsed.length)) {
      notes.push(`${tool} failed: ${describeFailure(result)}`);
    }
  }
  return {
    found: found.filter((d) => d.file),
    notes: notes.concat(found.filter((d) => !d.file).map((d) => `${tool}: ${d.message}`)),
  };
}

export async function runLinters(
  ctx: AuditContext,
  changed: ChangedLines,
  toRelPath: PathMapper
): Promise<{ diagnostics: AuditDiagnostic[]; notes: string[] }> {
  const tools = await detectLinters(ctx.repoRoot);
  const results = await Promise.all(tools.map((tool) => runLinter(tool, ctx)));

  // Biome repeats parse errors, and tsc projects can share files.
  const unique = new Map<string, AuditDiagnostic>();
  for (const [i, { found }] of results.entries()) {
    for (const { file, ...rest } of found) {
      const relPath = await toRelPath(file!);
      if (!relPath) continue;
      const tool = tools[i];
      unique.set(JSON.stringify([tool, relPath, rest.line, rest.column, rest.rule, rest.message]), {
        tool,
        filePath: path.join(ctx.repoRoot, relPath),
        relPath,
        ...rest,
        inDiff: changed.get(relPath)?.has(rest.line) ?? false,
      });
    }
  }
  return { diagnostics: [...unique.values()], notes: [...new Set(results.flatMap((r) => r.notes))] };
}
