import React, { useEffect, useRef, useState } from 'react';
import { Bot, Ellipsis, PanelLeftOpen, Plus, Rocket, X } from 'lucide-react';
import type { PanelDescriptor } from '../../core';
import type { CliKind, WorkspaceTab } from '../../types';
import { CliIcon } from '../../components/CliIcons';
import { formatShortcut, type KeybindingsMap } from '../../keybindings';

interface WorkspaceTopbarProps {
  tabs: WorkspaceTab[];
  activeTabId: string;
  overseerOpen: boolean;
  overseerName: string;
  overseerIcon?: string;
  tabPaneCounts: Record<string, number>;
  effectiveMaximizedId: string | null;
  panels: PanelDescriptor[];
  openPanels: string[];
  sidebarCollapsed: boolean;
  keybindings: KeybindingsMap;
  onToggleSidebar: () => void;
  onSelectOverseer: () => void;
  onSelectTab: (tabId: string) => void;
  onRenameTab: (tabId: string, title: string) => void;
  onCloseTab: (tabId: string) => void;
  onCreateEmptyTab: () => void;
  /** Moves a tab in front of another, or to the end for null. */
  onReorderTab: (tabId: string, beforeId: string | null) => void;
  onMovePaneToTab: (paneId: string, targetTabId: string) => void;
  onDropPaneOnNewTab: (paneId: string) => void;
  onLaunchCliInNewTab: (cliKind: CliKind) => void;
  onRestoreGrid: () => void;
  onOpenNewFolder: () => void;
  onToggleRightPanel: (panelId: string) => void;
  /** The dev servers button and its popover. */
  servers?: React.ReactNode;
}

