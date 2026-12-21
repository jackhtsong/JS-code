import React from 'react';
import { Crown, X } from 'lucide-react';
import type { FeatureModule } from '../../core';
import {
  CLI_PRESETS,
  displayCliKind,
  type CliKind,
  type TerminalLineage,
  type TerminalSession,
  type WorkspacePane,
} from '../../types';
import { CliIcon } from '../../components/CliIcons';
import { basename, dirname, trimTrailingSep } from '../../paths';
import { makeWorkspaceId, type WorkspaceController } from '../workspace';
import { TerminalPane } from './TerminalPane';
import { OverlordStrip } from '../overlord/OverlordStrip';

export { TerminalPane } from './TerminalPane';
export { CustomCmdModal } from './CustomCmdModal';
export { NewFolderModal } from './NewFolderModal';

export interface LaunchTerminalPayload {
  cwd: string;
  cliKind: CliKind;
  id?: string;
  /** Overrides the preset command for non-custom kinds. */
  command?: string;
  lineage?: TerminalLineage;
  background?: boolean;
  customCommand?: string;
  customLabel?: string;
  targetTabId?: string;
  initialFile?: string;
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

export interface ApproveAccessPayload {
  sessionId: string;
  targetPath: string;
}

export interface TerminalModuleOptions {
  onLastCliKindChange?: (cliKind: CliKind) => void;
}

function normalizePath(p: string): string {
  return trimTrailingSep(p) || p;
}

function supportsAddDirCli(cliKind: CliKind): boolean {
  return cliKind === 'agy' || cliKind === 'claude' || cliKind === 'codex';
}

export function createTerminalModule(
  ws: WorkspaceController<WorkspacePane>,
  options: TerminalModuleOptions = {}
): FeatureModule {
  const restartTerminal = (id: string) => {
    ws.setPanes((prev) =>
      prev.map((p) =>
        p.kind === 'terminal' && p.id === id
          ? {
              ...p,
              status: 'running',
              exitCode: undefined,
              pendingAccessPath: undefined,
              contextNeedsRestart: false,
              restartCount: p.restartCount + 1,
            }
          : p
      )
    );
    ws.setFocusedId(id);
  };

  const dismissContextBanner = (sessionId: string) => {
    ws.setPanes((prev) =>
      prev.map((p) =>
        p.kind === 'terminal' && p.id === sessionId ? { ...p, contextNeedsRestart: false } : p
      )
    );
  };

  const launchTerminal = ({
    cwd,
    cliKind,
    id,
    command: commandOverride,
    lineage = { kind: 'solo' },
    background,
    customCommand,
    customLabel,
    targetTabId,
    initialFile,
  }: LaunchTerminalPayload) => {
    const destTabId = targetTabId || ws.activeTabIdRef.current;
    const command =
      cliKind === 'custom'
        ? (customCommand ?? '').trim()
        : (commandOverride ?? CLI_PRESETS[cliKind].command);
    const normFile = initialFile ? normalizePath(initialFile) : null;
    const normCwd = normFile ? normalizePath(dirname(normFile)) : normalizePath(cwd);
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
      lineage,
    };

    options.onLastCliKindChange?.(cliKind);
    ws.addPane(newSession, { background });
  };

