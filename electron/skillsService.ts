import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { shell } from 'electron';

export type SkillTarget = 'agy' | 'claude' | 'codex';
export type LinkStatus = 'linked' | 'unlinked' | 'conflict';

export interface SkillItem {
  slug: string;
  name: string;
  description: string;
  dirPath: string;
  skillMdPath: string;
  targets: Record<SkillTarget, LinkStatus>;
}

export interface SkillsPayload {
  rootDir: string;
  skills: SkillItem[];
}

const TARGET_DIRS: Record<SkillTarget, string> = {
  agy: path.join(os.homedir(), '.agents', 'skills'),
  claude: path.join(os.homedir(), '.claude', 'skills'),
  codex: path.join(os.homedir(), '.codex', 'skills'),
};

export function getJsCodeSkillsDir(): string {
  return path.join(os.homedir(), '.js-code', 'skills');
}

export async function ensureJsCodeSkillsDir(): Promise<string> {
  const dir = getJsCodeSkillsDir();
  await fs.mkdir(dir, { recursive: true });
  return dir;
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
    return v;
  };
  return {
    name: stripQuotes(nameMatch?.[1]),
    description: stripQuotes(descMatch?.[1]),
  };
}

function assertValidSlug(slug: unknown): asserts slug is string {
  if (
    typeof slug !== 'string' ||
    slug.length === 0 ||
    slug === '.' ||
    slug === '..' ||
    slug.includes('/') ||
    slug.includes('\\') ||
    slug.includes('\0') ||
    path.dirname(path.resolve(getJsCodeSkillsDir(), slug)) !== path.resolve(getJsCodeSkillsDir())
  ) {
    throw new Error(`Invalid skill name: ${String(slug)}`);
  }
}

async function getTargetStatus(target: SkillTarget, slug: string, sourcePath: string): Promise<LinkStatus> {
  const linkPath = path.join(TARGET_DIRS[target], slug);
  try {
    const stat = await fs.lstat(linkPath);
    if (stat.isSymbolicLink()) {
      const targetDest = await fs.readlink(linkPath);
      const resolvedDest = path.resolve(path.dirname(linkPath), targetDest);
      if (resolvedDest === path.resolve(sourcePath)) {
        return 'linked';
      }
      return 'conflict';
    }
    return 'conflict';
  } catch {
    return 'unlinked';
  }
}

export async function linkSkillToTarget(slug: string, target: SkillTarget): Promise<LinkStatus> {
  assertValidSlug(slug);
  const sourcePath = path.join(getJsCodeSkillsDir(), slug);
  const targetDir = TARGET_DIRS[target];
  const linkPath = path.join(targetDir, slug);

  await fs.mkdir(targetDir, { recursive: true });

  const current = await getTargetStatus(target, slug, sourcePath);
  if (current === 'linked') return 'linked';
  if (current === 'conflict') return 'conflict';

  await fs.symlink(sourcePath, linkPath, 'dir');
  return 'linked';
}

export async function unlinkSkillFromTarget(slug: string, target: SkillTarget): Promise<LinkStatus> {
  assertValidSlug(slug);
  const sourcePath = path.join(getJsCodeSkillsDir(), slug);
  const linkPath = path.join(TARGET_DIRS[target], slug);

  const current = await getTargetStatus(target, slug, sourcePath);
  if (current === 'linked') {
    await fs.unlink(linkPath);
    return 'unlinked';
  }
  return current;
}

export async function listSkills(): Promise<SkillsPayload> {
  const rootDir = await ensureJsCodeSkillsDir();
  const entries = await fs.readdir(rootDir, { withFileTypes: true });
  const skills: SkillItem[] = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;

    const slug = entry.name;
    const dirPath = path.join(rootDir, slug);
    const skillMdPath = path.join(dirPath, 'SKILL.md');

    let name = slug;
    let description = '';
    try {
      const raw = await fs.readFile(skillMdPath, 'utf-8');
      const fm = parseFrontmatter(raw);
      if (fm.name) name = fm.name;
      if (fm.description) description = fm.description;
    } catch {
      // No SKILL.md yet
    }

    const [agy, claude, codex] = await Promise.all([
      getTargetStatus('agy', slug, dirPath),
      getTargetStatus('claude', slug, dirPath),
      getTargetStatus('codex', slug, dirPath),
    ]);

    skills.push({
      slug,
      name,
      description,
      dirPath,
      skillMdPath,
      targets: { agy, claude, codex },
    });
  }

  skills.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return { rootDir, skills };
}

export async function createSkill(opts: {
  name: string;
  description: string;
}): Promise<{ payload: SkillsPayload; skillMdPath: string }> {
  const rootDir = await ensureJsCodeSkillsDir();
  const slug = opts.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (!slug) {
    throw new Error('Skill name must contain letters or numbers.');
  }

  const dirPath = path.join(rootDir, slug);
  const skillMdPath = path.join(dirPath, 'SKILL.md');

  await fs.mkdir(dirPath, { recursive: true });

  const desc = opts.description.trim() || `Instructions for ${opts.name.trim()}`;
  // Quote the description: a plain YAML scalar breaks on ": ", leading "#", "[", "*", quotes, newlines...
  // A JSON string literal is a valid YAML double-quoted scalar.
  const template = `---
name: ${slug}
description: ${JSON.stringify(desc)}
---

# ${opts.name.trim()}

Add your instructions, conventions, or workflow steps here.
`;

  try {
    await fs.access(skillMdPath);
  } catch {
    await fs.writeFile(skillMdPath, template, 'utf-8');
  }

  await Promise.all([
    linkSkillToTarget(slug, 'agy'),
    linkSkillToTarget(slug, 'claude'),
    linkSkillToTarget(slug, 'codex'),
  ]);

  const payload = await listSkills();
  return { payload, skillMdPath };
}

export async function syncAllSkills(): Promise<SkillsPayload> {
  const current = await listSkills();
  for (const skill of current.skills) {
    await Promise.all([
      linkSkillToTarget(skill.slug, 'agy'),
      linkSkillToTarget(skill.slug, 'claude'),
      linkSkillToTarget(skill.slug, 'codex'),
    ]);
  }
  return listSkills();
}

export async function toggleSkillTarget(slug: string, target: SkillTarget): Promise<SkillsPayload> {
  assertValidSlug(slug);
  const sourcePath = path.join(getJsCodeSkillsDir(), slug);
  const status = await getTargetStatus(target, slug, sourcePath);
  if (status === 'linked') {
    await unlinkSkillFromTarget(slug, target);
  } else if (status === 'unlinked') {
    await linkSkillToTarget(slug, target);
  }
  return listSkills();
}

export async function deleteSkill(slug: string): Promise<SkillsPayload> {
  assertValidSlug(slug);
  await Promise.all([
    unlinkSkillFromTarget(slug, 'agy'),
    unlinkSkillFromTarget(slug, 'claude'),
    unlinkSkillFromTarget(slug, 'codex'),
  ]);
  const dirPath = path.join(getJsCodeSkillsDir(), slug);
  try {
    await fs.lstat(dirPath);
  } catch {
    return listSkills();
  }
  // Move to the Trash rather than deleting permanently, so a mistaken click is recoverable.
  await shell.trashItem(dirPath);
  return listSkills();
}