export const WorkspaceTopbar: React.FC<WorkspaceTopbarProps> = ({
  tabs,
  activeTabId,
  overseerOpen,
  overseerName,
  overseerIcon,
  tabPaneCounts,
  effectiveMaximizedId,
  panels,
  openPanels,
  sidebarCollapsed,
  keybindings,
  onToggleSidebar,
  onSelectOverseer,
  onSelectTab,
  onRenameTab,
  onCloseTab,
  onCreateEmptyTab,
  onReorderTab,
  onMovePaneToTab,
  onDropPaneOnNewTab,
  onLaunchCliInNewTab,
  onRestoreGrid,
  onOpenNewFolder,
  onToggleRightPanel,
  servers,
}) => {
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTabTitle, setEditingTabTitle] = useState('');
  const [dragOverTabTarget, setDragOverTabTarget] = useState<string | null>(null);
  /** Where the dragged tab would go. */
  const [tabDrop, setTabDrop] = useState<{ beforeId: string | null } | null>(null);
  const [draggedTabId, setDraggedTabId] = useState<string | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const tabsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    tabsRef.current?.querySelector('.workspace-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId, overseerOpen]);

  const dropTab = () => {
    if (draggedTabId && tabDrop) onReorderTab(draggedTabId, tabDrop.beforeId);
    setTabDrop(null);
    setDraggedTabId(null);
  };

  const startTabRename = (tab: WorkspaceTab) => {
    setEditingTabId(tab.id);
    setEditingTabTitle(tab.title);
  };

  const commitTabRename = () => {
    if (!editingTabId) return;
    onRenameTab(editingTabId, editingTabTitle);
    setEditingTabId(null);
  };

  useEffect(() => {
    if (!editingTabId) return;
    const raf = requestAnimationFrame(() => {
      const input = renameInputRef.current;
      if (!input) return;
      input.focus();
      const len = input.value.length;
      input.setSelectionRange(len, len);
    });
    return () => cancelAnimationFrame(raf);
  }, [editingTabId]);

  return (
    <header
      className={`workspace-topbar${dragOverTabTarget === '__new__' ? ' drag-over-new' : ''}`}
      onDragOver={(e) => {
        if (draggedTabId) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          // Left of the tabs is the overseer, which stays first.
          setTabDrop({ beforeId: null });
        } else if (e.dataTransfer.types.includes('text/jscode-pane')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          setDragOverTabTarget('__new__');
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOverTabTarget((prev) => (prev === '__new__' ? null : prev));
          setTabDrop(null);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOverTabTarget(null);
        if (draggedTabId) {
          dropTab();
          return;
        }
        const paneId = e.dataTransfer.getData('text/jscode-pane');
        if (paneId) onDropPaneOnNewTab(paneId);
      }}
    >
      <div className="topbar-tabs" ref={tabsRef}>
        {sidebarCollapsed && (
          <div className="sidebar-brand-group topbar-brand-group">
            <span className="app-brand">JS Code</span>
            <button
              className="icon-btn topbar-sidebar-btn"
              onClick={onToggleSidebar}
              title={`Show sidebar (${formatShortcut(keybindings.toggleSidebar)})`}
            >
              <PanelLeftOpen size={18} />
            </button>
          </div>
        )}
        <div
          className={`workspace-tab workspace-tab-overseer${overseerOpen ? ' active' : ''}`}
          onClick={onSelectOverseer}
          title={overseerOpen ? `${overseerName} (click to return to workspace)` : `Open ${overseerName}`}
        >
          <span className="workspace-tab-overseer-icon" aria-hidden="true">
            {overseerIcon ? (
              <img src={overseerIcon} alt="" className="workspace-tab-overseer-img" />
            ) : (
              <Bot size={13} />
            )}
          </span>
          <span className="workspace-tab-title">{overseerName}</span>
        </div>

        {tabs.map((tab, index) => {
          const isActive = !overseerOpen && tab.id === activeTabId;
          const isDragTarget = dragOverTabTarget === tab.id;
          const count = tabPaneCounts[tab.id] || 0;
          return (
            <div
              key={tab.id}
              className={`workspace-tab${isActive ? ' active' : ''}${
                isDragTarget ? ' drag-over' : ''
              }${draggedTabId === tab.id ? ' dragging' : ''}${
                tabDrop?.beforeId === tab.id ? ' insert-before' : ''
              }${tabDrop?.beforeId === null && index === tabs.length - 1 ? ' insert-after' : ''}`}
              draggable={editingTabId !== tab.id}
              onDragStart={(e) => {
                e.dataTransfer.setData('text/jscode-tab', tab.id);
                e.dataTransfer.effectAllowed = 'move';
                setDraggedTabId(tab.id);
              }}
              onDragEnd={() => {
                setDraggedTabId(null);
                setTabDrop(null);
              }}
              onClick={() => {
                if (editingTabId !== tab.id) onSelectTab(tab.id);
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                startTabRename(tab);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                startTabRename(tab);
              }}
              onDragOver={(e) => {
                if (draggedTabId) {
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = 'move';
                  const box = e.currentTarget.getBoundingClientRect();
                  const inFront = e.clientX < box.left + box.width / 2;
                  setTabDrop({ beforeId: inFront ? tab.id : (tabs[index + 1]?.id ?? null) });
                } else if (e.dataTransfer.types.includes('text/jscode-pane')) {
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = 'move';
                  setDragOverTabTarget(tab.id);
                }
              }}
              onDragLeave={(e) => {
                e.stopPropagation();
                setDragOverTabTarget((prev) => (prev === tab.id ? null : prev));
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setDragOverTabTarget(null);
                if (draggedTabId) {
                  dropTab();
                  return;
                }
                const paneId = e.dataTransfer.getData('text/jscode-pane');
                if (paneId) onMovePaneToTab(paneId, tab.id);
              }}
              title={`${tab.title}\nDrag to reorder, double-click to rename, or drop a pane here`}
            >
              {editingTabId === tab.id ? (
                <input
                  ref={renameInputRef}
                  className="tab-rename-input"
                  autoFocus
                  value={editingTabTitle}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onChange={(e) => setEditingTabTitle(e.target.value)}
                  onBlur={commitTabRename}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitTabRename();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setEditingTabId(null);
                    }
                  }}
                />
              ) : (
                <span className="workspace-tab-title">{tab.title}</span>
              )}
              {count > 0 && <span className="workspace-tab-count">{count}</span>}
              {tabs.length > 1 && (
                <button
                  className="workspace-tab-close"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                  title="Close tab"
                >
                  <X size={11} />
                </button>
              )}
            </div>
          );
        })}

        <div className="new-tab-wrapper">
          <button
            className={`workspace-tab-add${dragOverTabTarget === '__new__' ? ' drag-over' : ''}`}
            onClick={onCreateEmptyTab}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('text/jscode-pane')) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                setDragOverTabTarget('__new__');
              }
            }}
            onDragLeave={() =>
              setDragOverTabTarget((prev) => (prev === '__new__' ? null : prev))
            }
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setDragOverTabTarget(null);
              if (draggedTabId) {
                dropTab();
                return;
              }
              const paneId = e.dataTransfer.getData('text/jscode-pane');
              if (paneId) onDropPaneOnNewTab(paneId);
            }}
            title={`New tab (${formatShortcut(keybindings.newTab)}) — or drag any terminal header here`}
          >
            <Plus size={14} />
          </button>
          <div className="new-tab-launchers">
            <button
              className="cli-mini-btn agy"
              title="New tab with agy (pick folder)"
              onClick={() => onLaunchCliInNewTab('agy')}
            >
              <CliIcon kind="agy" size={14} />
            </button>
            <button
              className="cli-mini-btn claude"
              title="New tab with claude (pick folder)"
              onClick={() => onLaunchCliInNewTab('claude')}
            >
              <CliIcon kind="claude" size={14} />
            </button>
            <button
              className="cli-mini-btn codex"
              title="New tab with codex (pick folder)"
              onClick={() => onLaunchCliInNewTab('codex')}
            >
              <CliIcon kind="codex" size={14} />
            </button>
            <button
              className="cli-mini-btn shell"
              title="New tab with terminal (pick folder)"
              onClick={() => onLaunchCliInNewTab('shell')}
            >
              <CliIcon kind="shell" size={12} />
            </button>
            <button
              className="cli-mini-btn custom"
              title="New tab with custom command (pick folder)"
              onClick={() => onLaunchCliInNewTab('custom')}
            >
              <Ellipsis size={13} />
            </button>
          </div>
        </div>
      </div>

      <div className="topbar-right">
        {effectiveMaximizedId && (
          <button className="text-btn" onClick={onRestoreGrid}>
            Restore Grid
          </button>
        )}
        {servers}
        <button
          className="icon-btn"
          onClick={onOpenNewFolder}
          aria-label="Launch"
          title={`Create a new folder and launch a CLI inside it (${formatShortcut(keybindings.newFolderLaunch)})`}
        >
          <Rocket size={15} />
        </button>
        <div className="panel-switcher" role="group" aria-label="Side panels">
          {panels.map((panel) => {
            const shortcut = panel.shortcutAction
              ? formatShortcut(keybindings[panel.shortcutAction])
              : '';
            const title = panel.tooltip
              ? shortcut
                ? `${panel.tooltip} (${shortcut})`
                : panel.tooltip
              : panel.title;
            return (
              <button
                key={panel.id}
                className={`icon-btn${openPanels.includes(panel.id) ? ' active' : ''}`}
                onClick={() => onToggleRightPanel(panel.id)}
                title={title}
                aria-label={panel.title}
                aria-pressed={openPanels.includes(panel.id)}
              >
                <panel.icon size={15} />
                {panel.Badge && <panel.Badge />}
              </button>
            );
          })}
        </div>
      </div>
    </header>
  );
};
