export type CliKind = 'agy' | 'claude' | 'codex' | 'shell' | 'custom';
export type ChatCliKind = 'claude' | 'agy' | 'codex';
export type CliViewMode = 'terminal' | 'chat';

export interface DirEntry {
  name: string;
  path: string;
  isDirectory: boolean;
}

export interface DevServerCommandConfig {
  command: string;
  label?: string;
}

export type DevServerStatus = 'starting' | 'running' | 'exited';

export interface DevServerInfo {
  id: string;
  projectRoot: string;
  label: string;
  command: string;
  status: DevServerStatus;
  url: string | null;
  exitCode: number | null;
  startedAt: number;
}

export interface DevServerStartOptions {
  projectRoot: string;
  command: string;
  label?: string;
  autoOpen?: boolean;
}

export interface DevServerStartResult {
  ok: boolean;
  server?: DevServerInfo;
  alreadyRunning?: boolean;
  error?: string;
}

export interface RunningAgentSummary {
  id: string;
  label: string;
  cliKind: string;
  cwd: string;
  status: string;
  viewMode?: CliViewMode;
  state?: 'idle' | 'working' | 'feedback';
}

export type AgentRole = 'planner' | 'implementer' | 'reviewer' | 'tester' | 'security' | 'docs';

/** Which CLI and model does this kind of work. An empty model is the CLI's default. */
export interface AgentRoleConfig {
  cli: ChatCliKind;
  model: string;
}

export type AgentRoles = Record<AgentRole, AgentRoleConfig>;

/** An agent the overseer starts in its own chat pane. */
export interface OverseerSpawnRequest {
  agentId: string;
  cli: ChatCliKind;
  cwd: string;
  prompt: string;
  label: string;
  role?: AgentRole;
  model?: string;
  mode?: string;
}

/** One folder's part of a plan. */
export interface TeamAssignment {
  folder: string;
  /** The folder as seen from the agent that made the plan. */
  name: string;
  task: string;
  cli: ChatCliKind;
  /** No agent works in this folder yet. */
  isNew: boolean;
}

/** Work an agent wants to hand to agents of its subfolders, waiting for the user. */
export interface TeamPlan {
  agentId: string;
  assignments: TeamAssignment[];
}

/** How full an agent's context window is. */
export interface ContextUse {
  used: number;
  /** Missing until the CLI says how big the window is, which agy never does. */
  window?: number;
}

export interface AppSettings {
  pinnedRoots: string[];
  sidebarWidth: number;
  sidebarCollapsed?: boolean;
  showHiddenFiles: boolean;
  keybindings?: Record<string, string>;
  cliViewMode?: CliViewMode;
  optionAsMeta?: boolean;
  uiBgColor?: string;
  uiFrost?: number;
  chatFrost?: number;
  workspaceBgImage?: string;
  overseerName?: string;
  overseerIcon?: string;
  overseerCli?: ChatCliKind;
  devServerCommands?: Record<string, DevServerCommandConfig>;
  agentRoles?: AgentRoles;
  sidePanelWidth?: number;
  /** IDs of pinned workspaces currently collapsed in the sidebar. */
  collapsedWorkspaces?: string[];
}

export type DropZone = 'left' | 'right' | 'top' | 'bottom' | 'center';

export interface WorkspaceTab {
  id: string;
  title: string;
  layoutOverride?: 'horizontal' | 'vertical';
  /** With three panes in the 2x2 grid: which side the big (1x2 or 2x1) pane sits on. */
  bigSlot?: 'left' | 'right' | 'top' | 'bottom';
}

export interface PermittedContextItem {
  path: string;
  isDirectory: boolean;
}

export interface PtyAccessEvent {
  id: string;
  status: 'granted' | 'declined';
  path?: string;
  run?: number;
}

export interface ActiveTerminalScope {
  sessionId: string;
  cliKind: CliKind;
  label: string;
  cwd: string;
  accent: string;
  permittedPaths: PermittedContextItem[];
  /** Why items can't be removed right now, or null if they can. */
  removeBlocker: string | null;
  /** Why folders can't be added right now, or null if they can. */
  addBlocker: string | null;
}

/** A tool an agent started, and the file, command or search it was given. */
export interface AgentStep {
  tool: string;
  detail: string;
}

export interface Subagent {
  id: string;
  name: string;
  step: AgentStep | null;
  /** The last file or folder it was given. */
  path?: string;
}

