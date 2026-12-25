import React from 'react';
import { FileCode2, X } from 'lucide-react';
import type { FeatureModule } from '../../core';
import type { EditorSession, WorkspacePane } from '../../types';
import { basename, dirname } from '../../paths';
import { makeWorkspaceId, type WorkspaceController } from '../workspace';
import { EditorPane } from './EditorPane';
import { normalizeOpenEditorPayload, type OpenEditorPayload } from './editorJump';

export { EditorPane } from './EditorPane';
export type { OpenEditorPayload } from './editorJump';

export function createEditorModule(ws: WorkspaceController<WorkspacePane>): FeatureModule {
  const openFile = (payload: OpenEditorPayload) => {
    const { filePath, line, column } = normalizeOpenEditorPayload(payload);
    if (!filePath) return;

    const current = ws.panesRef.current;
    const existing = current.find((p) => p.kind === 'editor' && p.filePath === filePath);
    if (existing) {
      ws.focusExistingPane(existing.id);
      if (line !== undefined) {
        ws.setPanes((prev) =>
          prev.map((p) =>
            p.kind === 'editor' && p.id === existing.id
              ? {
                  ...p,
                  targetLine: line,
                  targetColumn: column,
                  jumpSeq: (p.jumpSeq ?? 0) + 1,
                }
              : p
          )
        );
      }
      return;
    }

    const activeTabId = ws.activeTabIdRef.current;
    const focusedId = ws.focusedIdRef.current;
    const editorsInTab = current.filter(
      (p): p is EditorSession => p.kind === 'editor' && p.tabId === activeTabId
    );
    const targetEditor =
      editorsInTab.find((p) => p.id === focusedId && !p.minimized) ||
      editorsInTab.find((p) => !p.minimized) ||
      editorsInTab[0];

    const jumpProps =
      line !== undefined
        ? { targetLine: line, targetColumn: column, jumpSeq: 1 }
        : { targetLine: undefined, targetColumn: column, jumpSeq: undefined };

    if (targetEditor) {
      if (
        targetEditor.dirty &&
        !window.confirm(
          `"${targetEditor.label}" has unsaved changes. Open "${basename(filePath)}" and discard them?`
        )
      ) {
        return;
      }

      const nextEditor: EditorSession = {
        kind: 'editor',
        id: makeWorkspaceId('edit'),
        tabId: activeTabId,
        label: basename(filePath),
        filePath,
        dirty: false,
        minimized: false,
        createdAt: Date.now(),
        ...jumpProps,
      };
      ws.replacePane(targetEditor.id, nextEditor);
      return;
    }

    const newEditor: EditorSession = {
      kind: 'editor',
      id: makeWorkspaceId('edit'),
      tabId: activeTabId,
      label: basename(filePath),
      filePath,
      dirty: false,
      minimized: false,
      createdAt: Date.now(),
      ...jumpProps,
    };
    ws.addPane(newEditor);
  };

  const setDirty = (id: string, dirty: boolean) => {
    ws.setPanes((prev) =>
      prev.map((p) => (p.kind === 'editor' && p.id === id ? { ...p, dirty } : p))
    );
  };

  return {
    id: 'editor',
    register(api) {
      const unsubPane = api.panes.register<EditorSession>({
        kind: 'editor',
        layoutPreference: 'vertical',
        isDirty: (pane) => pane.dirty,
        confirmClose: (pane) =>
          !pane.dirty ||
          window.confirm(`"${pane.label}" has unsaved changes. Close it and discard them?`),
        getWorkingDir: (pane) => dirname(pane.filePath),
        render: (props) => (
          <EditorPane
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
            onDirtyChange={setDirty}
            onToggleMaximize={props.onToggleMaximize}
            onMinimize={props.onMinimize}
            onClose={props.onClose}
            onDragStartPane={props.onDragStartPane}
            onDragEndPane={props.onDragEndPane}
          />
        ),
        renderTrayChip: ({ pane, onRestore, onClose }) => (
          <div
            className="tray-chip"
            onClick={() => onRestore(pane.id)}
            title={`Restore "${pane.label}" (${pane.filePath})`}
          >
            <FileCode2 size={12} style={{ color: '#60a5fa' }} />
            <span style={{ fontWeight: 500 }}>{pane.label}</span>
            {pane.dirty && <span className="status-dot" style={{ background: '#fbbf24' }} />}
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
        ),
      });

      const unsubOpener = api.files.register({
        id: 'editor:default',
        priority: 0,
        match: () => true,
        open: openFile,
      });

      const unsubCmd = api.commands.register<OpenEditorPayload>('editor:open', (payload) => {
        if (payload) openFile(payload);
      });

      const unsubRenamed = api.events.on('fs:renamed', ({ oldPath, newPath }) => {
        ws.setPanes((prev) =>
          prev.map((p) => {
            if (p.kind !== 'editor') return p;
            let next: string | null = null;
            if (p.filePath === oldPath) next = newPath;
            else if (p.filePath.startsWith(`${oldPath}/`)) {
              next = newPath + p.filePath.slice(oldPath.length);
            }
            if (next === null) return p;
            return {
              ...p,
              filePath: next,
              label: p.filePath === oldPath ? basename(next) : p.label,
            };
          })
        );
      });

      const unsubTrashed = api.events.on('fs:trashed', ({ path: trashedPath }) => {
        ws.setPanes((prev) =>
          prev.filter(
            (p) =>
              !(
                p.kind === 'editor' &&
                !p.dirty &&
                (p.filePath === trashedPath || p.filePath.startsWith(`${trashedPath}/`))
              )
          )
        );
      });

      return () => {
        unsubTrashed();
        unsubRenamed();
        unsubCmd();
        unsubOpener();
        unsubPane();
      };
    },
  };
}
