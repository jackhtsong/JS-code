import { X } from 'lucide-react';
import type { FeatureModule } from '../../core';
import {
  CLI_PRESETS,
  type ChatTurn,
  type CliViewMode,
  type PermittedContextItem,
  type CliKind,
  type TerminalSession,
  type WorkspacePane,
} from '../../types';
import { CliIcon } from '../../components/CliIcons';
import { basename, dirname, trimTrailingSep } from '../../paths';
import { makeWorkspaceId, type WorkspaceController } from '../workspace';
import { TerminalPane } from './TerminalPane';
import { ChatPane } from '../chat';
import { nextAgentColor } from '../agents/agentColors';
import { clearCachedChat } from '../chat/chatStore';
import { planAgentLaunch, projectOf, type AgentLaunchRequest, type ProjectFolder } from './launchPlan';

export { TerminalPane } from './TerminalPane';
export { CustomCmdModal } from './CustomCmdModal';
export { NewFolderModal } from './NewFolderModal';

export interface LaunchTerminalPayload {
  cwd: string;
  cliKind: CliKind;
  id?: string;
  background?: boolean;
  customCommand?: string;
  customLabel?: string;
  targetTabId?: string;
  initialFile?: string;
  /** Overrides the user's default. */
  viewMode?: CliViewMode;
  model?: string;
  mode?: string;
  /** Sent as the first message. Chat mode only. */
  initialPrompt?: string;
  /** The workspace this agent was started from. */
  workspaceId?: string;
  /** Workspace Robot chat: behaves like the Overseer, started in its workspace folder. */
  robotId?: string;
  isOverseer?: boolean;
}

export interface LaunchAgentPayload extends Omit<AgentLaunchRequest, 'scope'> {
  path: string;
  isFile?: boolean;
  label?: string;
  id?: string;
  robotId?: string;
  isOverseer?: boolean;
  viewMode?: CliViewMode;
}

export interface AddContextPathPayload {
  sessionId: string;
  targetPath: string;
  isDirectory: boolean;
}

export interface RemoveContextPathPayload {
  sessionId: string;
  targetPath: string;
}

export interface TerminalModuleOptions {
  onLastCliKindChange?: (cliKind: CliKind) => void;
  getDefaultViewMode?: () => CliViewMode;
  getOptionAsMeta?: () => boolean;
  /** The attached folders of pinned workspaces. */
  getProjects?: () => ProjectFolder[];
  /** Human-readable name for a workspace ID (used as tab title). */
  getWorkspaceName?: (id: string) => string | undefined;
}

function normalizePath(p: string): string {
  return trimTrailingSep(p) || p;
}

function isInsideDir(target: string, dir: string): boolean {
  return target === dir || target.startsWith(dir === '/' ? '/' : `${dir}/`);
}

/** The folder a context item gives access to. */
function contextDir(item: PermittedContextItem): string {
  return normalizePath(item.isDirectory ? item.path : dirname(item.path));
}

function withPermitted(p: TerminalSession, items: PermittedContextItem[]): PermittedContextItem[] {
  const next = [...p.permittedPaths];
  for (const item of items) {
    if (!next.some((x) => x.path === item.path)) next.push(item);
  }
  return next;
}

/** Apply a CLI's confirmation that `grantedPath` is accessible. */
function grantAccess(p: TerminalSession, grantedPath: string): TerminalSession {
  const path = normalizePath(grantedPath);
  const requested = p.requestedContext ?? [];
  // CLIs may print the resolved path, e.g. /private/tmp/x for /tmp/x.
  const isGranted = (item: PermittedContextItem) =>
    contextDir(item) === path || `/private${contextDir(item)}` === path;
  const granted = requested.filter(isGranted);
  return {
    ...p,
    requestedContext: requested.filter((item) => !isGranted(item)),
    permittedPaths: withPermitted(p, granted.length > 0 ? granted : [{ path, isDirectory: true }]),
  };
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
let addDirQueue: Promise<void> = Promise.resolve();

/** Type `/add-dir` into a running claude or agy, one command at a time so quick clicks can't merge. */
function sendAddDir(write: (data: string) => void, cliKind: CliKind, dir: string): void {
  // Claude needs quotes around spaces; agy takes the rest of the line and rejects quotes.
  const quoted = cliKind === 'claude' && /\s/.test(dir);
  const command = `/add-dir ${quoted ? `"${dir.replace(/"/g, '\\"')}"` : dir}`;
  addDirQueue = addDirQueue.then(async () => {
    write(command);
    // A separate, delayed Enter: Claude treats one burst as a paste and never submits it.
    await pause(150);
    write('\r');
    await pause(150);
  });
}