export interface ChatTurn {
  replying: boolean;
  /** Waits for the user to allow something. */
  asking?: boolean;
  task: string | null;
  step: AgentStep | null;
  /** The ones that are running. */
  subagents?: Subagent[];
}

export interface TerminalSession {
  kind: 'terminal';
  id: string;
  tabId: string;
  label: string;
  cwd: string;
  cliKind: CliKind;
  command: string;
  permittedPaths: PermittedContextItem[];
  /** Added in the sidebar, but not yet accessible: waiting for the CLI's answer, or for a restart (codex). */
  requestedContext?: PermittedContextItem[];
  contextNeedsRestart?: boolean;
  /** Agent CLIs only: unset until the CLI first reports. `askingSince` is null without an open question. */
  chatState?: {
    idle: boolean;
    resumable: boolean;
    askingSince: number | null;
    task: string | null;
    step: AgentStep | null;
    subagents: Subagent[];
  };
  /** Chat mode only: the last message, and whether its reply is still running. */
  chatTurn?: ChatTurn;
  /** Chat mode only: a plan of this agent that waits for the user. */
  teamPlan?: TeamPlan;
  /** Agent CLIs only: tells this agent and its subagents apart from others in the sidebar. */
  color?: string;
  status: 'running' | 'exited';
  exitCode?: number;
  minimized: boolean;
  createdAt: number;
  restartCount: number;
  viewMode: CliViewMode;
  model?: string;
  effort?: string;
  mode?: string;
  /** Chat mode: a message to send as soon as the pane is there. */
  initialPrompt?: string;
  /** The workspace this agent was started from. */
  workspaceId?: string;
  /** Workspace Robot chat: behaves like the Overseer, started in its workspace folder. */
  robotId?: string;
  isOverseer?: boolean;
}

/** A command the picker offers. `insert` goes in the message. */
export interface SlashCommand {
  name: string;
  description: string;
  insert: string;
}

export interface CliModelOption {
  id: string;
  label: string;
}

export interface CliModelCatalog {
  models: CliModelOption[];
  efforts: CliModelOption[];
  modes: CliModelOption[];
  defaultModel?: string;
  defaultEffort?: string;
  defaultMode?: string;
}

export interface ChatSendOptions {
  id: string;
  cliKind: ChatCliKind;
  cwd: string;
  prompt: string;
  model?: string;
  effort?: string;
  mode?: string;
  extraDirs?: string[];
  systemPrompt?: string;
  isOverseer?: boolean;
  /** Identifies the turn; its events carry the same number. */
  turn: number;
}

export interface ChatHistoryToolCall {
  toolId: string;
  name: string;
  inputSummary: string;
  done: boolean;
  ok?: boolean;
  outputSummary?: string;
}

export interface ChatHistoryMessage {
  id: string;
  role: 'user' | 'assistant' | 'error';
  text: string;
  thinking?: string;
  tools?: ChatHistoryToolCall[];
}

/** An agent in chat mode waits for the user to allow something. */
export interface PermissionRequest {
  requestId: string;
  title: string;
  detail: string;
  canRemember?: boolean;
}

/** `chat` also allows the same action for the rest of the pane's conversation. */
export type PermissionAnswer = 'allow' | 'chat' | 'deny';

export type ChatEvent =
  | { id: string; type: 'session'; sessionId: string }
  | { id: string; type: 'assistant_delta'; text: string }
  | { id: string; type: 'thinking_delta'; text: string }
  | {
      id: string;
      type: 'tool_use';
      toolId: string;
      name: string;
      inputSummary: string;
      /** The call that started the subagent which makes this one. */
      parentToolId?: string;
      /** Subagents only: the file or folder it was given. */
      path?: string;
    }
  | { id: string; type: 'tool_result'; toolId: string; ok: boolean; outputSummary: string; path?: string }
  /** A subagent that outlives the call that started it, and its end. */
  | { id: string; type: 'background_task'; toolId: string; running: boolean; path?: string }
  | ({ id: string; type: 'context' } & ContextUse)
  | ({ id: string; type: 'permission_request' } & PermissionRequest)
  /** It was answered, or the CLI no longer asks. */
  | { id: string; type: 'permission_resolved'; requestId: string }
  | { id: string; type: 'turn_done' }
  | { id: string; type: 'error'; message: string }
  | { id: string; type: 'exit'; exitCode: number };

export type ChatTurnEvent = ChatEvent & { turn: number };

