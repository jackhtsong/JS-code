import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';

/** A folder or file a workspace refers to. It stays where it is on disk. */
export interface WorkspaceResource {
  path: string;
  kind: 'folder' | 'file';
}

/** A coordinator chat of a workspace. It starts in the workspace's own folder. */
export interface Robot {
  id: string;
  name: string;
}

/** What `workspace.json` holds. */
export interface SavedWorkspace {
  id: string;
  name: string;
  pinnedAt: number | null;
  resources: WorkspaceResource[];
  robots: Robot[];
}

/** A workspace as the renderer sees it. */
export interface WorkspaceInfo extends SavedWorkspace {
  /** The workspace's own folder, `~/.js-code/workspaces/<id>`. */
  dir: string;
}

/** A picked folder that holds resources the workspace already has. */
export interface AttachConflict {
  path: string;
  /** The attached resources inside `path`. */
  replaces: string[];
}

export interface WorkspaceResult {
  workspaces: WorkspaceInfo[];
  /** Folders that were not attached, because they hold attached resources. Attach again with `replace`. */
  conflicts?: AttachConflict[];
  /** Why some picked paths were skipped. */
  notice?: string;
  /** The robot `addRobot` made. */
  robot?: Robot;
}

export type WorkspaceAction =
  | { type: 'list' }
  | { type: 'create'; name: string }
  | { type: 'rename'; id: string; name: string }
  | { type: 'pin' | 'unpin' | 'delete'; id: string }
  /** Without `paths`, main asks the user to pick a folder or file. */
  | { type: 'attach'; id: string; pick?: 'folder' | 'file'; paths?: string[]; replace?: boolean }
  | { type: 'detach'; id: string; path: string }
  | { type: 'addRobot'; id: string }
  | { type: 'renameRobot'; id: string; robotId: string; name: string }
  | { type: 'removeRobot'; id: string; robotId: string };

const ID = /^[a-f0-9-]{36}$/;

/** The folders and files every workspace folder has. Existing files are never overwritten. */
const SCAFFOLD_DIRS = [
  'memory/decisions',
  'memory/known-issues',
  'memory/topics',
  'memory/contributions',
  'overseer',
  'handoffs',
  'attachments',
  'clones',
];
const SCAFFOLD_FILES: Record<string, string> = {
  'instructions.md': '# Workspace instructions\n',
  'memory/INDEX.md': '# Memory Bank\n',
  'memory/architecture.md': '# Architecture\n',
  'memory/conventions.md': '# Conventions\n',
};

function nameOf(value: string, what = 'workspace') {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 100) throw new Error(`Enter a ${what} name of 1 to 100 characters.`);
  return name;
}

function clean(p: string) {
  const resolved = path.resolve(p);
  return resolved.length > 1 ? resolved.replace(/[\\/]+$/, '') : resolved;
}

/** Whether `child` is `parent` or inside it. */
function within(child: string, parent: string) {
  return child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
}

function atomicWrite(file: string, value: unknown) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  fs.renameSync(tmp, file);
}

function parseManifest(raw: unknown, id: string): SavedWorkspace {
  const item = raw as Partial<SavedWorkspace> & { resources?: { path?: unknown; kind?: unknown }[] };
  if (!item || item.id !== id || typeof item.name !== 'string' ||
      !(item.pinnedAt === null || Number.isFinite(item.pinnedAt)) || !Array.isArray(item.resources)) {
    throw new Error('Invalid workspace manifest');
  }
  const resources = item.resources.flatMap((r): WorkspaceResource[] =>
    typeof r?.path === 'string' && path.isAbsolute(r.path) && ['repo', 'folder', 'file'].includes(r.kind as string)
      ? [{ path: r.path, kind: r.kind === 'file' ? 'file' : 'folder' }]
      : []);
  const robots = (Array.isArray(item.robots) ? item.robots : []).filter((r): r is Robot =>
    typeof r?.id === 'string' && typeof r.name === 'string' && r.name.trim() !== '');
  return { id, name: item.name, pinnedAt: item.pinnedAt ?? null, resources, robots };
}

export class WorkspaceStore {
  private items = new Map<string, SavedWorkspace>();
  private archive: string;

  /**
   * @param base The folder holding one folder per workspace.
   * @param archive Where deleted workspaces go. Defaults to `archived-workspaces` next to `base`.
   */
  constructor(private base: string, archive?: string) {
    this.base = clean(base);
    this.archive = archive ?? path.join(path.dirname(this.base), 'archived-workspaces');
    fs.mkdirSync(this.base, { recursive: true, mode: 0o700 });
    for (const entry of fs.readdirSync(this.base, { withFileTypes: true })) {
      if (!entry.isDirectory() || !ID.test(entry.name)) continue;
      const file = path.join(this.base, entry.name, 'workspace.json');
      if (!fs.existsSync(file)) continue;
      try {
        const item = parseManifest(JSON.parse(fs.readFileSync(file, 'utf8')), entry.name);
        this.items.set(item.id, item);
        this.scaffold(item.id);
      } catch (error) {
        console.error('Cannot load workspace', file, error);
      }
    }
  }

  dirOf(id: string) {
    if (!ID.test(id)) throw new Error('Invalid workspace ID');
    return path.join(this.base, id);
  }