/** Why nothing can be removed from this terminal's context right now, or null if it can. */
export function removeContextBlocker(p: TerminalSession): string | null {
  if (p.permittedPaths.length <= 1) return 'At least 1 folder or file must stay active';
  // Removing restarts the CLI, which would stop its work. An agy that never reports its state gets
  // the manual restart banner instead.
  // Chat mode starts the CLI anew for each message, so a change simply applies to the next one.
  const tracked =
    p.viewMode !== 'chat' && (p.cliKind === 'claude' || (p.cliKind === 'agy' && p.chatState));
  if (tracked && p.status === 'running' && !p.chatState?.idle) {
    return `${p.cliKind === 'claude' ? 'Claude' : 'agy'} is busy. You can remove this when it finishes`;
  }
  return null;
}

/** Why no folder can be added to this terminal right now, or null if one can. */
export function addContextBlocker(p: TerminalSession): string | null {
  if (p.viewMode === 'chat' || p.status !== 'running' || !p.chatState) return null;
  const name = p.cliKind === 'claude' ? 'Claude' : 'agy';
  // An /add-dir typed while the CLI has a question open is lost, or stacks a second question on it.
  const waiting = p.requestedContext?.[0];
  if (waiting) {
    return p.cliKind === 'claude'
      ? `Answer Claude's question about "${basename(waiting.path)}" first`
      : `agy is still adding "${basename(waiting.path)}"`;
  }
  return p.chatState.askingSince !== null ? `Answer ${name}'s question first` : null;
}

function supportsAddDirCli(cliKind: CliKind): boolean {
  return cliKind === 'agy' || cliKind === 'claude' || cliKind === 'codex';
}