export interface EditorSession {
  kind: 'editor';
  id: string;
  tabId: string;
  label: string;
  filePath: string;
  dirty: boolean;
  minimized: boolean;
  createdAt: number;
  targetLine?: number;
  targetColumn?: number;
  jumpSeq?: number;
}

export interface DiffSession {
  kind: 'diff';
  id: string;
  tabId: string;
  label: string;
  repoRoot: string;
  relPath: string;
  absPath: string;
  status: 'M' | 'A' | 'D' | 'R' | '?';
  minimized: boolean;
  createdAt: number;
}

export interface GraphSession {
  kind: 'graph';
  id: string;
  tabId: string;
  label: string;
  rootDir: string;
  minimized: boolean;
  createdAt: number;
}

export interface ImageSession {
  kind: 'image';
  id: string;
  tabId: string;
  label: string;
  /** What the arrow keys step through. Never empty. */
  paths: string[];
  index: number;
  minimized: boolean;
  createdAt: number;
}

export type ImageResult = { ok: true; mime: string; data: Uint8Array } | { ok: false; error: string };

/** An image an agent opened. `id` is the agent's pane. */
export interface AgentImage {
  id: string;
  path: string;
}

export type WorkspacePane =
  | TerminalSession
  | EditorSession
  | DiffSession
  | GraphSession
  | ImageSession;

export interface GitChangedFile {
  relPath: string;
  absPath: string;
  status: 'M' | 'A' | 'D' | 'R' | '?';
  staged: boolean;
  added: number;
  deleted: number;
}

export type CloneResult = { ok: true; path: string; name: string } | { ok: false; error: string };

export interface GitChangesPayload {
  ok: boolean;
  repoRoot?: string;
  branch?: string;
  error?: string;
  files: GitChangedFile[];
}

export interface GitFileDiffPayload {
  ok: boolean;
  diff: string;
  error?: string;
}

export interface CliPresetMeta {
  kind: CliKind;
  name: string;
  command: string;
  accent: string;
  subtleBg: string;
}

export const CLI_PRESETS: Record<CliKind, CliPresetMeta> = {
  agy: {
    kind: 'agy',
    name: 'agy',
    command: 'agy',
    accent: '#4b9bfe',
    subtleBg: 'rgba(75, 155, 254, 0.16)',
  },
  claude: {
    kind: 'claude',
    name: 'claude',
    // In auto mode, shell commands can read folders that were never added. This mode edits files in the
    // added folders without asking, and stops at their edge.
    command: 'claude --permission-mode acceptEdits',
    accent: '#e28b6a',
    subtleBg: 'rgba(226, 139, 106, 0.16)',
  },
  codex: {
    kind: 'codex',
    name: 'codex',
    command: 'codex',
    accent: '#ffffff',
    subtleBg: 'rgba(255, 255, 255, 0.1)',
  },
  shell: {
    kind: 'shell',
    name: 'zsh',
    command: '',
    accent: '#e4e4e7',
    subtleBg: 'rgba(228, 228, 231, 0.12)',
  },
  custom: {
    kind: 'custom',
    name: 'cmd',
    command: '',
    accent: '#c8a2ff',
    subtleBg: 'rgba(200, 162, 255, 0.14)',
  },
};

export interface GhRepoInfo {
  nameWithOwner: string;
  url: string;
  defaultBranch: string;
  currentBranch: string;
}

export interface GhPullRequest {
  number: number;
  title: string;
  state: string;
  isDraft: boolean;
  headRefName: string;
  url: string;
  updatedAt: string;
  author?: { login: string };
  checkStatus: 'success' | 'failure' | 'pending' | 'none';
}

export interface GhIssue {
  number: number;
  title: string;
  state: string;
  url: string;
  updatedAt: string;
  author?: { login: string };
  labels: { name: string; color: string }[];
}

export interface GhWorkflowRun {
  databaseId: number;
  displayTitle: string;
  name: string;
  status: string;
  conclusion: string | null;
  headBranch: string;
  event: string;
  createdAt: string;
  url: string;
}

export interface GhRepoPayload {
  ok: boolean;
  error?: string;
  repo?: GhRepoInfo;
  prs: GhPullRequest[];
  issues: GhIssue[];
  runs: GhWorkflowRun[];
  prsError?: string;
  issuesError?: string;
  runsError?: string;
}

export type AgentTarget = 'agy' | 'claude' | 'codex';
export type LinkStatus = 'linked' | 'unlinked' | 'conflict';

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
  source?: string;
  local: boolean;
  rootDir: string;
  skills: PluginSkill[];
}

export interface PluginsPayload {
  rootDir: string;
  plugins: PluginItem[];
}

