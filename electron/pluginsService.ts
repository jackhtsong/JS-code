import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { shell } from 'electron';
import { buildEnv } from './gitService';

const execFileAsync = promisify(execFile);

export type AgentTarget = 'agy' | 'claude' | 'codex';
export type LinkStatus = 'linked' | 'unlinked' | 'conflict';

export const AGENT_TARGETS: AgentTarget[] = ['agy', 'claude', 'codex'];

export interface PluginSkill {
  slug: string;
  name: string;
  description: string;
  dirPath: string;
  skillMdPath: string;
  targets: Record<AgentTarget, LinkStatus>;
}

export interface PluginItem {
  id: string;
  name: string;
  description: string;
  version?: string;
  /** Where the plugin came from (a git URL), or undefined for the built-in local plugin. */
  source?: string;
  local: boolean;
  rootDir: string;
  skills: PluginSkill[];
}

export interface PluginsPayload {
  rootDir: string;
  plugins: PluginItem[];
}

/** A record of one installed plugin, kept in ~/.js-code/plugins.json. */
interface InstalledRecord {
  id: string;
  repoUrl: string;
  ref?: string;
  subpath?: string;
  sourceUrl: string;
}

export const LOCAL_PLUGIN_ID = 'local';

const TARGET_DIRS: Record<AgentTarget, string> = {
  agy: path.join(os.homedir(), '.agents', 'skills'),
  claude: path.join(os.homedir(), '.claude', 'skills'),
  codex: path.join(os.homedir(), '.codex', 'skills'),
};

const JS_CODE_DIR = path.join(os.homedir(), '.js-code');
const LOCAL_SKILLS_DIR = path.join(JS_CODE_DIR, 'skills');
const PLUGINS_DIR = path.join(JS_CODE_DIR, 'plugins');
const REGISTRY_PATH = path.join(JS_CODE_DIR, 'plugins.json');

const MANIFEST_CANDIDATES = [
  path.join('.cursor-plugin', 'plugin.json'),
  path.join('.claude-plugin', 'plugin.json'),
  path.join('.codex-plugin', 'plugin.json'),
  'plugin.json',
];

const MARKETPLACE_CANDIDATES = [
  path.join('.cursor-plugin', 'marketplace.json'),
  path.join('.claude-plugin', 'marketplace.json'),
];

export async function ensurePluginDirs(): Promise<void> {
  await fs.mkdir(LOCAL_SKILLS_DIR, { recursive: true });
  await fs.mkdir(PLUGINS_DIR, { recursive: true });
}

// ---------------------------------------------------------------------------
// Registry

async function readRegistry(): Promise<InstalledRecord[]> {
  try {
    const raw = JSON.parse(await fs.readFile(REGISTRY_PATH, 'utf-8')) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (r): r is InstalledRecord =>
        !!r && typeof r.id === 'string' && typeof r.repoUrl === 'string' && typeof r.sourceUrl === 'string'
    );
  } catch {
    return [];
  }
}

