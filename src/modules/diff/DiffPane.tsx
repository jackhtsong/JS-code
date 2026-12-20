import React, { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';
import {
  FileDiff,
  FileCode2,
  RotateCw,
  Maximize2,
  Minimize2,
  Minus,
  X,
} from 'lucide-react';
import { useModuleApi } from '../../core';
import { DiffSession } from '../../types';

interface DiffPaneProps {
  session: DiffSession;
  isVisible: boolean;
  isMaximized: boolean;
  isFocused: boolean;
  isSwapTarget: boolean;
  gridArea: string | undefined;
  gridOrder: number;
  onFocus: (id: string) => void;
  onToggleMaximize: (id: string) => void;
  onMinimize: (id: string) => void;
  onClose: (id: string) => void;
  onDragStartPane: (id: string) => void;
  onDragEndPane: () => void;
}

function statusColor(status: DiffSession['status']): string {
  switch (status) {
    case 'A':
    case '?':
      return '#4ade80';
    case 'D':
      return '#f87171';
    case 'R':
      return '#60a5fa';
    default:
      return '#fbbf24';
  }
}

export const DiffPane: React.FC<DiffPaneProps> = ({
  session,
  isVisible,
  isMaximized,
  isFocused,
  isSwapTarget,
  gridArea,
  gridOrder,
  onFocus,
  onToggleMaximize,
  onMinimize,
  onClose,
  onDragStartPane,
  onDragEndPane,
}) => {
  const api = useModuleApi();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const scrollPosRef = useRef<{ top: number; left: number }>({ top: 0, left: 0 });
  const [diffText, setDiffText] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (!isVisible || !bodyRef.current) return;
    bodyRef.current.scrollTop = scrollPosRef.current.top;
    bodyRef.current.scrollLeft = scrollPosRef.current.left;
  }, [isVisible, isMaximized, gridArea, gridOrder]);

  const loadDiff = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await api.host.git.getFileDiff({
      repoRoot: session.repoRoot,
      relPath: session.relPath,
      status: session.status,
    });
    setLoading(false);
    if (!res.ok) {
      setError(res.error || 'Failed to load diff');
    } else {
      setDiffText(res.diff);
    }
  }, [api, session.repoRoot, session.relPath, session.status]);

  useEffect(() => {
    loadDiff();
  }, [loadDiff]);

  const handleDragStart = (e: React.DragEvent) => {
    e.dataTransfer.setData('text/jscode-pane', session.id);
    e.dataTransfer.effectAllowed = 'move';
    onDragStartPane(session.id);
  };

  const lines = diffText ? diffText.split('\n') : [];
  let inHunk = false;

  return (
    <div
      data-pane-id={session.id}
      className={`terminal-pane${!isVisible ? ' hidden-pane' : ''}${isFocused ? ' focused' : ''}${isSwapTarget ? ' drag-over' : ''}`}
      style={{ order: gridOrder, gridArea }}
      onMouseDown={() => onFocus(session.id)}
    >
      <div
        className="pane-header"
        draggable
        onDragStart={handleDragStart}
        onDragEnd={onDragEndPane}
        title="Drag header to reorder"
      >
        <div className="pane-header-left">
          <span className="pane-cli-mark" style={{ color: statusColor(session.status) }}>
            <FileDiff size={14} />
          </span>
          <span className="pane-label" style={{ cursor: 'default' }}>
            {session.label}
          </span>
          <span className="pane-inline-meta" style={{ color: statusColor(session.status) }}>
            diff
          </span>
          <span className="pane-cwd" title={session.absPath}>
            {session.relPath}
          </span>
        </div>

        <div className="pane-actions">
          {session.status !== 'D' && (
            <button
              className="icon-btn"
              onClick={(e) => {
                e.stopPropagation();
                api.files.open(session.absPath);
              }}
              title="Open file in editor"
            >
              <FileCode2 size={13} />
            </button>
          )}
          <button
            className="icon-btn"
            onClick={(e) => {
              e.stopPropagation();
              loadDiff();
            }}
            title="Refresh diff"
          >
            <RotateCw size={12} className={loading ? 'spin' : undefined} />
          </button>
          <button
            className="icon-btn"
            onClick={(e) => {
              e.stopPropagation();
              onMinimize(session.id);
            }}
            title="Minimize to tray"
          >
            <Minus size={13} />
          </button>
          <button
            className="icon-btn"
            onClick={(e) => {
              e.stopPropagation();
              onToggleMaximize(session.id);
            }}
            title={isMaximized ? 'Restore grid' : 'Maximize'}
          >
            {isMaximized ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
          </button>
          <button
            className="icon-btn"
            onClick={(e) => {
              e.stopPropagation();
              onClose(session.id);
            }}
            title="Close diff"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      <div
        className="diff-body"
        ref={bodyRef}
        onScroll={(e) => {
          if (!isVisible || !e.currentTarget.clientHeight) return;
          scrollPosRef.current = {
            top: e.currentTarget.scrollTop,
            left: e.currentTarget.scrollLeft,
          };
        }}
      >
        {loading && !diffText && <div className="gh-status-msg">Loading diff...</div>}
        {error && (
          <div className="gh-status-msg" style={{ color: '#fca5a5' }}>
            {error}
          </div>
        )}
        {!error && (
          <div className="diff-lines">
            {lines.map((line, i) => {
              let cls = 'diff-line';
              if (line.startsWith('diff --git')) {
                inHunk = false;
              }
              // File headers ("---"/"+++", "index ...") only appear before the first hunk of a file;
              // inside a hunk, a line like "--- old comment" is a removed line.
              if (
                !inHunk &&
                (line.startsWith('+++') ||
                  line.startsWith('---') ||
                  line.startsWith('diff --git') ||
                  line.startsWith('index '))
              ) {
                cls += ' meta';
              } else if (line.startsWith('@@')) {
                inHunk = true;
                cls += ' hunk';
              } else if (line.startsWith('+')) {
                cls += ' add';
              } else if (line.startsWith('-')) {
                cls += ' del';
              }
              return (
                <div key={i} className={cls}>
                  {line || ' '}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