  return {
    id: 'terminal',
    register(api) {
      const addContextPath = ({ sessionId, targetPath, isDirectory }: AddContextPathPayload) => {
        const normPath = normalizePath(targetPath);
        const target = ws.panesRef.current.find(
          (p): p is TerminalSession => p.kind === 'terminal' && p.id === sessionId
        );
        if (!target) return;
        if (target.permittedPaths.some((item) => item.path === normPath)) return;

        const targetDir = normalizePath(isDirectory ? normPath : dirname(normPath));
        const existingDirs = new Set<string>([normalizePath(target.cwd)]);
        for (const item of target.permittedPaths) {
          existingDirs.add(normalizePath(item.isDirectory ? item.path : dirname(item.path)));
        }
        const isNewDir = !existingDirs.has(targetDir);

        let needsRestart = Boolean(target.contextNeedsRestart);
        if (target.status === 'running' && isNewDir) {
          if (target.cliKind === 'claude') {
            const arg = /\s/.test(targetDir) ? `"${targetDir.replace(/"/g, '\\"')}"` : targetDir;
            api.host.pty.write(target.id, `/add-dir ${arg}\r`);
          } else if (target.cliKind === 'agy' || target.cliKind === 'codex') {
            needsRestart = true;
          }
        }

        ws.setPanes((prev) =>
          prev.map((p) => {
            if (p.kind !== 'terminal' || p.id !== sessionId) return p;
            if (p.permittedPaths.some((item) => item.path === normPath)) return p;
            return {
              ...p,
              permittedPaths: [...p.permittedPaths, { path: normPath, isDirectory }],
              contextNeedsRestart: needsRestart,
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
        if (target.permittedPaths.length <= 1) return;
        if (!target.permittedPaths.some((item) => item.path === normPath)) return;

        const remaining = target.permittedPaths.filter((item) => item.path !== normPath);
        if (remaining.length === 0) return;

        const nextCwd =
          normalizePath(target.cwd) === normPath
            ? normalizePath(
                remaining[0].isDirectory ? remaining[0].path : dirname(remaining[0].path)
              )
            : target.cwd;
        const needsRestart =
          Boolean(target.contextNeedsRestart) ||
          (target.status === 'running' && supportsAddDirCli(target.cliKind));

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
      };

      const unsubPane = api.panes.register<TerminalSession>({
        kind: 'terminal',
        layoutPreference: 'horizontal',
        isRunning: (pane) => pane.status === 'running',
        onClose: (pane) => {
          api.host.pty.kill(pane.id);
        },
        getWorkingDir: (pane) => pane.cwd,
        render: (props) => (
          <TerminalPane
            session={props.pane}
            homeDir={props.homeDir}
            keybindings={props.keybindings}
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
            onDragStartPane={props.onDragStartPane}
            onDragEndPane={props.onDragEndPane}
            strip={
              props.pane.lineage.kind === 'overlord' ? (
                <OverlordStrip
                  agents={ws.panesRef.current.filter(
                    (p): p is TerminalSession =>
                      p.kind === 'terminal' &&
                      p.lineage.kind === 'spawned' &&
                      p.lineage.overlordId === props.pane.id
                  )}
                  onSelect={ws.focusExistingPane}
                />
              ) : null
            }
          />
        ),
        renderTrayChip: ({ pane, onRestore, onClose }) => {
          const displayKind = displayCliKind(pane);
          const preset = CLI_PRESETS[displayKind];
          return (
            <div
              className="tray-chip"
              onClick={() => onRestore(pane.id)}
              title={`Restore "${pane.label}" (${pane.cwd})`}
            >
              {pane.lineage.kind === 'overlord' && <Crown size={11} className="overlord-crown" />}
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
          if (payload) launchTerminal(payload);
        }
      );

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

      const unsubApproveAccess = api.commands.register<ApproveAccessPayload>(
        'terminal:approveAccess',
        (payload) => {
          if (!payload) return;
          const normPath = normalizePath(payload.targetPath);
          ws.setPanes((prev) =>
            prev.map((p) => {
              if (p.kind !== 'terminal' || p.id !== payload.sessionId) return p;
              const alreadyPermitted = p.permittedPaths.some((item) => item.path === normPath);
              return {
                ...p,
                pendingAccessPath: undefined,
                permittedPaths: alreadyPermitted
                  ? p.permittedPaths
                  : [...p.permittedPaths, { path: normPath, isDirectory: true }],
              };
            })
          );
          api.host.pty.write(payload.sessionId, '\r');
        }
      );

      const unsubPtyAccess = api.host.pty.onAccess((event) => {
        ws.setPanes((prev) =>
          prev.map((p) => {
            if (p.kind !== 'terminal' || p.id !== event.id) return p;
            if (event.status === 'pending' && event.path) {
              const normPath = normalizePath(event.path);
              if (p.pendingAccessPath === normPath) return p;
              return { ...p, pendingAccessPath: normPath };
            }
            if (event.status === 'granted' && event.path) {
              const normPath = normalizePath(event.path);
              const alreadyPermitted = p.permittedPaths.some((item) => item.path === normPath);
              return {
                ...p,
                pendingAccessPath: undefined,
                permittedPaths: alreadyPermitted
                  ? p.permittedPaths
                  : [...p.permittedPaths, { path: normPath, isDirectory: true }],
              };
            }
            if (!p.pendingAccessPath) return p;
            return { ...p, pendingAccessPath: undefined };
          })
        );
      });

      const unsubPtyExit = api.host.pty.onExit(({ id, exitCode, signal }) => {
        api.events.emit('pty:exited', { id, exitCode, signal });
        ws.setPanes((prev) =>
          prev.map((p) =>
            p.kind === 'terminal' && p.id === id
              ? { ...p, status: 'exited', exitCode, pendingAccessPath: undefined }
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
                (p.status === 'running' && supportsAddDirCli(p.cliKind)),
            };
          })
        );
      });

      return () => {
        unsubTrashed();
        unsubRenamed();
        unsubPtyExit();
        unsubPtyAccess();
        unsubApproveAccess();
        unsubRemoveCtx();
        unsubAddCtx();
        unsubLaunch();
        unsubPane();
      };
    },
  };
}
