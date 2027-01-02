import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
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
  const gridRef = useRef<HTMLDivElement | null>(null);
  const prevRectsRef = useRef<Map<string, DOMRect>>(new Map());
  const prevTabRef = useRef<string>(activeTabId);
  const activeAnimsRef = useRef<Map<string, Animation>>(new Map());

  // Keep DOM order stable by creation time so swapping, edge-dropping, or prepending panes
  // only updates CSS grid-area/order and never moves DOM nodes (which resets scrollTop in Chromium).
  const domOrderedPanes = useMemo(
    () => [...panes].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)),
    [panes]
  );

  const layoutKey = useMemo(() => {
    const parts = visiblePanes
      .map((p) => `${p.id}:${gridAreaMap.get(p.id) ?? ''}:${visibleOrderMap.get(p.id) ?? 0}`)
      .sort();
    return `${activeTabId}|${effectiveMaximizedId ?? ''}|${parts.join(',')}`;
  }, [activeTabId, effectiveMaximizedId, visiblePanes, gridAreaMap, visibleOrderMap]);

  // Keep stored pane rects fresh when the grid resizes (window resize, sidebar toggle)
  // so the next rearrange animates from the true resting positions.
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const ro = new ResizeObserver(() => {
      const next = new Map<string, DOMRect>();
      for (const el of grid.querySelectorAll<HTMLElement>('[data-pane-id]')) {
        const id = el.dataset.paneId;
        if (!id || el.classList.contains('hidden-pane')) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) next.set(id, rect);
      }
      prevRectsRef.current = next;
    });
    ro.observe(grid);
    return () => ro.disconnect();
  }, []);

  // FLIP animation whenever panes rearrange (swap, edge-drop, open/close, minimize/maximize).
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;

    const sameTab = prevTabRef.current === activeTabId;
    const prevRects = prevRectsRef.current;
    prevTabRef.current = activeTabId;

    // Cancel any in-flight animations before reading final layout rects.
    for (const anim of activeAnimsRef.current.values()) {
      anim.cancel();
    }
    activeAnimsRef.current.clear();

    const nextRects = new Map<string, DOMRect>();
    const els: { id: string; el: HTMLElement; rect: DOMRect }[] = [];
    for (const el of grid.querySelectorAll<HTMLElement>('[data-pane-id]')) {
      const id = el.dataset.paneId;
      if (!id || el.classList.contains('hidden-pane')) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        nextRects.set(id, rect);
        els.push({ id, el, rect });
      }
    }

    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (sameTab && !reduceMotion && prevRects.size > 0) {
      for (const { id, el, rect } of els) {
        const prev = prevRects.get(id);
        if (prev) {
          const dx = prev.left - rect.left;
          const dy = prev.top - rect.top;
          const sx = prev.width / rect.width;
          const sy = prev.height / rect.height;
          if (
            Math.abs(dx) > 1 ||
            Math.abs(dy) > 1 ||
            Math.abs(sx - 1) > 0.01 ||
            Math.abs(sy - 1) > 0.01
          ) {
            const anim = el.animate(
              [
                {
                  transformOrigin: 'top left',
                  transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`,
                },
                {
                  transformOrigin: 'top left',
                  transform: 'none',
                },
              ],
              { duration: 190, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
            );
            activeAnimsRef.current.set(id, anim);
            anim.onfinish = () => activeAnimsRef.current.delete(id);
          }
        } else {
          const anim = el.animate(
            [
              { opacity: 0.55, transform: 'scale(0.97)' },
              { opacity: 1, transform: 'none' },
            ],
            { duration: 160, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
          );
          activeAnimsRef.current.set(id, anim);
          anim.onfinish = () => activeAnimsRef.current.delete(id);
        }
      }
    }

    prevRectsRef.current = nextRects;
  }, [layoutKey, activeTabId]);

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
      ref={gridRef}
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
          <div className="workspace-empty-card">
            <div className="empty-shortcuts">
              <div className="empty-shortcut-row">
                <span>Launch</span>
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
                  <Plus size={13} /> New Workspace
                </button>
              )}
              <button className="secondary-btn" onClick={onOpenNewFolder}>
                <FolderPlus size={13} /> Launch
              </button>
            </div>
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
