import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useModuleApi, type BasePane } from '../../core';
import type { DropZone, WorkspaceTab } from '../../types';
import { moveTab } from './moveTab';

export const MAX_VISIBLE_PANES = 4;
const INITIAL_TAB_ID = 'tab_1';

export function makeWorkspaceId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export type BigSlot = NonNullable<WorkspaceTab['bigSlot']>;

// The workspace is always a 2x2 grid; areas are "row-start / col-start / row-end / col-end".
const AREA = {
  full: '1 / 1 / 3 / 3',
  left: '1 / 1 / 3 / 2',
  right: '1 / 2 / 3 / 3',
  top: '1 / 1 / 2 / 3',
  bottom: '2 / 1 / 3 / 3',
  tl: '1 / 1 / 2 / 2',
  tr: '1 / 2 / 2 / 3',
  bl: '2 / 1 / 3 / 2',
  br: '2 / 2 / 3 / 3',
} as const;

/** Grid areas for `count` visible panes, in visible order. */
export function layoutAreas(
  count: number,
  orientation: 'horizontal' | 'vertical',
  bigSlot: BigSlot
): string[] {
  if (count <= 1) return [AREA.full];
  if (count === 2) {
    return orientation === 'horizontal' ? [AREA.left, AREA.right] : [AREA.top, AREA.bottom];
  }
  if (count === 3) {
    // The big pane is first for left/top and last for right/bottom, matching edge drops.
    switch (bigSlot) {
      case 'left':
        return [AREA.left, AREA.tr, AREA.br];
      case 'right':
        return [AREA.tl, AREA.bl, AREA.right];
      case 'top':
        return [AREA.top, AREA.bl, AREA.br];
      case 'bottom':
        return [AREA.tl, AREA.tr, AREA.bottom];
    }
  }
  return [AREA.tl, AREA.tr, AREA.bl, AREA.br];
}

export type WorkspaceDropState =
  | { kind: 'edge'; zone: Exclude<DropZone, 'center'> }
  | { kind: 'swap'; targetId: string }
  | null;

/** Background additions don't take focus, switch tabs, or reflow the tab's layout. */
export interface AddOptions {
  background?: boolean;
}

export interface WorkspaceController<TPane extends BasePane = BasePane> {
  panesRef: React.MutableRefObject<TPane[]>;
  activeTabIdRef: React.MutableRefObject<string>;
  focusedIdRef: React.MutableRefObject<string | null>;
  setPanes: React.Dispatch<React.SetStateAction<TPane[]>>;
  setFocusedId: React.Dispatch<React.SetStateAction<string | null>>;
  addPane: (pane: TPane, opts?: AddOptions) => void;
  focusExistingPane: (paneId: string) => void;
  replacePane: (targetId: string, nextPane: TPane) => void;
  handleRenamePane: (id: string, nextLabel: string) => void;
  handleClose: (id: string) => void;
  createTabWithTitle: (title: string, opts?: AddOptions) => string;
  tabsRef: React.MutableRefObject<WorkspaceTab[]>;
  selectTab: (tabId: string) => void;
  renameTab: (tabId: string, title: string) => void;
}