async function writeRegistry(records: InstalledRecord[]): Promise<void> {
  await fs.mkdir(JS_CODE_DIR, { recursive: true });
  const tmp = `${REGISTRY_PATH}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(records, null, 2), 'utf-8');
  await fs.rename(tmp, REGISTRY_PATH);
}

let registryQueue: Promise<unknown> = Promise.resolve();

/** Runs registry read-modify-write sections one at a time, so none saves over another's change. */
function withRegistryLock<T>(fn: () => Promise<T>): Promise<T> {
  const result = registryQueue.then(fn);
  registryQueue = result.catch(() => undefined);
  return result;
}

// ---------------------------------------------------------------------------
// Helpers

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function slugify(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function assertSimpleName(value: unknown, what: string): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value === '.' ||
    value === '..' ||
    value.startsWith('.') ||
    /[/\\\0]/.test(value)
  ) {
    throw new Error(`Invalid ${what}: ${String(value)}`);
  }
}

function parseFrontmatter(content: string): { name?: string; description?: string } {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const yaml = match[1];
  const nameMatch = yaml.match(/^name:\s*(.+)$/m);
  const descMatch = yaml.match(/^description:\s*(.+)$/m);
  const stripQuotes = (raw?: string) => {
    if (raw === undefined) return undefined;
    const v = raw.trim();
    if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
      // YAML double-quoted scalars use JSON-compatible escapes for what we write.
      try {
        return JSON.parse(v) as string;
      } catch {
        return v.slice(1, -1);
      }
    }
    if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) {
      return v.slice(1, -1).replace(/''/g, "'");
    }
    // Block scalars (">" / "|") put the text on following lines; not worth a YAML parser here.
    if (v === '>' || v === '|' || v === '>-' || v === '|-') return undefined;
    return v;
  };
  return {
    name: stripQuotes(nameMatch?.[1]),
    description: stripQuotes(descMatch?.[1]),
  };
}

async function readJson(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, 'utf-8')) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function runGit(args: string[], cwd?: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      env: { ...buildEnv(), GIT_TERMINAL_PROMPT: '0' },
      timeout: 180_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout;
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    const msg = (e.stderr || e.message || 'git failed').trim().split('\n').slice(-3).join('\n');
    throw new Error(msg);
  }
}

// ---------------------------------------------------------------------------
// Plugin manifests and skill discovery

interface PluginManifest {
  name?: string;
  displayName?: string;
  description?: string;
  version?: string;
  skillDirs: string[];
}

async function readManifest(rootDir: string): Promise<PluginManifest> {
  const result: PluginManifest = { skillDirs: [] };
  for (const rel of MANIFEST_CANDIDATES) {
    const json = await readJson(path.join(rootDir, rel));
    if (!json) continue;
    const str = (k: string) => (typeof json[k] === 'string' ? (json[k] as string) : undefined);
    result.name ??= str('name');
    result.displayName ??= str('displayName');
    result.description ??= str('description');
    result.version ??= str('version');
    if (result.skillDirs.length === 0) {
      const skills = json.skills;
      const list = typeof skills === 'string' ? [skills] : Array.isArray(skills) ? skills : [];
      for (const s of list) {
        if (typeof s !== 'string') continue;
        const abs = path.resolve(rootDir, s);
        if (isInside(rootDir, abs)) result.skillDirs.push(abs);
      }
    }
  }
  if (result.skillDirs.length === 0) result.skillDirs.push(path.join(rootDir, 'skills'));
  return result;
}

async function readSkillDir(skillsDir: string): Promise<Omit<PluginSkill, 'targets'>[]> {
  let entries: import('fs').Dirent[];
  try {
    entries = await fs.readdir(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: Omit<PluginSkill, 'targets'>[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const dirPath = path.join(skillsDir, entry.name);
    const skillMdPath = path.join(dirPath, 'SKILL.md');
    let name = entry.name;
    let description = '';
    try {
      const fm = parseFrontmatter(await fs.readFile(skillMdPath, 'utf-8'));
      if (fm.name) name = fm.name;
      if (fm.description) description = fm.description;
    } catch {
      // Local skills may not have a SKILL.md yet; installed ones without it aren't skills.
      if (!isInside(LOCAL_SKILLS_DIR, dirPath)) continue;
    }
    out.push({ slug: entry.name, name, description, dirPath, skillMdPath });
  }
  out.sort((a, b) => a.slug.localeCompare(b.slug));
  return out;
}

async function getTargetStatus(target: AgentTarget, slug: string, sourcePath: string): Promise<LinkStatus> {
  const linkPath = path.join(TARGET_DIRS[target], slug);
  try {
    const stat = await fs.lstat(linkPath);
    if (stat.isSymbolicLink()) {
      const dest = path.resolve(path.dirname(linkPath), await fs.readlink(linkPath));
      return dest === path.resolve(sourcePath) ? 'linked' : 'conflict';
    }
    return 'conflict';
  } catch {
    return 'unlinked';
  }
}

async function withTargets(skill: Omit<PluginSkill, 'targets'>): Promise<PluginSkill> {
  const [agy, claude, codex] = await Promise.all(
    AGENT_TARGETS.map((t) => getTargetStatus(t, skill.slug, skill.dirPath))
  );
  return { ...skill, targets: { agy, claude, codex } };
}

async function linkSkill(skill: Omit<PluginSkill, 'targets'>, target: AgentTarget): Promise<void> {
  const status = await getTargetStatus(target, skill.slug, skill.dirPath);
  if (status !== 'unlinked') return;
  await fs.mkdir(TARGET_DIRS[target], { recursive: true });
  await fs.symlink(skill.dirPath, path.join(TARGET_DIRS[target], skill.slug), 'dir');
}

async function unlinkSkill(skill: Omit<PluginSkill, 'targets'>, target: AgentTarget): Promise<void> {
  const status = await getTargetStatus(target, skill.slug, skill.dirPath);
  if (status === 'linked') await fs.unlink(path.join(TARGET_DIRS[target], skill.slug));
}

/** Remove our symlinks in agent skill dirs that point into `rootDir` but no longer resolve. */
async function pruneDanglingLinks(rootDir: string, removeAll = false): Promise<void> {
  for (const target of AGENT_TARGETS) {
    const dir = TARGET_DIRS[target];
    let entries: import('fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isSymbolicLink()) continue;
      const linkPath = path.join(dir, entry.name);
      try {
        const dest = path.resolve(dir, await fs.readlink(linkPath));
        if (!isInside(rootDir, dest)) continue;
        if (removeAll || !(await exists(dest))) await fs.unlink(linkPath);
      } catch {
        // ignore unreadable entries
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Loading plugins

interface LoadedPlugin {
  item: PluginItem;
  rawSkills: Omit<PluginSkill, 'targets'>[];
  record?: InstalledRecord;
}

function pluginRootFor(record: InstalledRecord): string {
  const cloneDir = path.join(PLUGINS_DIR, record.id);
  return record.subpath ? path.join(cloneDir, record.subpath) : cloneDir;
}

async function loadLocalPlugin(): Promise<LoadedPlugin> {
  await ensurePluginDirs();
  const rawSkills = await readSkillDir(LOCAL_SKILLS_DIR);
  return {
    rawSkills,
    item: {
      id: LOCAL_PLUGIN_ID,
      name: 'Local skills',
      description: 'Your own skills in ~/.js-code/skills.',
      local: true,
      rootDir: LOCAL_SKILLS_DIR,
      skills: await Promise.all(rawSkills.map(withTargets)),
    },
  };
}

async function loadInstalledPlugin(record: InstalledRecord): Promise<LoadedPlugin> {
  const rootDir = pluginRootFor(record);
  const manifest = await readManifest(rootDir);
  const rawSkills = (await Promise.all(manifest.skillDirs.map(readSkillDir))).flat();
  return {
    record,
    rawSkills,
    item: {
      id: record.id,
      name: manifest.displayName || manifest.name || record.id,
      description: manifest.description || '',
      version: manifest.version,
      source: record.sourceUrl,
      local: false,
      rootDir,
      skills: await Promise.all(rawSkills.map(withTargets)),
    },
  };
}

async function loadPlugin(id: string): Promise<LoadedPlugin> {
  if (id === LOCAL_PLUGIN_ID) return loadLocalPlugin();
  const record = (await readRegistry()).find((r) => r.id === id);
  if (!record) throw new Error(`Plugin not found: ${id}`);
  return loadInstalledPlugin(record);
}

export async function listPlugins(): Promise<PluginsPayload> {
  const records = await readRegistry();
  const plugins = [await loadLocalPlugin()];
  for (const record of records) plugins.push(await loadInstalledPlugin(record));
  return { rootDir: JS_CODE_DIR, plugins: plugins.map((p) => p.item) };
}

// ---------------------------------------------------------------------------
// Install / update / remove

interface ParsedSource {
  repoUrl: string;
  ref?: string;
  subpath?: string;
}

/**
 * Accepts:
 *   https://github.com/owner/repo
 *   https://github.com/owner/repo/tree/<ref>/<sub/path>
 *   github.com/owner/repo (scheme optional)
 *   owner/repo
 *   any other https:// or git@ clone URL
 */
export function parseSource(input: string): ParsedSource {
  const raw = input.trim().replace(/\/+$/, '').replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//, 'https://github.com/');
  if (!raw) throw new Error('Enter a git URL.');
  if (raw.startsWith('-')) throw new Error('Invalid URL.');

  const short = raw.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (short) return { repoUrl: `https://github.com/${short[1]}/${short[2].replace(/\.git$/, '')}` };

  const gh = raw.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/]+)(?:\/(.+))?)?$/);
  if (gh) {
    const [, owner, repo, ref, subpath] = gh;
    const parsed: ParsedSource = { repoUrl: `https://github.com/${owner}/${repo}` };
    if (ref) parsed.ref = decodeURIComponent(ref);
    if (subpath) parsed.subpath = decodeURIComponent(subpath);
    return validateParsed(parsed);
  }

  if (/^https:\/\/\S+$/.test(raw) || /^git@[\w.-]+:\S+$/.test(raw)) return { repoUrl: raw };
  throw new Error('Use an https:// or git@ URL, or owner/repo.');
}

