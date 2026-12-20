import React, { useMemo } from 'react';
import { FolderPlus, Plus } from 'lucide-react';
import { useModuleApi, type BasePane } from '../../core';
import type { DropZone } from '../../types';
import { formatShortcut, type KeybindingsMap } from '../../keybindings';
import type { WorkspaceDropState } from './useWorkspace';

interface WorkspaceGridProps {
  panes: BasePane[];
  visiblePanes: BasePane[];
  activeTabId: string;
  homeDir: string;
  keybindings: KeybindingsMap;
  gridAreaMap: Map<string, string>;
  visibleOrderMap: Map<string, number>;
  effectiveMaximizedId: string | null;
  focusedId: string | null;
  draggingPaneId: string | null;
  workspaceDrop: WorkspaceDropState;
  hasPinnedRoots: boolean;
  onSetWorkspaceDrop: React.Dispatch<React.SetStateAction<WorkspaceDropState>>;
  onSetDraggingPaneId: (id: string | null) => void;
  onFocus: (id: string) => void;
  onToggleMaximize: (id: string) => void;
  onMinimize: (id: string) => void;
  onClose: (id: string) => void;
  onDragStartPane: (id: string) => void;
  onDragEndPane: () => void;
  onEdgeDrop: (sourceId: string, zone: Exclude<DropZone, 'center'>) => void;
  onSwapPanes: (sourceId: string, targetId: string) => void;
  onPinRoot: () => void;
  onOpenNewFolder: () => void;
}

export const WorkspaceGrid: React.FC<WorkspaceGridProps> = ({
  panes,
  visiblePanes,
  activeTabId,
  homeDir,
  keybindings,
  gridAreaMap,
  visibleOrderMap,
  effectiveMaximizedId,
  focusedId,
  draggingPaneId,
  workspaceDrop,
  hasPinnedRoots,
  onSetWorkspaceDrop,
  onSetDraggingPaneId,
  onFocus,
  onToggleMaximize,
  onMinimize,
  onClose,
  onDragStartPane,
  onDragEndPane,
  onEdgeDrop,
  onSwapPanes,
  onPinRoot,
  onOpenNewFolder,
}) => {
  const api = useModuleApi();

  // Keep DOM order stable by creation time so swapping, edge-dropping, or prepending panes
  // only updates CSS grid-area/order and never moves DOM nodes (which resets scrollTop in Chromium).
  const domOrderedPanes = useMemo(
    () => [...panes].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)),
    [panes]
  );

  const computeWorkspaceDrop = (
    e: React.DragEvent<HTMLDivElement>,
    sourceId: string | null
  ): WorkspaceDropState => {
    if (visiblePanes.length <= 1 || effectiveMaximizedId) return null;
    const rect = e.currentTarget.getBoundingClientRect();
    const rx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const ry = (e.clientY - rect.top) / Math.max(1, rect.height);
    const dLeft = rx;
    const dRight = 1 - rx;
    const dTop = ry;
    const dBottom = 1 - ry;
    const minEdge = Math.min(dLeft, dRight, dTop, dBottom);

    if (minEdge <= 0.25) {
      if (minEdge === dLeft) return { kind: 'edge', zone: 'left' };
      if (minEdge === dRight) return { kind: 'edge', zone: 'right' };
      if (minEdge === dTop) return { kind: 'edge', zone: 'top' };
      return { kind: 'edge', zone: 'bottom' };
    }

    const paneEl = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-pane-id]');
    const targetId = paneEl?.dataset.paneId || null;
    if (targetId && targetId !== sourceId) {
      return { kind: 'swap', targetId };
    }
    return null;
  };

  const handleGridDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('text/jscode-pane')) return;
    if (visiblePanes.length <= 1 || effectiveMaximizedId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const nextDrop = computeWorkspaceDrop(e, draggingPaneId);
    onSetWorkspaceDrop((prev) => {
      if (prev === null && nextDrop === null) return prev;
      if (
        prev &&
        nextDrop &&
        prev.kind === nextDrop.kind &&
        ((prev.kind === 'edge' && nextDrop.kind === 'edge' && prev.zone === nextDrop.zone) ||
          (prev.kind === 'swap' && nextDrop.kind === 'swap' && prev.targetId === nextDrop.targetId))
      ) {
        return prev;
      }
      return nextDrop;
    });
  };

  const handleGridDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      onSetWorkspaceDrop(null);
    }
  };

  const handleGridDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('text/jscode-pane')) return;
    e.preventDefault();
    const sourceId = e.dataTransfer.getData('text/jscode-pane') || draggingPaneId;
    const target = computeWorkspaceDrop(e, sourceId);
    onSetWorkspaceDrop(null);
    onSetDraggingPaneId(null);
    if (!sourceId || !target) return;
    if (target.kind === 'edge') {
      onEdgeDrop(sourceId, target.zone);
    } else {
      onSwapPanes(sourceId, target.targetId);
    }
  };

  return (
    <div
      className="terminal-grid-container"
      onDragOver={handleGridDragOver}
      onDragLeave={handleGridDragLeave}
      onDrop={handleGridDrop}
    >
      {workspaceDrop?.kind === 'edge' && (
        <div className="workspace-drop-overlay">
          <div className={`pane-drop-indicator zone-${workspaceDrop.zone}`} />
        </div>
      )}

      {visiblePanes.length === 0 && (
        <div className="workspace-empty">
          <div className="empty-shortcuts">
            <div className="empty-shortcut-row">
              <span>New folder & launch</span>
              <span className="kbd-hint">{formatShortcut(keybindings.newFolderLaunch)}</span>
            </div>
            <div className="empty-shortcut-row">
              <span>New tab</span>
              <span className="kbd-hint">{formatShortcut(keybindings.newTab)}</span>
            </div>
            <div className="empty-shortcut-row">
              <span>Launch CLI / terminal</span>
              <span>Hover any folder</span>
            </div>
            <div className="empty-shortcut-row">
              <span>Open code editor</span>
              <span>Click any file</span>
            </div>
            <div className="empty-shortcut-row">
              <span>Move pane to new tab</span>
              <span>Drag header onto +</span>
            </div>
          </div>
          <div className="empty-actions">
            {!hasPinnedRoots && (
              <button className="primary-btn" onClick={onPinRoot}>
                <Plus size={13} /> Pin Folder
              </button>
            )}
            <button className="secondary-btn" onClick={onOpenNewFolder}>
              <FolderPlus size={13} /> New Folder & Launch
            </button>
          </div>
        </div>
      )}

      {domOrderedPanes.map((pane) => {
        const desc = api.panes.get(pane.kind);
        if (!desc) return null;

        const inActiveTab = pane.tabId === activeTabId;
        const isVisible =
          inActiveTab &&
          (effectiveMaximizedId ? pane.id === effectiveMaximizedId : !pane.minimized);
        const visibleIdx = inActiveTab ? (visibleOrderMap.get(pane.id) ?? 0) : 0;
        const isSwapTarget =
          workspaceDrop?.kind === 'swap' && workspaceDrop.targetId === pane.id;

        return (
          <React.Fragment key={pane.id}>
            {desc.render({
              pane,
              homeDir,
              keybindings,
              isVisible,
              isMaximized: effectiveMaximizedId === pane.id,
              isFocused: focusedId === pane.id,
              isSwapTarget,
              gridArea: isVisible ? gridAreaMap.get(pane.id) : undefined,
              gridOrder: visibleIdx,
              onFocus,
              onToggleMaximize,
              onMinimize,
              onClose,
              onDragStartPane,
              onDragEndPane,
            })}
          </React.Fragment>
        );
      })}
    </div>
  );
};