export function useWorkspace<TPane extends BasePane>() {
  const api = useModuleApi();

  const [tabs, setTabs] = useState<WorkspaceTab[]>([{ id: INITIAL_TAB_ID, title: 'Tab 1' }]);
  const tabsRef = useRef<WorkspaceTab[]>(tabs);
  tabsRef.current = tabs;
  const [activeTabId, setActiveTabId] = useState<string>(INITIAL_TAB_ID);
  const activeTabIdRef = useRef<string>(activeTabId);
  activeTabIdRef.current = activeTabId;
  const [panes, setPanes] = useState<TPane[]>([]);
  // Latest panes for event handlers that must read state before deciding (confirm prompts).
  const panesRef = useRef<TPane[]>(panes);
  panesRef.current = panes;

  const [focusedId, setFocusedId] = useState<string | null>(null);
  const focusedIdRef = useRef<string | null>(focusedId);
  focusedIdRef.current = focusedId;
  const [maximizedId, setMaximizedId] = useState<string | null>(null);
  const [closingTabId, setClosingTabId] = useState<string | null>(null);
  const [draggingPaneId, setDraggingPaneId] = useState<string | null>(null);
  const [workspaceDrop, setWorkspaceDrop] = useState<WorkspaceDropState>(null);

  // Closing the window / quitting: let the main process ask before discarding unsaved edits
  // or stopping running CLI sessions (see 'will-prevent-unload' in electron/main.ts).
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const current = panesRef.current;
      const needsConfirm = current.some((p) => {
        const desc = api.panes.get(p.kind);
        return Boolean(desc?.isDirty?.(p) || desc?.isRunning?.(p));
      });
      if (needsConfirm) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [api]);

  // Notify modules when the focused pane changes.
  useEffect(() => {
    if (!focusedId) return;
    const focused = panes.find((p) => p.id === focusedId);
    if (!focused) return;
    const cwd = api.panes.get(focused.kind)?.getWorkingDir?.(focused) ?? undefined;
    api.events.emit('pane:focused', { paneId: focused.id, kind: focused.kind, cwd });
  }, [focusedId, panes, api]);

  const createEmptyTab = useCallback(() => {
    const newId = makeWorkspaceId('tab');
    setTabs((prev) => [...prev, { id: newId, title: `Tab ${prev.length + 1}` }]);
    setActiveTabId(newId);
    setMaximizedId(null);
    return newId;
  }, []);

  const createTabWithTitle = useCallback((title: string, opts?: AddOptions) => {
    const newId = makeWorkspaceId('tab');
    setTabs((prev) => [...prev, { id: newId, title }]);
    if (!opts?.background) {
      setActiveTabId(newId);
      setMaximizedId(null);
    }
    return newId;
  }, []);

  const selectTab = useCallback((tabId: string) => {
    setActiveTabId(tabId);
    setMaximizedId(null);
  }, []);

  const renameTab = useCallback((tabId: string, title: string) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, title: trimmed } : t)));
  }, []);

  const reorderTab = useCallback((tabId: string, beforeId: string | null) => {
    setTabs((prev) => moveTab(prev, tabId, beforeId));
  }, []);

  const addPane = useCallback((newPane: TPane, opts?: AddOptions) => {
    if (opts?.background) {
      setPanes((prev) => {
        const visibleInTab = prev.filter((p) => p.tabId === newPane.tabId && !p.minimized);
        return [...prev, { ...newPane, minimized: visibleInTab.length >= MAX_VISIBLE_PANES }];
      });
      return;
    }
    setMaximizedId(null);
    setFocusedId(newPane.id);
    // Place the new pane in the tall-left slot whenever the layout allows it (2 or 3 panes).
    setTabs((prev) =>
      prev.map((t) =>
        t.id === newPane.tabId ? { ...t, layoutOverride: 'horizontal', bigSlot: 'left' } : t
      )
    );
    setPanes((prev) => {
      const visibleInTab = prev.filter((p) => p.tabId === newPane.tabId && !p.minimized);
      let updated = prev;
      if (visibleInTab.length >= MAX_VISIBLE_PANES) {
        const toMinimize = visibleInTab[visibleInTab.length - 1].id;
        updated = prev.map((p) => (p.id === toMinimize ? { ...p, minimized: true } : p));
      }
      return [newPane, ...updated];
    });
  }, []);

  const focusExistingPane = useCallback((paneId: string) => {
    const existing = panesRef.current.find((p) => p.id === paneId);
    if (!existing) return;
    setMaximizedId(null);
    setActiveTabId(existing.tabId);
    setFocusedId(existing.id);
    if (!existing.minimized) return;
    setPanes((prev) => {
      const visibleInTab = prev.filter((p) => p.tabId === existing.tabId && !p.minimized);
      let next = prev;
      if (visibleInTab.length >= MAX_VISIBLE_PANES) {
        const toMinimize = visibleInTab[visibleInTab.length - 1].id;
        next = next.map((p) => (p.id === toMinimize ? { ...p, minimized: true } : p));
      }
      return next.map((p) => (p.id === existing.id ? { ...p, minimized: false } : p));
    });
  }, []);

  const replacePane = useCallback((targetId: string, nextPane: TPane) => {
    const target = panesRef.current.find((p) => p.id === targetId);
    setMaximizedId((prev) => (prev === targetId ? nextPane.id : null));
    setFocusedId(nextPane.id);
    setPanes((prev) => {
      let next = prev;
      if (target?.minimized) {
        const visibleInTab = prev.filter((p) => p.tabId === nextPane.tabId && !p.minimized);
        if (visibleInTab.length >= MAX_VISIBLE_PANES) {
          const toMinimize = visibleInTab[visibleInTab.length - 1].id;
          next = next.map((p) => (p.id === toMinimize ? { ...p, minimized: true } : p));
        }
      }
      return next.map((p) => (p.id === targetId ? nextPane : p));
    });
  }, []);

  const handleRenamePane = useCallback((id: string, nextLabel: string) => {
    setPanes((prev) => prev.map((p) => (p.id === id ? { ...p, label: nextLabel } : p)));
  }, []);

  const handleMinimize = useCallback((id: string) => {
    setMaximizedId((prev) => (prev === id ? null : prev));
    setPanes((prev) => prev.map((p) => (p.id === id ? { ...p, minimized: true } : p)));
  }, []);

  const handleRestore = useCallback((id: string) => {
    setMaximizedId(null);
    setFocusedId(id);
    setPanes((prev) => {
      const target = prev.find((p) => p.id === id);
      if (!target) return prev;
      const visibleInTab = prev.filter((p) => p.tabId === target.tabId && !p.minimized);
      let next = prev;
      if (visibleInTab.length >= MAX_VISIBLE_PANES) {
        const toMinimize = visibleInTab[visibleInTab.length - 1].id;
        next = next.map((p) => (p.id === toMinimize ? { ...p, minimized: true } : p));
      }
      return next.map((p) => (p.id === id ? { ...p, minimized: false } : p));
    });
  }, []);

  const handleToggleMaximize = useCallback((id: string) => {
    setMaximizedId((prev) => (prev === id ? null : id));
    setFocusedId(id);
  }, []);

  const handleClose = useCallback(
    (id: string) => {
      const target = panesRef.current.find((p) => p.id === id);
      if (target) {
        const desc = api.panes.get(target.kind);
        if (desc?.confirmClose && !desc.confirmClose(target)) {
          return;
        }
        desc?.onClose?.(target);
      }
      setPanes((prev) => prev.filter((p) => p.id !== id));
      setMaximizedId((prev) => (prev === id ? null : prev));
      const next = panesRef.current.filter((p) => p.id !== id && p.tabId === target?.tabId && !p.minimized).at(-1);
      setFocusedId((prev) => (prev === id ? (next?.id ?? null) : prev));
    },
    [api]
  );

  const handleDragStartPane = useCallback((id: string) => {
    setDraggingPaneId(id);
  }, []);

  const handleDragEndPane = useCallback(() => {
    setDraggingPaneId(null);
    setWorkspaceDrop(null);
  }, []);

  const handleWorkspaceEdgeDrop = useCallback(
    (sourceId: string, zone: Exclude<DropZone, 'center'>) => {
      // The dropped pane takes that edge: the big slot with three panes, a half with two.
      const nextLayout = zone === 'left' || zone === 'right' ? 'horizontal' : 'vertical';
      setTabs((prev) =>
        prev.map((t) =>
          t.id === activeTabId ? { ...t, layoutOverride: nextLayout, bigSlot: zone } : t
        )
      );

      setPanes((prev) => {
        const sourceIdx = prev.findIndex((p) => p.id === sourceId);
        if (sourceIdx === -1) return prev;
        const next = [...prev];
        const [moved] = next.splice(sourceIdx, 1);

        const visibleIndices: number[] = [];
        next.forEach((p, idx) => {
          if (p.tabId === activeTabId && !p.minimized) {
            visibleIndices.push(idx);
          }
        });

        if (visibleIndices.length === 0) {
          next.splice(sourceIdx, 0, moved);
          return next;
        }

        if (zone === 'left' || zone === 'top') {
          next.splice(visibleIndices[0], 0, moved);
        } else {
          next.splice(visibleIndices[visibleIndices.length - 1] + 1, 0, moved);
        }
        return next;
      });
    },
    [activeTabId]
  );

  const handleSwapPanes = useCallback((sourceId: string, targetId: string) => {
    if (sourceId === targetId) return;
    setPanes((prev) => {
      const sourceIdx = prev.findIndex((p) => p.id === sourceId);
      const targetIdx = prev.findIndex((p) => p.id === targetId);
      if (sourceIdx === -1 || targetIdx === -1) return prev;
      const next = [...prev];
      [next[sourceIdx], next[targetIdx]] = [next[targetIdx], next[sourceIdx]];
      return next;
    });
  }, []);

  const movePaneToTab = useCallback((paneId: string, targetTabId: string) => {
    setMaximizedId(null);
    setActiveTabId(targetTabId);
    setFocusedId(paneId);
    setPanes((prev) => {
      const visibleInTarget = prev.filter(
        (p) => p.tabId === targetTabId && !p.minimized && p.id !== paneId
      );
      let next = prev;
      if (visibleInTarget.length >= MAX_VISIBLE_PANES) {
        const toMinimize = visibleInTarget[0].id;
        next = next.map((p) => (p.id === toMinimize ? { ...p, minimized: true } : p));
      }
      return next.map((p) =>
        p.id === paneId ? { ...p, tabId: targetTabId, minimized: false } : p
      );
    });
  }, []);

  const handleDropPaneOnNewTab = useCallback(
    (paneId: string) => {
      const pane = panesRef.current.find((p) => p.id === paneId);
      const newTabId = makeWorkspaceId('tab');
      const title = pane?.label || `Tab ${tabs.length + 1}`;
      setTabs((prev) => [...prev, { id: newTabId, title }]);
      movePaneToTab(paneId, newTabId);
    },
    [tabs.length, movePaneToTab]
  );

  const closeTab = useCallback(
    (tabId: string) => {
      const currentTabs = tabsRef.current;
      if (currentTabs.length <= 1) return;
      const inTab = panesRef.current.filter((p) => p.tabId === tabId);
      for (const p of inTab) {
        api.panes.get(p.kind)?.onClose?.(p);
      }
      const idx = currentTabs.findIndex((t) => t.id === tabId);
      const nextTabs = currentTabs.filter((t) => t.id !== tabId);
      setPanes((prev) => prev.filter((p) => p.tabId !== tabId));
      setTabs((prev) => prev.filter((t) => t.id !== tabId));
      if (activeTabId === tabId) {
        const fallback = nextTabs[Math.max(0, idx - 1)] || nextTabs[0];
        if (fallback) setActiveTabId(fallback.id);
      }
      setMaximizedId(null);
    },
    [activeTabId, api]
  );

  // A tab with panes only asks; confirmCloseTab closes it once the user agrees.
  const requestCloseTab = useCallback(
    (tabId: string) => {
      if (tabsRef.current.length <= 1) return;
      if (panesRef.current.some((p) => p.tabId === tabId)) setClosingTabId(tabId);
      else closeTab(tabId);
    },
    [closeTab]
  );

  const cancelCloseTab = useCallback(() => setClosingTabId(null), []);

  const closeTabPrompt = useMemo(() => {
    const tab = tabs.find((t) => t.id === closingTabId);
    if (!tab) return null;
    const inTab = panes.filter((p) => p.tabId === tab.id);
    const dirtyPanes = inTab.filter((p) => Boolean(api.panes.get(p.kind)?.isDirty?.(p)));
    let message: string | undefined;
    if (dirtyPanes.length > 0) {
      message = `Unsaved changes in ${dirtyPanes.map((p) => `"${p.label}"`).join(', ')} will be discarded.`;
    } else if (inTab.length > 0) {
      message = `This also closes the ${inTab.length === 1 ? 'pane' : `${inTab.length} panes`} in it.`;
    }
    return { title: `Close "${tab.title}"?`, message, losesChanges: dirtyPanes.length > 0 };
  }, [closingTabId, tabs, panes, api]);

  const confirmCloseTab = useCallback(() => {
    setClosingTabId(null);
    if (closingTabId) closeTab(closingTabId);
  }, [closeTab, closingTabId]);

  const tabPaneCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const p of panes) {
      counts[p.tabId] = (counts[p.tabId] || 0) + 1;
    }
    return counts;
  }, [panes]);

  const activeTabPanes = useMemo(
    () => panes.filter((p) => p.tabId === activeTabId),
    [panes, activeTabId]
  );
  const visiblePanes = useMemo(
    () => activeTabPanes.filter((p) => !p.minimized),
    [activeTabPanes]
  );
  const minimizedPanes = useMemo(
    () => activeTabPanes.filter((p) => p.minimized),
    [activeTabPanes]
  );

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId),
    [tabs, activeTabId]
  );

  // Default: side-by-side (horizontal, tall pane on the left) unless the user edge-dropped vertically
  const activeLayout: 'horizontal' | 'vertical' = activeTab?.layoutOverride ?? 'horizontal';

  const effectiveMaximizedId =
    maximizedId && activeTabPanes.some((p) => p.id === maximizedId) ? maximizedId : null;
  const bigSlot: BigSlot =
    activeTab?.bigSlot ?? (activeLayout === 'vertical' ? 'top' : 'left');

  const gridAreaMap = useMemo(() => {
    const map = new Map<string, string>();
    if (effectiveMaximizedId) {
      map.set(effectiveMaximizedId, AREA.full);
      return map;
    }
    const shown = visiblePanes.slice(0, MAX_VISIBLE_PANES);
    const areas = layoutAreas(shown.length, activeLayout, bigSlot);
    shown.forEach((p, idx) => map.set(p.id, areas[idx]));
    return map;
  }, [effectiveMaximizedId, visiblePanes, activeLayout, bigSlot]);

  const visibleOrderMap = useMemo(() => {
    const map = new Map<string, number>();
    visiblePanes.forEach((p, idx) => map.set(p.id, idx));
    return map;
  }, [visiblePanes]);

  const controller = useMemo<WorkspaceController<TPane>>(
    () => ({
      panesRef,
      activeTabIdRef,
      focusedIdRef,
      setPanes,
      setFocusedId,
      addPane,
      focusExistingPane,
      replacePane,
      handleRenamePane,
      handleClose,
      createTabWithTitle,
      tabsRef,
      selectTab,
      renameTab,
    }),
    [addPane, focusExistingPane, replacePane, handleRenamePane, handleClose, createTabWithTitle, selectTab, renameTab]
  );

  return {
    controller,
    tabs,
    activeTabId,
    panes,
    panesRef,
    setPanes,
    focusedId,
    setFocusedId,
    maximizedId,
    setMaximizedId,
    effectiveMaximizedId,
    draggingPaneId,
    setDraggingPaneId,
    workspaceDrop,
    setWorkspaceDrop,
    tabPaneCounts,
    activeTabPanes,
    visiblePanes,
    minimizedPanes,
    gridAreaMap,
    visibleOrderMap,
    createEmptyTab,
    createTabWithTitle,
    selectTab,
    renameTab,
    reorderTab,
    requestCloseTab,
    cancelCloseTab,
    confirmCloseTab,
    closeTabPrompt,
    addPane,
    focusExistingPane,
    replacePane,
    handleRenamePane,
    handleMinimize,
    handleRestore,
    handleToggleMaximize,
    handleClose,
    handleDragStartPane,
    handleDragEndPane,
    handleWorkspaceEdgeDrop,
    handleSwapPanes,
    movePaneToTab,
    handleDropPaneOnNewTab,
  };
}