function validateParsed(parsed: ParsedSource): ParsedSource {
  if (parsed.ref && (!/^[\w./-]+$/.test(parsed.ref) || parsed.ref.startsWith('-'))) {
    throw new Error(`Invalid branch: ${parsed.ref}`);
  }
  if (parsed.subpath) {
    const parts = parsed.subpath.split('/');
    if (parts.some((p) => p === '' || p === '.' || p === '..' || p.startsWith('-'))) {
      throw new Error(`Invalid path: ${parsed.subpath}`);
    }
  }
  return parsed;
}

/** For a repo with a marketplace listing a single plugin, use that plugin's folder. */
async function resolveSubpathFromMarketplace(cloneDir: string): Promise<string | undefined> {
  if ((await readManifest(cloneDir)).skillDirs.some((d) => d !== path.join(cloneDir, 'skills'))) return undefined;
  if (await exists(path.join(cloneDir, 'skills'))) return undefined;
  for (const rel of MARKETPLACE_CANDIDATES) {
    const json = await readJson(path.join(cloneDir, rel));
    const list = Array.isArray(json?.plugins) ? (json!.plugins as Record<string, unknown>[]) : [];
    if (list.length === 0) continue;
    if (list.length > 1) {
      throw new Error(
        'This repo has several plugins. Paste the plugin folder URL instead, e.g. https://github.com/owner/repo/tree/main/<plugin>.'
      );
    }
    const source = list[0].source;
    if (typeof source === 'string') {
      const sub = path.relative(cloneDir, path.resolve(cloneDir, source));
      if (sub && isInside(cloneDir, path.join(cloneDir, sub))) return sub.split(path.sep).join('/');
    }
  }
  return undefined;
}

