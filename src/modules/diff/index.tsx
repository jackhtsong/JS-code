import React from 'react';
import { FileDiff, X } from 'lucide-react';
import type { FeatureModule } from '../../core';
import type { DiffSession, GitChangedFile, WorkspacePane } from '../../types';
import { basename } from '../../paths';
import { makeWorkspaceId, type WorkspaceController } from '../workspace';
import { DiffPane } from './DiffPane';

export { DiffPane } from './DiffPane';

export interface OpenDiffPayload {
  repoRoot: string;
  file: GitChangedFile;
}

export function createDiffModule(ws: WorkspaceController<WorkspacePane>): FeatureModule {
  const openDiff = ({ repoRoot, file }: OpenDiffPayload) => {
    const existing = ws.panesRef.current.find(
      (p) => p.kind === 'diff' && p.repoRoot === repoRoot && p.relPath === file.relPath
    );
    if (existing) {
      ws.focusExistingPane(existing.id);
      return;
    }

    const newDiff: DiffSession = {
      kind: 'diff',
      id: makeWorkspaceId('diff'),
      tabId: ws.activeTabIdRef.current,
      label: basename(file.relPath),
      repoRoot,
      relPath: file.relPath,
      absPath: file.absPath,
      status: file.status,
      minimized: false,
      createdAt: Date.now(),
    };
    ws.addPane(newDiff);
  };

  return {
    id: 'diff',
    register(api) {
      const unsubPane = api.panes.register<DiffSession>({
        kind: 'diff',
        layoutPreference: 'vertical',
        getWorkingDir: (pane) => pane.repoRoot,
        render: (props) => (
          <DiffPane
            session={props.pane}
            isVisible={props.isVisible}
            isMaximized={props.isMaximized}
            isFocused={props.isFocused}
            isSwapTarget={props.isSwapTarget}
            spanFullRow={props.spanFullRow}
            gridOrder={props.gridOrder}
            onFocus={props.onFocus}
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
            title={`Restore diff "${pane.label}" (${pane.relPath})`}
          >
            <FileDiff size={12} style={{ color: '#fbbf24' }} />
            <span style={{ fontWeight: 500 }}>{pane.label}</span>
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

      const unsubCmd = api.commands.register<OpenDiffPayload>('diff:open', (payload) => {
        if (payload) openDiff(payload);
      });

      return () => {
        unsubCmd();
        unsubPane();
      };
    },
  };
}
