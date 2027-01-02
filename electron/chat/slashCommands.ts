import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import type { ChatCliKind, SlashCommand } from './types';

/** Work in chat mode, where each message is its own `-p` run. Claude's own list replaces these. */
const CLAUDE_BUILT_INS: Record<string, string> = {
  compact: 'Summarize the conversation to free up context',
  context: 'Show what fills the context window',
  init: 'Write a CLAUDE.md for this project',
  review: 'Review the changes or a pull request',
  'security-review': 'Look for security problems in the changes',
  usage: 'Show plan usage',
};

/** Only make sense in a terminal: chat mode has its own buttons and menus for them. */
const CLAUDE_HIDDEN = new Set(['clear', 'model', 'doctor', 'color', 'focus', 'reload-plugins']);

/** What claude reported in its last run in a folder, which includes plugins and built-ins. */
const claudeReported = new Map<string, string[]>();

export function rememberClaudeCommands(cwd: string, names: string[]): void {
  claudeReported.set(cwd, names);
}

function frontmatter(text: string): { name?: string; description?: string } {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  if (!block) return {};
  const field = (key: string) => {
    const match = new RegExp(`^${key}:[ \\t]*(.*)$((?:\\r?\\n[ \\t]+.*)*)`, 'm').exec(block);
    if (!match) return undefined;
    const value = /^[>|][+-]?$/.test(match[1].trim()) ? match[2] : match[1] + match[2];
    return value.replace(/\s+/g, ' ').trim().replace(/^(["'])(.*)\1$/, '$2') || undefined;
  };
  return { name: field('name'), description: field('description') };
}

type Found = Map<string, string>;

/** Folders that each hold a SKILL.md. */
async function readSkills(dir: string, found: Found): Promise<void> {
  const entries = await fs.readdir(dir).catch(() => [] as string[]);
  await Promise.all(
    entries.map(async (entry) => {
      const text = await fs.readFile(path.join(dir, entry, 'SKILL.md'), 'utf8').catch(() => null);
      if (text === null) return;
      const meta = frontmatter(text);
      found.set(meta.name && /^[\w:-]+$/.test(meta.name) ? meta.name : entry, meta.description ?? '');
    })
  );
}

/** Markdown files. One in a subfolder is called `folder:file`. */
async function readCommandFiles(dir: string, found: Found, prefix = ''): Promise<void> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && !prefix) return readCommandFiles(full, found, `${entry.name}:`);
      if (!entry.name.endsWith('.md')) return;
      const text = await fs.readFile(full, 'utf8').catch(() => null);
      if (text === null) return;
      found.set(prefix + entry.name.slice(0, -3), frontmatter(text).description ?? '');
    })
  );
}

/** The folder and its parents up to the repository root. CLIs read project commands from all of them. */
async function projectDirs(cwd: string): Promise<string[]> {
  const dirs: string[] = [];
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    dirs.push(dir);
    const isRepoRoot = await fs.stat(path.join(dir, '.git')).then(() => true, () => false);
    if (isRepoRoot) return dirs;
    // Not in a repository: only the folder itself counts.
    if (path.dirname(dir) === dir) return dirs.slice(0, 1);
  }
}

/** The commands `cli` understands in chat mode when it runs in `cwd`. */
export async function knownCommands(cli: ChatCliKind, cwd: string): Promise<SlashCommand[]> {
  const home = os.homedir();
  const dirs = await projectDirs(cwd);
  const found: Found = new Map();
  const everywhere = async (
    read: (dir: string, found: Found) => Promise<void>,
    user: string[],
    project: string[]
  ) => {
    for (const dir of user) await read(dir, found);
    // The closest folder wins.
    for (const dir of [...dirs].reverse()) {
      for (const sub of project) await read(path.join(dir, sub), found);
    }
  };

  if (cli === 'claude') {
    const config = process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
    await everywhere((dir, f) => readCommandFiles(dir, f), [path.join(config, 'commands')], ['.claude/commands']);
    await everywhere(readSkills, [path.join(config, 'skills')], ['.claude/skills']);
    const reported = claudeReported.get(cwd);
    const names = new Set([...(reported ?? Object.keys(CLAUDE_BUILT_INS)), ...(reported ? [] : found.keys())]);
    return toCommands([...names].filter((n) => !CLAUDE_HIDDEN.has(n)), (n) => found.get(n) || CLAUDE_BUILT_INS[n] || '');
  }
  if (cli === 'agy') {
    found.set('plan', 'Plan before making changes');
    await everywhere(readSkills, [path.join(home, '.agents', 'skills')], ['.agents/skills']);
    await everywhere((dir, f) => readCommandFiles(dir, f), [], ['.agents/workflows']);
    return toCommands([...found.keys()], (n) => found.get(n)!);
  }
  // Native commands use App Server. Skills go to codex exec by name.
  const codexHome = process.env.CODEX_HOME || path.join(home, '.codex');
  await everywhere(readSkills, [path.join(home, '.agents', 'skills'), path.join(codexHome, 'skills')], ['.agents/skills', '.codex/skills']);
  return [
    { name: 'compact', insert: '/compact', description: 'Summarize this chat to free up context (ChatGPT login)' },
    ...toCommands([...found.keys()], (n) => found.get(n)!, '$'),
  ];
}

function toCommands(names: string[], describe: (name: string) => string, prefix = '/'): SlashCommand[] {
  return names
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, description: describe(name), insert: `${prefix}${name}` }));
}