export async function installPlugin(url: string): Promise<PluginsPayload> {
  await ensurePluginDirs();
  const parsed = parseSource(url);
  const sourceUrl = url.trim().replace(/\/+$/, '');
  const assertNotInstalled = (records: InstalledRecord[]) => {
    if (records.some((r) => r.sourceUrl === sourceUrl)) throw new Error('That plugin is already installed.');
  };
  assertNotInstalled(await readRegistry());

  const tmpDir = path.join(PLUGINS_DIR, `.installing-${Date.now()}`);
  try {
    const cloneArgs = ['clone', '--depth', '1'];
    if (parsed.subpath) cloneArgs.push('--filter=blob:none', '--sparse');
    if (parsed.ref) cloneArgs.push('--branch', parsed.ref);
    cloneArgs.push('--', parsed.repoUrl, tmpDir);
    await runGit(cloneArgs);
    if (parsed.subpath) await runGit(['sparse-checkout', 'set', '--', parsed.subpath], tmpDir);

    const subpath = parsed.subpath ?? (await resolveSubpathFromMarketplace(tmpDir));
    const rootDir = subpath ? path.join(tmpDir, subpath) : tmpDir;
    if (!(await exists(rootDir))) throw new Error(`Path not found in repo: ${subpath}`);

    const manifest = await readManifest(rootDir);
    const skills = (await Promise.all(manifest.skillDirs.map(readSkillDir))).flat();
    if (skills.length === 0) throw new Error('No skills found in that plugin (expected skills/<name>/SKILL.md).');

    const base =
      slugify(manifest.name || subpath?.split('/').pop() || parsed.repoUrl.split(/[/:]/).pop() || '') || 'plugin';
    const record = await withRegistryLock(async () => {
      // Read again: the registry may have changed while the repo was cloning.
      const records = await readRegistry();
      assertNotInstalled(records);
      let id = base === LOCAL_PLUGIN_ID ? `${base}-plugin` : base;
      for (let n = 2; records.some((r) => r.id === id) || (await exists(path.join(PLUGINS_DIR, id))); n++) {
        id = `${base}-${n}`;
      }

      await fs.rename(tmpDir, path.join(PLUGINS_DIR, id));
      const added: InstalledRecord = { id, repoUrl: parsed.repoUrl, sourceUrl };
      if (parsed.ref) added.ref = parsed.ref;
      if (subpath) added.subpath = subpath;
      await writeRegistry([...records, added]);
      return added;
    });

    const loaded = await loadInstalledPlugin(record);
    for (const skill of loaded.rawSkills) {
      for (const target of AGENT_TARGETS) await linkSkill(skill, target);
    }
  } catch (err) {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
  return listPlugins();
}

export async function updatePlugin(id: string): Promise<PluginsPayload> {
  if (id === LOCAL_PLUGIN_ID) return listPlugins();
  const before = await loadPlugin(id);
  const record = before.record!;
  const cloneDir = path.join(PLUGINS_DIR, record.id);

  // Remember which agents had the whole plugin on, so new skills follow suit.
  const fullyLinked = AGENT_TARGETS.filter(
    (t) => before.item.skills.length > 0 && before.item.skills.every((s) => s.targets[t] === 'linked')
  );

  await runGit(['fetch', '--depth', '1', 'origin', record.ref ?? 'HEAD'], cloneDir);
  await runGit(['reset', '--hard', 'FETCH_HEAD'], cloneDir);

  await pruneDanglingLinks(pluginRootFor(record));
  const after = await loadInstalledPlugin(record);
  const known = new Set(before.rawSkills.map((s) => s.slug));
  for (const skill of after.rawSkills) {
    if (known.has(skill.slug)) continue;
    for (const target of fullyLinked) await linkSkill(skill, target);
  }
  return listPlugins();
}

export async function removePlugin(id: string): Promise<PluginsPayload> {
  if (id === LOCAL_PLUGIN_ID) throw new Error('The local skills plugin cannot be removed.');
  await withRegistryLock(async () => {
    const records = await readRegistry();
    const record = records.find((r) => r.id === id);
    if (!record) return;
    const cloneDir = path.join(PLUGINS_DIR, record.id);
    await pruneDanglingLinks(cloneDir, true);
    await writeRegistry(records.filter((r) => r.id !== id));
    if (await exists(cloneDir)) await shell.trashItem(cloneDir);
  });
  return listPlugins();
}

// ---------------------------------------------------------------------------
// Linking

export async function setPluginTarget(id: string, target: AgentTarget, enabled: boolean): Promise<PluginsPayload> {
  if (!AGENT_TARGETS.includes(target)) throw new Error(`Unknown agent: ${String(target)}`);
  const { rawSkills } = await loadPlugin(id);
  for (const skill of rawSkills) {
    if (enabled) await linkSkill(skill, target);
    else await unlinkSkill(skill, target);
  }
  return listPlugins();
}

export async function toggleSkillTarget(id: string, slug: string, target: AgentTarget): Promise<PluginsPayload> {
  if (!AGENT_TARGETS.includes(target)) throw new Error(`Unknown agent: ${String(target)}`);
  const { rawSkills } = await loadPlugin(id);
  const skill = rawSkills.find((s) => s.slug === slug);
  if (!skill) throw new Error(`Skill not found: ${slug}`);
  const status = await getTargetStatus(target, skill.slug, skill.dirPath);
  if (status === 'linked') await unlinkSkill(skill, target);
  else if (status === 'unlinked') await linkSkill(skill, target);
  return listPlugins();
}

export async function syncAllPlugins(): Promise<PluginsPayload> {
  const records = await readRegistry();
  const all = [await loadLocalPlugin(), ...(await Promise.all(records.map(loadInstalledPlugin)))];
  for (const plugin of all) {
    await pruneDanglingLinks(plugin.item.rootDir);
    for (const skill of plugin.rawSkills) {
      for (const target of AGENT_TARGETS) await linkSkill(skill, target);
    }
  }
  return listPlugins();
}

// ---------------------------------------------------------------------------
// Local skills (the built-in "local" plugin)

export async function createLocalSkill(opts: {
  name: string;
  description: string;
}): Promise<{ payload: PluginsPayload; skillMdPath: string }> {
  await ensurePluginDirs();
  const slug = slugify(opts.name);
  if (!slug) throw new Error('Skill name must contain letters or numbers.');
  assertSimpleName(slug, 'skill name');

  const dirPath = path.join(LOCAL_SKILLS_DIR, slug);
  const skillMdPath = path.join(dirPath, 'SKILL.md');
  await fs.mkdir(dirPath, { recursive: true });

  const desc = opts.description.trim() || `Instructions for ${opts.name.trim()}`;
  // A JSON string literal is a valid YAML double-quoted scalar, so odd characters can't break it.
  const template = `---
name: ${slug}
description: ${JSON.stringify(desc)}
---

# ${opts.name.trim()}

Add your instructions, conventions, or workflow steps here.
`;
  if (!(await exists(skillMdPath))) await fs.writeFile(skillMdPath, template, 'utf-8');

  const skill = { slug, name: slug, description: desc, dirPath, skillMdPath };
  for (const target of AGENT_TARGETS) await linkSkill(skill, target);
  return { payload: await listPlugins(), skillMdPath };
}

export async function deleteLocalSkill(slug: string): Promise<PluginsPayload> {
  assertSimpleName(slug, 'skill name');
  const dirPath = path.join(LOCAL_SKILLS_DIR, slug);
  const skill = { slug, name: slug, description: '', dirPath, skillMdPath: path.join(dirPath, 'SKILL.md') };
  for (const target of AGENT_TARGETS) await unlinkSkill(skill, target);
  // Move to the Trash rather than deleting permanently, so a mistaken click is recoverable.
  if (await exists(dirPath)) await shell.trashItem(dirPath);
  return listPlugins();
}