export interface CliUsageGroup {
  name: string;
  pct5h: number | null;
  resets5h: string | null;
  pctWk: number | null;
  resetsWk: string | null;
}

export interface CliUsageSummary {
  kind: 'agy' | 'claude' | 'codex';
  /** Null when the CLI's usage could not be looked up. */
  pct5h: number | null;
  pctWk: number | null;
  resets5h?: string | null;
  resetsWk?: string | null;
  meta?: string;
  groups?: CliUsageGroup[];
  /** The percentages are guesses from token counts, not reported by the CLI. */
  estimated5h?: boolean;
  estimatedWk?: boolean;
  primaryText: string;
  detailTooltip: string;
  active: boolean;
}

export interface UsagePayload {
  updatedAt: number;
  items: CliUsageSummary[];
}

export type AuditLinterTool = 'eslint' | 'biome' | 'tsc' | 'ruff';
export type AuditCoverageTool = 'vitest' | 'jest' | 'pytest' | 'existing';

export interface AuditRunOptions {
  cwd: string;
  baseRef?: string;
  runTests?: boolean;
  runLinters?: boolean;
}

export interface AuditToolDetection {
  ok: boolean;
  repoRoot?: string;
  branch?: string;
  linters: AuditLinterTool[];
  coverageTools: AuditCoverageTool[];
  existingCoverageFiles: string[];
  error?: string;
}

export interface AuditDiagnostic {
  tool: AuditLinterTool;
  filePath: string;
  relPath: string;
  line: number;
  column: number;
  severity: 'error' | 'warning';
  rule?: string;
  message: string;
  inDiff: boolean;
}

export interface AuditFileCoverage {
  filePath: string;
  relPath: string;
  linesTotal: number;
  linesCovered: number;
  pct: number;
  diffLinesTotal: number;
  diffLinesCovered: number;
  diffPct: number | null;
  uncoveredRanges: Array<[number, number]>;
}

export interface AuditReport {
  ok: boolean;
  repoRoot: string;
  branch: string;
  ranAt: number;
  durationMs: number;
  status: 'ready' | 'warnings' | 'blocked';
  tests: {
    ran: boolean;
    passed?: number;
    failed?: number;
    exitCode?: number;
    error?: string;
  };
  summary: {
    errors: number;
    warnings: number;
    overallCoveragePct: number | null;
    diffCoveragePct: number | null;
  };
  diagnostics: AuditDiagnostic[];
  coverage: AuditFileCoverage[];
  changedFiles: string[];
  error?: string;
}

export interface AuditProgressEvent {
  repoRoot: string;
  stage: 'git' | 'linters' | 'tests' | 'coverage' | 'done';
  message: string;
}

export type GraphLanguage =
  | 'typescript'
  | 'javascript'
  | 'python'
  | 'go'
  | 'rust'
  | 'java'
  | 'kotlin'
  | 'ruby'
  | 'php'
  | 'csharp'
  | 'swift'
  | 'c';

export type GraphSymbolKind =
  | 'function'
  | 'class'
  | 'method'
  | 'component'
  | 'hook'
  | 'variable'
  | 'type'
  | 'route'
  | 'ipc';

export type GraphEdgeKind = 'call' | 'ipc' | 'http' | 'import';

export interface GraphSymbol {
  id: string;
  fileId: string;
  name: string;
  kind: GraphSymbolKind;
  exported: boolean;
  line: number;
  column: number;
  signature?: string;
}

export interface GraphFileNode {
  /** Path relative to the graph's root, always with '/'. */
  id: string;
  absPath: string;
  relPath: string;
  dir: string;
  name: string;
  ext: string;
  language: GraphLanguage;
  loc: number;
  gitStatus?: GitChangedFile['status'];
  isEntryPoint: boolean;
  isUnused: boolean;
  symbols: GraphSymbol[];
}

export interface GraphCallSite {
  line: number;
  column: number;
  snippet?: string;
}

export interface GraphEdge {
  id: string;
  sourceFileId: string;
  targetFileId: string;
  sourceSymbolId?: string;
  targetSymbolId?: string;
  kind: GraphEdgeKind;
  label?: string;
  isCycle: boolean;
  weight: number;
  /** Places in the source file. */
  callSites: GraphCallSite[];
}

export interface GraphStats {
  /** Source files found, including any past the cap. */
  totalFiles: number;
  /** Files whose text could not be read, usually for lack of permission. They keep an empty card. */
  unreadable: number;
  symbols: number;
  edges: number;
  pythonParser?: 'ast' | 'fallback';
}

