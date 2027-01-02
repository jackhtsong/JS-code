import type { AgentStep, TerminalSession } from '../../types';

/** A running subagent, and where the sidebar shows it. */
export interface SubagentDot {
  id: string;
  sessionId: string;
  name: string;
  step: AgentStep | null;
  path: string;
  color?: string;
  reportedPath?: boolean;
}

const isIn = (path: string, dir: string) => path === dir || path.startsWith(dir === '/' ? '/' : `${dir}/`);

/** `path` as an absolute one without `.` and `..`. Tools may be given relative paths. */
function resolvePath(path: string, cwd: string): string {
  const parts: string[] = [];
  for (const part of (path.startsWith('/') ? path : `${cwd}/${path}`).split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return `/${parts.join('/')}`;
}

/** A subagent is where it last touched something. Before that, or outside every root, it is with its agent. */
export function subagentDots(sessions: TerminalSession[], roots: string[]): SubagentDot[] {
  return sessions.flatMap((s) => {
    if (s.status !== 'running') return [];
    const running =
      s.viewMode === 'chat'
        ? s.chatTurn?.subagents
        : s.chatState?.idle
          ? []
          : s.chatState?.subagents;
    return (running ?? []).map(({ id, name, step, path }) => {
      const at = path ? resolvePath(path, s.cwd) : s.cwd;
      return {
        id: `${s.id}:${id}`,
        sessionId: s.id,
        name,
        step,
        path: roots.some((root) => isIn(at, root)) ? at : s.cwd,
        color: s.color,
        reportedPath: Boolean(path && roots.some(root => isIn(at, root))),
      };
    });
  });
}

/**
 * The dots on a folder's row: everything inside it that no row below shows.
 * Visible children include both files and directories.
 */
export function dotsOnRow(dots: SubagentDot[], folder: string, children: string[] | null): SubagentDot[] {
  return dots.filter((d) => isIn(d.path, folder) && !children?.some((sub) => isIn(d.path, sub)));
}

interface ActivityRow {
  path: string;
  depth: number;
  isDirectory: boolean;
  dots: SubagentDot[];
}

/** Only the branches leading to verified active files. The first row is the collapsed folder itself. */
export function collapsedActivity(folder: string, dots: SubagentDot[], files: ReadonlySet<string>): ActivityRow[] {
  const rows = new Map<string, ActivityRow>();
  const root = { path: folder, depth: 0, isDirectory: true, dots: [] as SubagentDot[] };
  rows.set(folder, root);
  for (const dot of dots) {
    if (!isIn(dot.path, folder)) continue;
    if (!files.has(dot.path)) {
      root.dots.push(dot);
      continue;
    }
    let parent = root;
    const parts = dot.path.slice(folder.length).split('/').filter(Boolean);
    for (const [index, part] of parts.entries()) {
      const path = parent.path === '/' ? '/' + part : parent.path + '/' + part;
      const isDirectory = index < parts.length - 1;
      const row = rows.get(path) ?? { path, depth: index + 1, isDirectory, dots: [] };
      if (!isDirectory) row.dots.push(dot);
      rows.set(path, row);
      parent = row;
    }
  }
  // Sorting by path segments keeps each directory next to its descendants.
  return [...rows.values()].sort((a, b) => {
    const left = a.path.split('/');
    const right = b.path.split('/');
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
    }
    return left.length - right.length;
  });
}
