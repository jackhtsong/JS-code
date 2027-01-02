import type { CliKind, TerminalSession, WorkspacePane, WorkspaceTab } from '../../types';

export interface AgentLaunchRequest {
  /** The folder or file the agent starts on. */
  scope: string;
  cliKind: CliKind;
  /** Start another session even if one is open on this scope. */
  fresh?: boolean;
}

export type AgentLaunchPlan =
  | { kind: 'focus'; paneId: string }
  | { kind: 'tab'; tabId: string; rename: boolean }
  | { kind: 'new_tab' };

const isAgent = (cliKind: CliKind) => cliKind === 'claude' || cliKind === 'agy' || cliKind === 'codex';

/** The innermost of `projects` that holds `path`, or `path` itself when none does. */
export function projectOf(path: string, projects: string[]): string {
  const holds = (dir: string) =>
    path === dir || (path.startsWith(dir) && (/[\\/]$/.test(dir) || /[\\/]/.test(path[dir.length])));
  return projects.filter(holds).sort((a, b) => b.length - a.length)[0] ?? path;
}

/** The running agents, oldest first. An overlord's children are its own. */
function openAgents(panes: WorkspacePane[]): TerminalSession[] {
  return panes
    .filter(
      (p): p is TerminalSession =>
        p.kind === 'terminal' &&
        isAgent(p.cliKind) &&
        p.status === 'running' &&
        p.lineage.kind !== 'spawned'
    )
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** The agents open on exactly this folder or file. */
export function agentsOnScope(panes: WorkspacePane[], scope: string): TerminalSession[] {
  return openAgents(panes).filter((p) => p.permittedPaths[0]?.path === scope);
}

/** The agents open anywhere in the project of `scope`. They share a tab. */
export function agentsInProject(panes: WorkspacePane[], scope: string, projects: string[]): TerminalSession[] {
  const project = projectOf(scope, projects);
  return openAgents(panes).filter((p) => {
    const home = p.permittedPaths[0]?.path;
    return home !== undefined && projectOf(home, projects) === project;
  });
}

/**
 * Where an agent goes: each project has one tab, and each scope one session per CLI unless asked for more.
 * The overseer's agents have a role, so they don't stand in for a session the user asks for.
 */
export function planAgentLaunch(
  panes: WorkspacePane[],
  tabs: WorkspaceTab[],
  activeTabId: string,
  /** The pinned roots and attached folders. */
  projects: string[],
  { scope, cliKind, fresh }: AgentLaunchRequest
): AgentLaunchPlan {
  const open = agentsOnScope(panes, scope);
  const prefer = (list: TerminalSession[]) => list.find((p) => p.tabId === activeTabId) ?? list.at(-1);
  const same = fresh
    ? undefined
    : prefer(open.filter((p) => p.cliKind === cliKind && p.lineage.kind !== 'overseer'));
  if (same) return { kind: 'focus', paneId: same.id };
  const neighbor = prefer(open) ?? prefer(agentsInProject(panes, scope, projects));
  if (neighbor) return { kind: 'tab', tabId: neighbor.tabId, rename: false };
  // An empty tab is there to be filled. Keep a name the user gave it.
  const active = tabs.find((t) => t.id === activeTabId);
  if (active && !panes.some((p) => p.tabId === activeTabId)) {
    return { kind: 'tab', tabId: activeTabId, rename: /^Tab \d+$/.test(active.title) };
  }
  return { kind: 'new_tab' };
}