export interface RepoGraph {
  rootDir: string;
  builtAt: number;
  durationMs: number;
  truncated: boolean;
  /** The root is a folder inside a larger repo, whose other files were not scanned. */
  isInsideRepo: boolean;
  files: GraphFileNode[];
  edges: GraphEdge[];
  cycles: string[][];
  stats: GraphStats;
}

export interface GraphBuildOptions {
  rootDir: string;
  maxFiles?: number;
}

export type GraphBuildResult =
  | { ok: true; graph: RepoGraph }
  | { ok: false; cancelled: boolean; error: string };

export interface CachedGraph {
  graph: RepoGraph;
  stale: boolean;
}

export interface GraphProgressEvent {
  rootDir: string;
  stage: 'discover' | 'typescript' | 'python' | 'other' | 'assemble';
  message: string;
}

import type { AttachConflict, Robot, WorkspaceAction, WorkspaceInfo, WorkspaceResult } from '../electron/workspaces';
export type { AttachConflict, Robot, WorkspaceAction, WorkspaceInfo, WorkspaceResult };

export interface JsCodeApi {
  updateWorkspaces: (action: WorkspaceAction) => Promise<WorkspaceResult>;
  platform: string;
  backdrop: 'vibrancy' | 'acrylic' | 'solid';
  onWindowFullscreen: (callback: (isFullscreen: boolean) => void) => () => void;
  getSettings: () => Promise<AppSettings>;
  saveSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  pickWallpaper: () => Promise<string | null>;
  clearWallpaper: () => Promise<void>;
  pickOverseerIcon: () => Promise<AppSettings | null>;
  clearOverseerIcon: () => Promise<AppSettings>;
  onSettingsUpdated: (callback: (settings: AppSettings) => void) => () => void;
  pickDirectory: () => Promise<string | null>;
  readDir: (dirPath: string, showHidden?: boolean) => Promise<DirEntry[]>;
  createDir: (parentPath: string, folderName: string) => Promise<{ path: string; name: string }>;
  createFile: (parentPath: string, fileName: string) => Promise<{ path: string; name: string }>;
  renamePath: (oldPath: string, newName: string) => Promise<{ path: string; name: string }>;
  trashPath: (targetPath: string) => Promise<void>;
  openFileExternal: (filePath: string) => Promise<string>;
  readFile: (filePath: string) => Promise<{ ok: boolean; content?: string; error?: string }>;
  readImage: (filePath: string) => Promise<ImageResult>;
  onAgentImage: (callback: (image: AgentImage) => void) => () => void;
  writeFile: (filePath: string, content: string) => Promise<{ ok: boolean; error?: string }>;
  openUrlExternal: (url: string) => Promise<void>;
  fetchGitHub: (cwd: string) => Promise<GhRepoPayload>;
  /** An empty `folderName` uses the repo's name. */
  cloneRepo: (opts: { url: string; parentDir: string; folderName: string }) => Promise<CloneResult>;
  cancelClone: () => Promise<void>;
  getGitChanges: (cwd: string) => Promise<GitChangesPayload>;
  getGitFileDiff: (opts: {
    repoRoot: string;
    relPath: string;
    status: string;
  }) => Promise<GitFileDiffPayload>;
  watchGitRoots: (roots: string[]) => Promise<void>;
  onGitChanged: (callback: () => void) => () => void;
  getCliUsage: (force?: boolean) => Promise<UsagePayload>;
  listPlugins: () => Promise<PluginsPayload>;
  installPlugin: (url: string) => Promise<PluginsPayload>;
  updatePlugin: (id: string) => Promise<PluginsPayload>;
  removePlugin: (id: string) => Promise<PluginsPayload>;
  syncAllPlugins: () => Promise<PluginsPayload>;
  setPluginTarget: (id: string, target: AgentTarget, enabled: boolean) => Promise<PluginsPayload>;
  togglePluginSkill: (id: string, slug: string, target: AgentTarget) => Promise<PluginsPayload>;
  createLocalSkill: (opts: { name: string; description: string }) => Promise<{
    payload: PluginsPayload;
    skillMdPath: string;
  }>;
  deleteLocalSkill: (slug: string) => Promise<PluginsPayload>;
  revealInFinder: (targetPath: string) => Promise<void>;
  copyToClipboard: (text: string) => Promise<void>;
  readFromClipboard: () => Promise<string>;
  readClipboardFiles: () => Promise<string[]>;
  saveClipboardImage: () => Promise<string | null>;
  saveDroppedImage: (name: string, data: Uint8Array) => Promise<string>;
  getPathForFile: (file: File) => string;
  getHomeDir: () => Promise<string>;
  createPty: (opts: {
    id: string;
    cwd: string;
    command?: string;
    /** Agent CLIs: how to track state and (for claude/agy) reopen a chat on restart. */
    chat?: { cli: ChatCliKind; resumeCommand: string };
    run?: number;
    cols?: number;
    rows?: number;
  }) => Promise<{ ok: boolean; error?: string }>;
  writePty: (id: string, data: string) => void;
  resizePty: (id: string, cols: number, rows: number) => void;
  /** `keepChat`: the pane goes on in chat mode, so keep its conversation. */
  killPty: (id: string, keepChat?: boolean) => Promise<void>;
  onPtyData: (callback: (payload: { id: string; data: string }) => void) => () => void;
  onPtyExit: (
    callback: (payload: { id: string; exitCode: number; signal?: number; run?: number }) => void
  ) => () => void;
  /** Agent terminals: what the CLI is doing, and whether a restart keeps its chat. */
  onPtyChatState: (
    callback: (payload: {
      id: string;
      run?: number;
      idle: boolean;
      resumable: boolean;
      asking: boolean;
      task: string | null;
      step: AgentStep | null;
      subagents: Subagent[];
    }) => void
  ) => () => void;
  onPtyAccess: (callback: (payload: PtyAccessEvent) => void) => () => void;
  sendChat: (opts: ChatSendOptions) => Promise<{ ok: boolean; error?: string }>;
  abortChat: (id: string) => Promise<void>;
  answerChatPermission: (id: string, requestId: string, answer: PermissionAnswer) => Promise<void>;
  killChat: (id: string) => Promise<void>;
  getChatModels: (cliKind: ChatCliKind) => Promise<CliModelCatalog>;
  getChatHistory: (opts: { id: string; cliKind: ChatCliKind; cwd: string }) => Promise<ChatHistoryMessage[]>;
  getChatCommands: (cliKind: ChatCliKind, cwd: string) => Promise<SlashCommand[]>;
  onChatEvent: (callback: (event: ChatTurnEvent) => void) => () => void;
  detectAudit?: (cwd: string) => Promise<AuditToolDetection>;
  runAudit?: (opts: AuditRunOptions) => Promise<AuditReport>;
  cancelAudit?: (repoRoot: string) => Promise<void>;
  getCachedAudit?: (cwd: string) => Promise<AuditReport | null>;
  onAuditProgress?: (callback: (payload: AuditProgressEvent) => void) => () => void;
  buildGraph?: (opts: GraphBuildOptions) => Promise<GraphBuildResult>;
  cancelGraph?: (rootDir: string) => Promise<void>;
  getCachedGraph?: (rootDir: string) => Promise<CachedGraph | null>;
  onGraphProgress?: (callback: (payload: GraphProgressEvent) => void) => () => void;
  listDevServers: () => Promise<DevServerInfo[]>;
  startDevServer: (opts: DevServerStartOptions) => Promise<DevServerStartResult>;
  stopDevServer: (id: string) => Promise<boolean>;
  removeDevServer: (id: string) => Promise<boolean>;
  restartDevServer: (
    id: string
  ) => Promise<{ ok: boolean; server?: DevServerInfo; error?: string }>;
  getDevServerLogs: (id: string, lines?: number) => Promise<string>;
  openDevServerUrl: (url: string) => Promise<{ ok: boolean; error?: string }>;
  onDevServersUpdate: (callback: (servers: DevServerInfo[]) => void) => () => void;
  onDevServerLog: (callback: (payload: { id: string; chunk: string }) => void) => () => void;
  syncOverseerAgents: (agents: RunningAgentSummary[]) => void;
  onOverseerSpawn: (callback: (payload: OverseerSpawnRequest) => void) => () => void;
  onOverseerPrompt: (callback: (payload: { agentId: string; text: string }) => void) => () => void;
  onOverseerClose: (callback: (payload: { agentId: string }) => void) => () => void;
  /** Every plan that waits for the user, whenever that changes. */
  onTeamPlans: (callback: (plans: TeamPlan[]) => void) => () => void;
  answerTeamPlan: (agentId: string, approved: boolean) => Promise<void>;
}

declare global {
  interface Window {
    jscode: JsCodeApi;
  }
}