export function createTerminalModule(
  ws: WorkspaceController<WorkspacePane>,
  options: TerminalModuleOptions = {}
): FeatureModule {
  let lastColor: string | undefined;

  const restartTerminal = (id: string, focus = true) => {
    ws.setPanes((prev) =>
      prev.map((p) =>
        p.kind === 'terminal' && p.id === id
          ? {
              ...p,
              status: 'running',
              exitCode: undefined,
              requestedContext: undefined,
              // Codex gets its added folders as launch flags, so they apply from this start.
              permittedPaths:
                p.cliKind === 'codex'
                  ? withPermitted(p, p.requestedContext ?? [])
                  : p.permittedPaths,
              contextNeedsRestart: false,
              chatState: undefined,
              restartCount: p.restartCount + 1,
            }
          : p
      )
    );
    if (focus) ws.setFocusedId(id);
  };

  const dismissContextBanner = (sessionId: string) => {
    ws.setPanes((prev) =>
      prev.map((p) =>
        p.kind === 'terminal' && p.id === sessionId
          ? { ...p, contextNeedsRestart: false, requestedContext: undefined }
          : p
      )
    );
  };

  const launchTerminal = ({
    cwd,
    cliKind,
    id,
    background,
    customCommand,
    customLabel,
    targetTabId,
    initialFile,
    viewMode,
    model,
    mode,
    initialPrompt,
    workspaceId,
    robotId,
    isOverseer,
  }: LaunchTerminalPayload) => {
    const destTabId = targetTabId || ws.activeTabIdRef.current;
    const command = cliKind === 'custom' ? (customCommand ?? '').trim() : CLI_PRESETS[cliKind].command;
    const normFile = initialFile ? normalizePath(initialFile) : null;
    const normCwd = normFile ? normalizePath(dirname(normFile)) : normalizePath(cwd);
    const defaultViewMode: CliViewMode =
      supportsAddDirCli(cliKind) && (viewMode ?? options.getDefaultViewMode?.()) === 'chat'
        ? 'chat'
        : 'terminal';
    const newSession: TerminalSession = {
      kind: 'terminal',
      id: id ?? makeWorkspaceId('term'),
      tabId: destTabId,
      label: customLabel?.trim() || basename(normFile || normCwd),
      cwd: normCwd,
      cliKind,
      command,
      permittedPaths: normFile
        ? [{ path: normFile, isDirectory: false }]
        : [{ path: normCwd, isDirectory: true }],
      contextNeedsRestart: false,
      status: 'running',
      minimized: false,
      createdAt: Date.now(),
      restartCount: 0,
      viewMode: defaultViewMode,
      model,
      mode,
      initialPrompt: defaultViewMode === 'chat' ? initialPrompt : undefined,
      workspaceId,
      robotId,
      isOverseer,
    };
    if (supportsAddDirCli(cliKind)) {
      // `panesRef` follows the next render, so agents started together go by the last color.
      lastColor = nextAgentColor(
        lastColor,
        ws.panesRef.current.map((p) => (p.kind === 'terminal' ? p.color : undefined))
      );
      newSession.color = lastColor;
    }

    if (!background) options.onLastCliKindChange?.(cliKind);
    ws.addPane(newSession, { background });
  };

  return {
    id: 'terminal',
    register(api) {
      const launch = (payload: LaunchTerminalPayload) => {
        launchTerminal(payload);
        if (!payload.background) api.events.emit('workspace:reveal');
      };

      const launchAgent = ({ path, isFile, label, cliKind, workspaceId, id, robotId, isOverseer, viewMode }: LaunchAgentPayload) => {
        const scope = normalizePath(path);
        const projects = options.getProjects?.() ?? [];
        const plan = planAgentLaunch(
          ws.panesRef.current,
          ws.tabsRef.current,
          ws.activeTabIdRef.current,
          projects,
          { scope, cliKind, workspaceId }
        );
        const cwd = isFile ? normalizePath(dirname(scope)) : scope;
        // A tab made for a workspace or project has its name.
        const project = workspaceId ?? projectOf(cwd, projects);
        const tabTitle =
          (workspaceId ? options.getWorkspaceName?.(workspaceId) : options.getWorkspaceName?.(project)) ||
          basename(project) ||
          project;
        let targetTabId: string;
        if (plan.kind === 'new_tab') {
          targetTabId = ws.createTabWithTitle(tabTitle);
        } else {
          targetTabId = plan.tabId;
          if (plan.rename) ws.renameTab(plan.tabId, tabTitle);
          ws.selectTab(plan.tabId);
        }
        launch({
          id,
          cwd,
          cliKind,
          targetTabId,
          customLabel: label,
          initialFile: isFile ? scope : undefined,
          workspaceId,
          robotId,
          isOverseer,
          viewMode,
        });
      };

      const clearInitialPrompt = (id: string) => {
        ws.setPanes((prev) =>
          prev.map((p) =>
            p.kind === 'terminal' && p.id === id ? { ...p, initialPrompt: undefined } : p
          )
        );
      };

      const addContextPath = ({ sessionId, targetPath, isDirectory }: AddContextPathPayload) => {
        const normPath = normalizePath(targetPath);
        const target = ws.panesRef.current.find(
          (p): p is TerminalSession => p.kind === 'terminal' && p.id === sessionId
        );
        if (!target) return;
        if (target.permittedPaths.some((item) => item.path === normPath)) return;

        const targetDir = normalizePath(isDirectory ? normPath : dirname(normPath));
        const accessibleDirs = [normalizePath(target.cwd), ...target.permittedPaths.map(contextDir)];
        const isNewDir = !accessibleDirs.some((dir) => isInsideDir(targetDir, dir));

        if (target.viewMode !== 'chat' && target.status === 'running' && isNewDir) {
          if (target.cliKind === 'claude' || target.cliKind === 'agy') {
            if (addContextBlocker(target)) return;
            if (target.requestedContext?.some((item) => item.path === normPath)) return;
            sendAddDir((data) => api.host.pty.write(target.id, data), target.cliKind, targetDir);
          }
          // Not permitted yet: claude and agy confirm through onAccess, and codex needs a restart.
          if (supportsAddDirCli(target.cliKind)) {
            const needsRestart = target.cliKind === 'codex';
            ws.setPanes((prev) =>
              prev.map((p) => {
                if (p.kind !== 'terminal' || p.id !== sessionId) return p;
                const requested = (p.requestedContext ?? []).filter((item) => item.path !== normPath);
                return {
                  ...p,
                  requestedContext: [...requested, { path: normPath, isDirectory }],
                  contextNeedsRestart: p.contextNeedsRestart || needsRestart,
                };
              })
            );
            return;
          }
        }

        ws.setPanes((prev) =>
          prev.map((p) => {
            if (p.kind !== 'terminal' || p.id !== sessionId) return p;
            if (p.permittedPaths.some((item) => item.path === normPath)) return p;
            return {
              ...p,
              permittedPaths: [...p.permittedPaths, { path: normPath, isDirectory }],
            };
          })
        );
      };

      const removeContextPath = ({ sessionId, targetPath }: RemoveContextPathPayload) => {
        const normPath = normalizePath(targetPath);
        const target = ws.panesRef.current.find(
          (p): p is TerminalSession => p.kind === 'terminal' && p.id === sessionId
        );
        if (!target) return;
        if (removeContextBlocker(target)) return;
        if (!target.permittedPaths.some((item) => item.path === normPath)) return;

        const remaining = target.permittedPaths.filter((item) => item.path !== normPath);
        if (remaining.length === 0) return;

        const nextCwd =
          normalizePath(target.cwd) === normPath
            ? normalizePath(
                remaining[0].isDirectory ? remaining[0].path : dirname(remaining[0].path)
              )
            : target.cwd;
        // claude and agy restart right away and keep the chat, unless the main folder changes: chats
        // belong to the folder they were started in.
        const autoRestart =
          target.status === 'running' && Boolean(target.chatState?.resumable) && nextCwd === target.cwd;
        const needsRestart =
          Boolean(target.contextNeedsRestart) ||
          (!autoRestart &&
            target.viewMode !== 'chat' &&
            target.status === 'running' &&
            supportsAddDirCli(target.cliKind));

        ws.setPanes((prev) =>
          prev.map((p) => {
            if (p.kind !== 'terminal' || p.id !== sessionId) return p;
            if (p.permittedPaths.length <= 1) return p;
            const nextPermitted = p.permittedPaths.filter((item) => item.path !== normPath);
            if (nextPermitted.length === 0 || nextPermitted.length === p.permittedPaths.length) {
              return p;
            }
            return {
              ...p,
              cwd: nextCwd,
              permittedPaths: nextPermitted,
              contextNeedsRestart: needsRestart,
            };
          })
        );
        if (autoRestart) restartTerminal(sessionId, false);
      };

      const switchViewMode = (id: string, nextMode: CliViewMode) => {
        const current = ws.panesRef.current.find(
          (p): p is TerminalSession => p.kind === 'terminal' && p.id === id
        );
        if (!current || !supportsAddDirCli(current.cliKind) || current.viewMode === nextMode) return;
        if (current.viewMode === 'terminal') {
          void api.host.pty.kill(id, true);
        } else {
          void api.host.chat.abort(id);
        }
        ws.setPanes((prev) =>
          prev.map((p) =>
            p.kind === 'terminal' && p.id === id
              ? {
                  ...p,
                  viewMode: nextMode,
                  status: 'running',
                  exitCode: undefined,
                  pendingAccessPath: undefined,
                  // Questions of the old process are gone. Codex takes added folders as launch flags.
                  requestedContext: undefined,
                  permittedPaths:
                    p.cliKind === 'codex'
                      ? withPermitted(p, p.requestedContext ?? [])
                      : p.permittedPaths,
                  chatState: undefined,
                  contextNeedsRestart: false,
                }
              : p
          )
        );
        ws.setFocusedId(id);
      };

      const updateModelConfig = (
        id: string,
        patch: { model?: string; effort?: string; mode?: string }
      ) => {
        ws.setPanes((prev) =>
          prev.map((p) =>
            p.kind === 'terminal' && p.id === id ? { ...p, ...patch } : p
          )
        );
      };

      const setChatTurn = (id: string, chatTurn: ChatTurn | undefined) => {
        ws.setPanes((prev) =>
          prev.map((p) => (p.kind === 'terminal' && p.id === id ? { ...p, chatTurn } : p))
        );
      };

      const unsubPane = api.panes.register<TerminalSession>({
        kind: 'terminal',
        layoutPreference: 'horizontal',
        isRunning: (pane) => pane.status === 'running',
        onClose: (pane) => {
          clearCachedChat(pane.id);
          api.host.pty.kill(pane.id);
          void api.host.chat.kill(pane.id);
        },
        getWorkingDir: (pane) => pane.cwd,
        render: (props) => {
          if (props.pane.viewMode === 'chat' && supportsAddDirCli(props.pane.cliKind)) {
            return (
              <ChatPane
                session={props.pane}
                isVisible={props.isVisible}
                isMaximized={props.isMaximized}
                isFocused={props.isFocused}
                isSwapTarget={props.isSwapTarget}
                gridArea={props.gridArea}
                gridOrder={props.gridOrder}
                onFocus={props.onFocus}
                onRename={ws.handleRenamePane}
                onToggleMaximize={props.onToggleMaximize}
                onMinimize={props.onMinimize}
                onRestart={(paneId) => {
                  void api.host.chat.kill(paneId);
                  restartTerminal(paneId);
                }}
                onClose={props.onClose}
                onSwitchViewMode={switchViewMode}
                onUpdateModelConfig={updateModelConfig}
                onTurnChange={setChatTurn}
                onInitialPromptTaken={clearInitialPrompt}
                onOpenImages={(paths, index) =>
                  api.commands.execute('image:open', { paths, index })
                }
                onDragStartPane={props.onDragStartPane}
                onDragEndPane={props.onDragEndPane}
              />
            );
          }

          return (
            <TerminalPane
              session={props.pane}
              homeDir={props.homeDir}
              keybindings={props.keybindings}
              optionAsMeta={options.getOptionAsMeta?.() ?? false}
              isVisible={props.isVisible}
              isMaximized={props.isMaximized}
              isFocused={props.isFocused}
              isSwapTarget={props.isSwapTarget}
              gridArea={props.gridArea}
              gridOrder={props.gridOrder}
              onFocus={props.onFocus}
              onRename={ws.handleRenamePane}
              onToggleMaximize={props.onToggleMaximize}
              onMinimize={props.onMinimize}
              onRestart={restartTerminal}
              onDismissContextBanner={dismissContextBanner}
              onClose={props.onClose}
              onSwitchViewMode={switchViewMode}
              onDragStartPane={props.onDragStartPane}
              onDragEndPane={props.onDragEndPane}
            />
          );
        },
        renderTrayChip: ({ pane, onRestore, onClose }) => {
          const displayKind = pane.cliKind;
          const preset = CLI_PRESETS[displayKind];
          return (
            <div
              className="tray-chip"
              onClick={() => onRestore(pane.id)}
              title={`Restore "${pane.label}" (${pane.cwd})`}
            >
              <span style={{ color: preset.accent, display: 'inline-flex' }}>
                <CliIcon kind={displayKind} size={12} />
              </span>
              <span style={{ fontWeight: 500 }}>{pane.label}</span>
              <span className={`status-dot ${pane.status}`} />
              <button
                className="tray-chip-close"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose(pane.id);
                }}
                title="Close"
              >
                <X size={11} />
              </button>
            </div>
          );
        },
      });

      const unsubLaunch = api.commands.register<LaunchTerminalPayload>(
        'terminal:launch',
        (payload) => {
          if (payload) launch(payload);
        }
      );

      const unsubLaunchAgent = api.commands.register<LaunchAgentPayload>('agent:launch', (payload) => {
        if (payload) launchAgent(payload);
      });

      const unsubAddCtx = api.commands.register<AddContextPathPayload>(
        'terminal:addContext',
        (payload) => {
          if (payload) addContextPath(payload);
        }
      );

      const unsubRemoveCtx = api.commands.register<RemoveContextPathPayload>(
        'terminal:removeContext',
        (payload) => {
          if (payload) removeContextPath(payload);
        }
      );

      const unsubPtyAccess = api.host.pty.onAccess((event) => {
        ws.setPanes((prev) =>
          prev.map((p) => {
            // A message from before a restart is about the old process.
            if (p.kind !== 'terminal' || p.id !== event.id || p.restartCount !== event.run) return p;
            if (p.viewMode === 'chat') return p;
            if (event.status === 'granted' && event.path) {
              return grantAccess(p, event.path);
            }
            if (event.status === 'declined') {
              // Answers come in the order the folders were sent.
              return { ...p, requestedContext: p.requestedContext?.slice(1) };
            }
            return p;
          })
        );
      });

      const unsubChatState = api.host.pty.onChatState(({ id, run, idle, resumable, asking, task, step, subagents }) => {
        const now = Date.now();
        ws.setPanes((prev) =>
          prev.map((p) =>
            p.kind === 'terminal' && p.id === id && p.restartCount === run && p.viewMode !== 'chat'
              ? {
                  ...p,
                  chatState: {
                    idle,
                    resumable,
                    askingSince: asking ? (p.chatState?.askingSince ?? now) : null,
                    task,
                    step,
                    subagents,
                  },
                }
              : p
          )
        );
      });

      const unsubPtyExit = api.host.pty.onExit(({ id, exitCode, run }) => {
        ws.setPanes((prev) =>
          prev.map((p) =>
            // An exit from before a restart must not mark the new process as exited.
            p.kind === 'terminal' && p.id === id && p.restartCount === run && p.viewMode !== 'chat'
              ? { ...p, status: 'exited', exitCode, chatState: undefined }
              : p
          )
        );
      });

      const unsubRenamed = api.events.on('fs:renamed', ({ oldPath, newPath }) => {
        const remap = (p: string): string | null => {
          if (p === oldPath) return newPath;
          if (p.startsWith(`${oldPath}/`)) return newPath + p.slice(oldPath.length);
          return null;
        };
        ws.setPanes((prev) =>
          prev.map((p) => {
            if (p.kind !== 'terminal') return p;
            const nextCwd = remap(p.cwd);
            let permittedChanged = false;
            const nextPermitted = p.permittedPaths.map((item) => {
              const remapped = remap(item.path);
              if (remapped === null) return item;
              permittedChanged = true;
              return { ...item, path: normalizePath(remapped) };
            });
            if (nextCwd === null && !permittedChanged) return p;
            return {
              ...p,
              cwd: nextCwd === null ? p.cwd : normalizePath(nextCwd),
              permittedPaths: nextPermitted,
            };
          })
        );
      });

      const unsubTrashed = api.events.on('fs:trashed', ({ path: trashedPath }) => {
        const normTrashed = normalizePath(trashedPath);
        ws.setPanes((prev) =>
          prev.map((p) => {
            if (p.kind !== 'terminal') return p;
            const remaining = p.permittedPaths.filter(
              (item) => item.path !== normTrashed && !item.path.startsWith(`${normTrashed}/`)
            );
            if (remaining.length === p.permittedPaths.length || remaining.length === 0) return p;
            const nextCwd = remaining.some((item) => item.isDirectory && item.path === p.cwd)
              ? p.cwd
              : remaining[0].isDirectory
                ? remaining[0].path
                : dirname(remaining[0].path);
            return {
              ...p,
              cwd: normalizePath(nextCwd),
              permittedPaths: remaining,
              contextNeedsRestart:
                p.contextNeedsRestart ||
                (p.viewMode !== 'chat' && p.status === 'running' && supportsAddDirCli(p.cliKind)),
            };
          })
        );
      });

      return () => {
        unsubTrashed();
        unsubRenamed();
        unsubPtyExit();
        unsubChatState();
        unsubPtyAccess();
        unsubRemoveCtx();
        unsubAddCtx();
        unsubLaunchAgent();
        unsubLaunch();
        unsubPane();
      };
    },
  };
}
