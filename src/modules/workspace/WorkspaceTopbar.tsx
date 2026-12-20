import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ellipsis, Pencil, Plus, X } from 'lucide-react';
import type { PanelDescriptor } from '../../core';
import type { CliKind, WorkspaceTab } from '../../types';
import { CliIcon } from '../../components/CliIcons';
import { formatShortcut, type KeybindingsMap } from '../../keybindings';

interface WorkspaceTopbarProps {
  tabs: WorkspaceTab[];
  activeTabId: string;
  tabPaneCounts: Record<string, number>;
  effectiveMaximizedId: string | null;
  panels: PanelDescriptor[];
  rightPanel: string | null;
  keybindings: KeybindingsMap;
  onSelectTab: (tabId: string) => void;
  onRenameTab: (tabId: string, title: string) => void;
  onCloseTab: (tabId: string) => void;
  onCreateEmptyTab: () => void;
  onMovePaneToTab: (paneId: string, targetTabId: string) => void;
  onDropPaneOnNewTab: (paneId: string) => void;
  onLaunchCliInNewTab: (cliKind: CliKind) => void;
  onRestoreGrid: () => void;
  onOpenNewFolder: () => void;
  onToggleRightPanel: (panelId: string) => void;
}

export const WorkspaceTopbar: React.FC<WorkspaceTopbarProps> = ({
  tabs,
  activeTabId,
  tabPaneCounts,
  effectiveMaximizedId,
  panels,
  rightPanel,
  keybindings,
  onSelectTab,
  onRenameTab,
  onCloseTab,
  onCreateEmptyTab,
  onMovePaneToTab,
  onDropPaneOnNewTab,
  onLaunchCliInNewTab,
  onRestoreGrid,
  onOpenNewFolder,
  onToggleRightPanel,
}) => {
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTabTitle, setEditingTabTitle] = useState('');
  const [dragOverTabTarget, setDragOverTabTarget] = useState<string | null>(null);
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; tab: WorkspaceTab } | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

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
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
    return () => cancelAnimationFrame(raf);
  }, [editingTabId]);

  useEffect(() => {
    if (!tabMenu) return;
    const close = () => setTabMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [tabMenu]);

  return (
    <header
      className={`workspace-topbar${dragOverTabTarget === '__new__' ? ' drag-over-new' : ''}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('text/jscode-pane')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          setDragOverTabTarget('__new__');
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOverTabTarget((prev) => (prev === '__new__' ? null : prev));
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOverTabTarget(null);
        const paneId = e.dataTransfer.getData('text/jscode-pane');
        if (paneId) onDropPaneOnNewTab(paneId);
      }}
    >
      <div className="topbar-tabs">
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const isDragTarget = dragOverTabTarget === tab.id;
          const count = tabPaneCounts[tab.id] || 0;
          return (
            <div
              key={tab.id}
              className={`workspace-tab${isActive ? ' active' : ''}${
                isDragTarget ? ' drag-over' : ''
              }`}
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
                setTabMenu({ x: e.clientX, y: e.clientY, tab });
              }}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes('text/jscode-pane')) {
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
                const paneId = e.dataTransfer.getData('text/jscode-pane');
                if (paneId) onMovePaneToTab(paneId, tab.id);
              }}
              title="Double-click or right-click to rename, or drop a pane here"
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
              setDragOverTabTarget(null);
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
        <button
          className="text-btn"
          onClick={onOpenNewFolder}
          title={`Create a new folder and launch a CLI inside it (${formatShortcut(keybindings.newFolderLaunch)})`}
        >
          Launch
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
                className={`text-btn${rightPanel === panel.id ? ' active' : ''}`}
                onClick={() => onToggleRightPanel(panel.id)}
                title={title}
              >
                {panel.title}
              </button>
            );
          })}
        </div>
      </div>
      {tabMenu &&
        createPortal(
          <div
            className="context-menu"
            style={{
              left: Math.min(tabMenu.x, window.innerWidth - 180),
              top: Math.min(tabMenu.y, window.innerHeight - 100),
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <button
              className="context-menu-item"
              onClick={() => {
                const target = tabMenu.tab;
                setTabMenu(null);
                startTabRename(target);
              }}
            >
              <Pencil size={12} style={{ color: '#a1a1aa' }} />
              Rename tab...
            </button>
            {tabs.length > 1 && (
              <button
                className="context-menu-item danger"
                onClick={() => {
                  const targetId = tabMenu.tab.id;
                  setTabMenu(null);
                  onCloseTab(targetId);
                }}
              >
                <X size={12} />
                Close tab
              </button>
            )}
          </div>,
          document.body
        )}
    </header>
  );
};