  list(): WorkspaceInfo[] {
    return [...this.items.values()]
      .sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0) || a.name.localeCompare(b.name))
      .map(w => ({ ...w, dir: this.dirOf(w.id) }));
  }

  /** The attached folders of pinned workspaces: where agents may start. */
  roots() {
    return [...new Set(this.list().flatMap(w => w.pinnedAt === null ? [] :
      w.resources.filter(r => r.kind === 'folder').map(r => r.path)))];
  }

  private scaffold(id: string) {
    const dir = this.dirOf(id);
    for (const sub of SCAFFOLD_DIRS) fs.mkdirSync(path.join(dir, sub), { recursive: true });
    for (const [file, content] of Object.entries(SCAFFOLD_FILES)) {
      try {
        fs.writeFileSync(path.join(dir, file), content, { flag: 'wx' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
  }

  private save(item: SavedWorkspace) {
    const dir = this.dirOf(item.id);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory()) throw new Error('Invalid workspace directory');
    atomicWrite(path.join(dir, 'workspace.json'), item);
    this.items.set(item.id, item);
  }

  private get(id: string) {
    const item = this.items.get(id);
    if (!item) throw new Error('Workspace no longer exists.');
    return item;
  }

  update(action: WorkspaceAction): WorkspaceResult {
    const top = () => Math.max(Date.now(), (this.list()[0]?.pinnedAt ?? 0) + 1);
    const done = (extra: Omit<WorkspaceResult, 'workspaces'> = {}): WorkspaceResult =>
      ({ workspaces: this.list(), ...extra });
    if (action.type === 'list') return done();
    if (action.type === 'create') {
      const item: SavedWorkspace = { id: randomUUID(), name: nameOf(action.name), pinnedAt: top(), resources: [], robots: [] };
      this.save(item);
      this.scaffold(item.id);
      return done();
    }
    const item = this.get(action.id);
    switch (action.type) {
      case 'delete': {
        // Move the workspace's own folder to the archive. Attached resources are never touched.
        fs.mkdirSync(this.archive, { recursive: true, mode: 0o700 });
        let dest = path.join(this.archive, item.id);
        if (fs.existsSync(dest)) dest += '-' + Date.now();
        fs.renameSync(this.dirOf(item.id), dest);
        this.items.delete(item.id);
        return done();
      }
      case 'rename': this.save({ ...item, name: nameOf(action.name) }); return done();
      case 'pin': this.save({ ...item, pinnedAt: top() }); return done();
      case 'unpin': this.save({ ...item, pinnedAt: null }); return done();
      case 'detach': {
        const target = clean(action.path);
        this.save({ ...item, resources: item.resources.filter(r => r.path !== target) });
        return done();
      }
      case 'attach': return this.attach(item, action.paths ?? [], action.replace);
      case 'addRobot': {
        const taken = new Set(item.robots.map(r => /^Robot (\d+)$/.exec(r.name)?.[1]).filter(Boolean).map(Number));
        let n = 1;
        while (taken.has(n)) n++;
        const robot: Robot = { id: randomUUID(), name: `Robot ${n}` };
        this.save({ ...item, robots: [...item.robots, robot] });
        return done({ robot });
      }
      case 'renameRobot': {
        const name = nameOf(action.name, 'robot');
        if (!item.robots.some(r => r.id === action.robotId)) throw new Error('Robot no longer exists.');
        this.save({ ...item, robots: item.robots.map(r => r.id === action.robotId ? { ...r, name } : r) });
        return done();
      }
      case 'removeRobot':
        this.save({ ...item, robots: item.robots.filter(r => r.id !== action.robotId) });
        return done();
      default: throw new Error('Unknown workspace action');
    }
  }

  /**
   * Attaches only top-most folders. A path inside an attached folder is skipped. A folder holding
   * attached resources replaces them with `replace`, is skipped with `replace: false`, and is
   * otherwise returned as a conflict for the user to decide.
   */
  private attach(item: SavedWorkspace, picked: string[], replace?: boolean): WorkspaceResult {
    const own = this.dirOf(item.id);
    const clones = path.join(own, 'clones');
    let resources = [...item.resources];
    const conflicts: AttachConflict[] = [];
    const skipped: string[] = [];
    // Parents first, so a picked folder and a picked child of it keep only the parent.
    const paths = [...new Set(picked.map(clean))].sort((a, b) => a.length - b.length);
    for (const p of paths) {
      const stat = fs.statSync(p);
      if (!stat.isDirectory() && !stat.isFile()) throw new Error('Choose a file or folder.');
      if (resources.some(r => r.path === p)) continue;
      if (within(p, this.base) && !within(p, clones)) {
        skipped.push(`${path.basename(p)} is a JS Code workspace folder.`);
        continue;
      }
      const holder = resources.find(r => r.kind === 'folder' && within(p, r.path));
      if (holder) {
        skipped.push(`${path.basename(p)} is already inside ${path.basename(holder.path)}.`);
        continue;
      }
      const kind = stat.isDirectory() ? 'folder' : 'file';
      const inside = kind === 'folder' ? resources.filter(r => within(r.path, p)) : [];
      if (inside.length && replace !== true) {
        if (replace === undefined) conflicts.push({ path: p, replaces: inside.map(r => r.path) });
        continue;
      }
      resources = [...resources.filter(r => !inside.includes(r)), { path: p, kind }];
    }
    if (resources.length !== item.resources.length || resources.some((r, i) => r !== item.resources[i])) {
      this.save({ ...item, resources });
    }
    return {
      workspaces: this.list(),
      ...(conflicts.length ? { conflicts } : {}),
      ...(skipped.length ? { notice: skipped.join('\n') } : {}),
    };
  }

  pathChanged(oldPath: string, newPath?: string) {
    const from = clean(oldPath);
    for (const item of this.items.values()) {
      const resources = item.resources.flatMap(r =>
        within(r.path, from)
          ? newPath ? [{ ...r, path: clean(newPath) + r.path.slice(from.length) }] : []
          : [r]);
      if (resources.length !== item.resources.length || resources.some((r, i) => r.path !== item.resources[i].path)) {
        this.save({ ...item, resources: [...new Map(resources.map(r => [r.path, r])).values()] });
      }
    }
  }
}
