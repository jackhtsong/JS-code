import React, { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';
import { EditorState, Extension, Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import {
  deleteGroupBackward,
  deleteGroupForward,
  deleteLine,
  indentWithTab,
  toggleComment,
  moveLineUp,
  moveLineDown,
  copyLineUp,
  copyLineDown,
  undo,
  redo,
} from '@codemirror/commands';
import { basicSetup } from 'codemirror';
import { oneDark } from '@codemirror/theme-one-dark';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { json } from '@codemirror/lang-json';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { markdown } from '@codemirror/lang-markdown';
import { rust } from '@codemirror/lang-rust';
import { go } from '@codemirror/lang-go';
import { sql } from '@codemirror/lang-sql';
import { yaml } from '@codemirror/lang-yaml';
import { cpp } from '@codemirror/lang-cpp';
import {
  FileCode2,
  Save,
  RotateCw,
  Maximize2,
  Minimize2,
  Minus,
  X,
  Check,
  ExternalLink,
} from 'lucide-react';
import { useModuleApi } from '../../core';
import { EditorSession } from '../../types';
import { KeybindingsMap, formatShortcut, matchesShortcut } from '../../keybindings';
import { formatShortPath } from '../../paths';
import { clampEditorPosition } from './editorJump';

interface EditorPaneProps {
  session: EditorSession;
  homeDir: string;
  keybindings: KeybindingsMap;
  isVisible: boolean;
  isMaximized: boolean;
  isFocused: boolean;
  isSwapTarget: boolean;
  gridArea: string | undefined;
  gridOrder: number;
  onFocus: (id: string) => void;
  onDirtyChange: (id: string, dirty: boolean) => void;
  onToggleMaximize: (id: string) => void;
  onMinimize: (id: string) => void;
  onClose: (id: string) => void;
  onDragStartPane: (id: string) => void;
  onDragEndPane: () => void;
}

interface LangInfo {
  label: string;
  color: string;
  ext: Extension | null;
}

function detectLanguage(filePath: string): LangInfo {
  const lower = filePath.toLowerCase();
  const ext = lower.split('.').pop() || '';
  switch (ext) {
    case 'ts':
      return { label: 'TS', color: '#60a5fa', ext: javascript({ typescript: true }) };
    case 'tsx':
      return { label: 'TSX', color: '#60a5fa', ext: javascript({ typescript: true, jsx: true }) };
    case 'js':
    case 'mjs':
    case 'cjs':
      return { label: 'JS', color: '#fbbf24', ext: javascript() };
    case 'jsx':
      return { label: 'JSX', color: '#fbbf24', ext: javascript({ jsx: true }) };
    case 'py':
      return { label: 'PY', color: '#38bdf8', ext: python() };
    case 'json':
    case 'jsonc':
      return { label: 'JSON', color: '#f59e0b', ext: json() };
    case 'html':
    case 'htm':
      return { label: 'HTML', color: '#fb923c', ext: html() };
    case 'css':
    case 'scss':
      return { label: 'CSS', color: '#818cf8', ext: css() };
    case 'md':
    case 'mdx':
      return { label: 'MD', color: '#a78bfa', ext: markdown() };
    case 'rs':
      return { label: 'RUST', color: '#f97316', ext: rust() };
    case 'go':
      return { label: 'GO', color: '#22d3ee', ext: go() };
    case 'sql':
      return { label: 'SQL', color: '#34d399', ext: sql() };
    case 'yml':
    case 'yaml':
      return { label: 'YAML', color: '#f472b6', ext: yaml() };
    case 'c':
    case 'h':
    case 'cpp':
    case 'hpp':
    case 'cc':
      return { label: 'C++', color: '#60a5fa', ext: cpp() };
    default:
      return { label: ext ? ext.toUpperCase().slice(0, 6) : 'TXT', color: '#a1a1aa', ext: null };
  }
}

const jscodeEditorTheme = EditorView.theme(
  {
    '&': {
      height: '100%',
      backgroundColor: '#171717 !important',
      color: '#e4e4e7',
      fontSize: '13.5px',
      fontFamily: 'var(--font-mono)',
    },
    '.cm-scroller': {
      overflow: 'auto',
      backgroundColor: '#171717 !important',
      fontFamily: 'var(--font-mono)',
      lineHeight: '1.5',
    },
    '.cm-content': {
      caretColor: '#ffffff',
      padding: 'var(--pane-pad-y) 0',
    },
    '.cm-line': {
      padding: '0 var(--pane-pad-x)',
    },
    '.cm-gutters': {
      backgroundColor: '#141414 !important',
      borderRight: '1px solid rgba(255, 255, 255, 0.07) !important',
      color: '#71717a',
      paddingLeft: '4px',
      paddingRight: '4px',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'rgba(255, 255, 255, 0.06) !important',
      color: '#e4e4e7',
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(255, 255, 255, 0.045) !important',
    },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
      backgroundColor: 'rgba(255, 255, 255, 0.16) !important',
    },
    '.cm-cursor': {
      borderLeftColor: '#ffffff',
    },
    '&.cm-focused': {
      outline: 'none',
    },
  },
  { dark: true }
);

export const EditorPane: React.FC<EditorPaneProps> = ({
  session,
  homeDir,
  keybindings,
  isVisible,
  isMaximized,
  isFocused,
  isSwapTarget,
  gridArea,
  gridOrder,
  onFocus,
  onDirtyChange,
  onToggleMaximize,
  onMinimize,
  onClose,
  onDragStartPane,
  onDragEndPane,
}) => {
  const { host, events } = useModuleApi();
  const mountRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const savedContentRef = useRef<string>('');
  const saveFnRef = useRef<() => Promise<void>>(async () => {});
  const keybindingsRef = useRef<KeybindingsMap>(keybindings);
  const isVisibleRef = useRef(isVisible);
  isVisibleRef.current = isVisible;
  const scrollPosRef = useRef<{ top: number; left: number }>({ top: 0, left: 0 });
  const scrollCleanupRef = useRef<(() => void) | null>(null);
  const targetLineRef = useRef<number | undefined>(session.targetLine);
  targetLineRef.current = session.targetLine;
  const targetColumnRef = useRef<number | undefined>(session.targetColumn);
  targetColumnRef.current = session.targetColumn;
  const jumpSeqRef = useRef<number | undefined>(session.jumpSeq);
  jumpSeqRef.current = session.jumpSeq;
  const handledJumpSeqRef = useRef<number | undefined>(undefined);

  const jumpToTarget = useCallback(
    (view: EditorView, targetLine: number, targetColumn?: number) => {
      const { lineNumber } = clampEditorPosition(view.state.doc.lines, 0, targetLine, targetColumn);
      const line = view.state.doc.line(lineNumber);
      const { columnOffset } = clampEditorPosition(
        view.state.doc.lines,
        line.length,
        targetLine,
        targetColumn
      );
      const pos = line.from + columnOffset;
      view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: 'center' }),
      });
      view.focus();
      const scroller = view.scrollDOM;
      scrollPosRef.current = { top: scroller.scrollTop, left: scroller.scrollLeft };
      requestAnimationFrame(() => {
        if (viewRef.current === view) {
          scrollPosRef.current = { top: scroller.scrollTop, left: scroller.scrollLeft };
        }
      });
    },
    []
  );

  useEffect(() => {
    keybindingsRef.current = keybindings;
  }, [keybindings]);

  // Load errors replace the editor; save errors are shown above it so unsaved text stays reachable.
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [justSaved, setJustSaved] = useState(false);
  const [copied, setCopied] = useState(false);

  const lang = detectLanguage(session.filePath);

  const handleSave = useCallback(async () => {
    const view = viewRef.current;
    if (!view) return;
    const text = view.state.doc.toString();
    const res = await host.fs.writeFile(session.filePath, text);
    if (res.ok) {
      setSaveError(null);
      savedContentRef.current = text;
      // The user may have kept typing while the write was in flight.
      onDirtyChange(session.id, view.state.doc.toString() !== text);
      events.emit('fs:saved', { path: session.filePath });
      setJustSaved(true);
      setTimeout(() => setJustSaved(false), 1200);
    } else {
      setSaveError(res.error || 'Failed to save file');
    }
  }, [host, events, session.filePath, session.id, onDirtyChange]);

  useEffect(() => {
    saveFnRef.current = handleSave;
  }, [handleSave]);

  const loadFile = useCallback(async () => {
    setLoading(true);
    setError(null);
    setSaveError(null);
    const docBefore = viewRef.current?.state.doc;
    const res = await host.fs.readFile(session.filePath);
    setLoading(false);
    if (!res.ok) {
      setError(res.error || 'Failed to read file');
      return;
    }
    const content = res.content ?? '';
    savedContentRef.current = content;

    // The user may have typed while the file was being read.
    const openView = viewRef.current;
    if (
      openView &&
      docBefore &&
      !openView.state.doc.eq(docBefore) &&
      !window.confirm('You made changes while this file was reloading. Discard them?')
    ) {
      onDirtyChange(session.id, openView.state.doc.toString() !== content);
      return;
    }
    onDirtyChange(session.id, false);

    if (viewRef.current) {
      viewRef.current.dispatch({
        changes: { from: 0, to: viewRef.current.state.doc.length, insert: content },
      });
      return;
    }

    const container = mountRef.current;
    if (!container) return;

    const extensions: Extension[] = [
      basicSetup,
      oneDark,
      jscodeEditorTheme,
      Prec.highest(
        EditorView.domEventHandlers({
          keydown(e, view) {
            const isBackspace = e.key === 'Backspace' || e.code === 'Backspace';
            const lowerKey = e.key.toLowerCase();
            if (matchesShortcut(e, keybindingsRef.current.saveFile)) {
              e.preventDefault();
              e.stopPropagation();
              saveFnRef.current();
              return true;
            }
            if (
              matchesShortcut(e, keybindingsRef.current.deleteWord) ||
              (isBackspace && e.altKey && !e.metaKey && !e.shiftKey)
            ) {
              e.preventDefault();
              e.stopPropagation();
              deleteGroupBackward(view);
              return true;
            }
            if (matchesShortcut(e, keybindingsRef.current.deleteLine)) {
              e.preventDefault();
              e.stopPropagation();
              deleteLine(view);
              return true;
            }
            // Explicit Cmd/Ctrl+Z and Cmd/Ctrl+Shift+Z undo/redo
            if ((e.metaKey || e.ctrlKey) && !e.altKey && lowerKey === 'z') {
              e.preventDefault();
              e.stopPropagation();
              if (e.shiftKey) redo(view);
              else undo(view);
              return true;
            }
            return false;
          },
        })
      ),
      Prec.highest(
        keymap.of([
          {
            key: 'Mod-s',
            preventDefault: true,
            run: () => {
              saveFnRef.current();
              return true;
            },
          },
          { key: 'Mod-Delete', run: deleteGroupForward },
          { key: 'Alt-Delete', run: deleteGroupForward },
          { key: 'Mod-Shift-k', run: deleteLine },
          { key: 'Mod-/', run: toggleComment },
          { key: 'Alt-ArrowUp', run: moveLineUp },
          { key: 'Alt-ArrowDown', run: moveLineDown },
          { key: 'Shift-Alt-ArrowUp', run: copyLineUp },
          { key: 'Shift-Alt-ArrowDown', run: copyLineDown },
          indentWithTab,
        ])
      ),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          const isDirty = update.state.doc.toString() !== savedContentRef.current;
          onDirtyChange(session.id, isDirty);
        }
      }),
    ];

    if (lang.ext) {
      extensions.push(lang.ext);
    }

    const state = EditorState.create({
      doc: content,
      extensions,
    });

    const view = new EditorView({
      state,
      parent: container,
    });
    viewRef.current = view;

    const scroller = view.scrollDOM;
    const onScroll = () => {
      if (!isVisibleRef.current || !scroller.clientHeight) return;
      scrollPosRef.current = { top: scroller.scrollTop, left: scroller.scrollLeft };
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    scrollCleanupRef.current = () => scroller.removeEventListener('scroll', onScroll);

    if (targetLineRef.current !== undefined) {
      handledJumpSeqRef.current = jumpSeqRef.current;
      jumpToTarget(view, targetLineRef.current, targetColumnRef.current);
    }
  }, [host, session.filePath, session.id, onDirtyChange, jumpToTarget]);

  useEffect(() => {
    loadFile();
    return () => {
      handledJumpSeqRef.current = undefined;
      scrollCleanupRef.current?.();
      scrollCleanupRef.current = null;
      viewRef.current?.destroy();
      viewRef.current = null;
    };
  }, [session.id]);

  useEffect(() => {
    if (session.jumpSeq === undefined) return;
    if (handledJumpSeqRef.current === session.jumpSeq) return;
    const view = viewRef.current;
    if (!view || targetLineRef.current === undefined) return;
    handledJumpSeqRef.current = session.jumpSeq;
    jumpToTarget(view, targetLineRef.current, targetColumnRef.current);
  }, [session.jumpSeq, jumpToTarget]);

  useLayoutEffect(() => {
    if (!isVisible) return;
    const scroller = viewRef.current?.scrollDOM;
    if (!scroller) return;
    scroller.scrollTop = scrollPosRef.current.top;
    scroller.scrollLeft = scrollPosRef.current.left;
  }, [isVisible, isMaximized, gridArea, gridOrder]);

  useEffect(() => {
    if (isVisible && isFocused) {
      requestAnimationFrame(() => {
        const activeTag = document.activeElement?.tagName;
        if (activeTag !== 'INPUT' && activeTag !== 'TEXTAREA') {
          viewRef.current?.focus();
        }
      });
    }
  }, [isVisible, isFocused, isMaximized]);

  const handleCopyPath = (e: React.MouseEvent) => {
    e.stopPropagation();
    host.clipboard.write(session.filePath);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  const handleDragStart = (e: React.DragEvent) => {
    e.dataTransfer.setData('text/jscode-pane', session.id);
    e.dataTransfer.effectAllowed = 'move';
    onDragStartPane(session.id);
  };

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
          <span className="pane-cli-mark" style={{ color: lang.color }}>
            <FileCode2 size={14} />
          </span>
          <span className="pane-label" style={{ cursor: 'default' }}>
            {session.label}
          </span>
          {session.dirty && (
            <span
              className="status-dot"
              style={{ background: '#fbbf24' }}
              title={`Unsaved changes (${formatShortcut(keybindings.saveFile)} to save)`}
            />
          )}
          {session.filePath.includes('.') && (
            <span className="pane-inline-meta" style={{ color: lang.color }}>
              .{session.filePath.split('.').pop()?.toLowerCase()}
            </span>
          )}
          <span
            className="pane-cwd"
            onClick={handleCopyPath}
            title={`${session.filePath} — click to copy`}
          >
            {copied ? (
              <span style={{ color: '#4ade80', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <Check size={11} /> copied
              </span>
            ) : (
              formatShortPath(session.filePath, homeDir)
            )}
          </span>
        </div>

        <div className="pane-actions">
          {justSaved ? (
            <span
              style={{
                color: '#4ade80',
                fontSize: 11.5,
                fontFamily: 'var(--font-mono)',
                padding: '0 6px',
              }}
            >
              Saved
            </span>
          ) : (
            <button
              className={`icon-btn${session.dirty ? ' active' : ''}`}
              style={session.dirty ? { color: '#fbbf24' } : undefined}
              onClick={(e) => {
                e.stopPropagation();
                handleSave();
              }}
              title={`Save (${formatShortcut(keybindings.saveFile)})`}
            >
              <Save size={13} />
            </button>
          )}
          <button
            className="icon-btn"
            onClick={(e) => {
              e.stopPropagation();
              if (
                session.dirty &&
                !window.confirm('Discard unsaved changes and reload this file from disk?')
              ) {
                return;
              }
              loadFile();
            }}
            title="Reload from disk"
          >
            <RotateCw size={12} className={loading ? 'spin' : undefined} />
          </button>
          <button
            className="icon-btn"
            onClick={(e) => {
              e.stopPropagation();
              host.fs.openExternal(session.filePath);
            }}
            title="Open in default app"
          >
            <ExternalLink size={12} />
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
            title="Close editor"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      <div className="editor-body">
        {/* Only before the first load: above an open file, it would push the code down on each reload. */}
        {loading && !viewRef.current && <div className="gh-status-msg">Loading file...</div>}
        {error && (
          <div className="gh-status-msg" style={{ color: '#fca5a5' }}>
            {error}
          </div>
        )}
        {saveError && !error && (
          <div
            className="gh-status-msg"
            style={{
              color: '#fca5a5',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              zIndex: 5,
              padding: '6px 10px',
              textAlign: 'left',
              background: 'rgba(69, 10, 10, 0.95)',
              borderBottom: '1px solid rgba(248, 113, 113, 0.35)',
            }}
          >
            <span style={{ flex: 1 }}>Save failed: {saveError}</span>
            <button
              className="icon-btn"
              onClick={(e) => {
                e.stopPropagation();
                setSaveError(null);
              }}
              title="Dismiss"
            >
              <X size={12} />
            </button>
          </div>
        )}
        <div
          className="codemirror-mount"
          ref={mountRef}
          style={{ display: error ? 'none' : 'block' }}
        />
      </div>
    </div>
  );
};
