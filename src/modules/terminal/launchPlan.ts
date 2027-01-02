import type { CliKind, TerminalSession, WorkspacePane, WorkspaceTab } from '../../types';

export interface AgentLaunchRequest {
  /** The folder or file the agent starts on. */
  scope: string;
  cliKind: CliKind;
  /** The workspace the agent was started from, when launched from a workspace. */
  workspaceId?: string;
}

export type AgentLaunchPlan = { kind: 'tab'; tabId: string; rename: boolean } | { kind: 'new_tab' };

/** A folder and the workspace or project root it belongs to. */
export interface ProjectFolder {
  path: string;
  root: string;
}

const isAgent = (cliKind: CliKind) => cliKind === 'claude' || cliKind === 'agy' || cliKind === 'codex';

/** The innermost of `projects` that holds `path`. */
function folderOf(path: string, projects: ProjectFolder[]): ProjectFolder | undefined {
  const holds = ({ path: dir }: ProjectFolder) =>
    path === dir || (path.startsWith(dir) && (/[\\/]$/.test(dir) || /[\\/]/.test(path[dir.length])));
  return projects.filter(holds).sort((a, b) => b.path.length - a.path.length)[0];
}

/** The pinned root or workspace that `path` belongs to, or `path` itself when there is none. */
export function projectOf(path: string, projects: ProjectFolder[]): string {
  return folderOf(path, projects)?.root ?? path;
}

/** The running agents, oldest first. */
function openAgents(panes: WorkspacePane[]): TerminalSession[] {
  return panes
    .filter(
      (p): p is TerminalSession =>
        p.kind === 'terminal' &&
        isAgent(p.cliKind) &&
        p.status === 'running'
    )
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** The project or workspace identity of a pane, if it has one. */
function ownerOf(pane: WorkspacePane, projects: ProjectFolder[]): string | undefined {
  if (pane.kind === 'terminal' && pane.workspaceId) return pane.workspaceId;
  const home = homeOf(pane);
  return home !== undefined ? projectOf(home, projects) : undefined;
}

/** The agents open anywhere in the workspace or project of `scope`, oldest first. */
export function agentsInProject(
  panes: WorkspacePane[],
  scope: string,
  projects: ProjectFolder[],
  workspaceId?: string
): TerminalSession[] {
  const project = workspaceId ?? projectOf(scope, projects);
  return openAgents(panes).filter((p) => {
    const owner = ownerOf(p, projects);
    return owner !== undefined && owner === project;
  });
}

/** The folder or file a pane is about. */
function homeOf(pane: WorkspacePane): string | undefined {
  switch (pane.kind) {
    case 'terminal':
      return pane.permittedPaths[0]?.path;
    case 'editor':
      return pane.filePath;
    case 'diff':
      return pane.repoRoot;
    case 'graph':
      return pane.rootDir;
    case 'image':
      return pane.paths[0];
  }
}

/**
 * The tab a new agent goes to. It stays in the active tab unless another workspace/project uses that one.
 * Then it joins its own workspace's agents, or gets a new tab.
 */
export function planAgentLaunch(
  panes: WorkspacePane[],
  tabs: WorkspaceTab[],
  activeTabId: string,
  projects: ProjectFolder[],
  { scope, workspaceId }: AgentLaunchRequest
): AgentLaunchPlan {
  const project = workspaceId ?? projectOf(scope, projects);
  const active = tabs.find((t) => t.id === activeTabId);
  const inActive = panes.filter((p) => p.tabId === activeTabId);
  const isForeign = (p: WorkspacePane) => {
    const owner = ownerOf(p, projects);
    if (owner === undefined || owner === project) return false;
    // A file from outside every workspace/project, such as a screenshot, doesn't claim the tab.
    const home = homeOf(p);
    return p.kind === 'terminal' || (home !== undefined && folderOf(home, projects) !== undefined);
  };
  const agents = agentsInProject(panes, scope, projects, workspaceId);
  if (active && (agents.some((p) => p.tabId === activeTabId) || !inActive.some(isForeign))) {
    // An empty tab is there to be filled. Keep a name the user gave it.
    const rename = inActive.length === 0 && /^Tab \d+$/.test(active.title);
    return { kind: 'tab', tabId: activeTabId, rename };
  }
  const neighbor = agents.at(-1);
  return neighbor ? { kind: 'tab', tabId: neighbor.tabId, rename: false } : { kind: 'new_tab' };
}
