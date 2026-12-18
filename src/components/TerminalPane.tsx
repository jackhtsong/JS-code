import React, { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Maximize2, Minimize2, Minus, RotateCw, X, Check } from 'lucide-react';
import { CLI_PRESETS, TerminalSession } from '../types';
import { CliIcon } from './CliIcons';
import { APP_ACTIONS, IS_MAC, KeybindingsMap, matchesShortcut } from '../keybindings';
import { MONO_FONT_STACK } from '../fonts';
import { dirname, formatShortPath, trimTrailingSep } from '../paths';

interface TerminalPaneProps {
  session: TerminalSession;
  homeDir: string;
  keybindings: KeybindingsMap;
  isVisible: boolean;
  isMaximized: boolean;
  isFocused: boolean;
  isSwapTarget: boolean;
  spanFullRow: boolean;
  gridOrder: number;
  onFocus: (id: string) => void;
  onRename: (id: string, nextLabel: string) => void;
  onToggleMaximize: (id: string) => void;
  onMinimize: (id: string) => void;
  onRestart: (id: string) => void;
  onDismissContextBanner: (id: string) => void;
  onClose: (id: string) => void;
  onDragStartPane: (id: string) => void;
  onDragEndPane: () => void;
}

function parentDirOf(filePath: string): string {
  return dirname(filePath);
}

function normalizePath(p: string): string {
  return trimTrailingSep(p) || p;
}

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

// Escape a path the way Terminal.app/iTerm do on file drop, which agent CLIs recognize as attachments.
function escapeDroppedPath(p: string): string {
  return p.replace(/([\s'"\\$`!&*()[\]{};<>?|#~])/g, '\\$1');
}

function buildLaunchCommand(session: TerminalSession): string {
  const base = session.command.trim();
  if (!base) return '';
  if (session.cliKind !== 'agy' && session.cliKind !== 'claude' && session.cliKind !== 'codex') {
    return base;
  }
  const normCwd = normalizePath(session.cwd);
  const seen = new Set<string>([normCwd]);
  const extraDirs: string[] = [];
  for (const item of session.permittedPaths) {
    const dir = normalizePath(item.isDirectory ? item.path : parentDirOf(item.path));
    if (!seen.has(dir)) {
      seen.add(dir);
      extraDirs.push(dir);
    }
  }
  if (extraDirs.length === 0) return base;
  const flags = extraDirs.map((d) => `--add-dir ${shellQuote(d)}`).join(' ');
  return `${base} ${flags}`;
}
export const TerminalPane: React.FC<TerminalPaneProps> = ({
  session,
  homeDir,
  keybindings,
  isVisible,
  isMaximized,
  isFocused,
  isSwapTarget,
  spanFullRow,
  gridOrder,
  onFocus,
  onRename,
  onToggleMaximize,
  onMinimize,
  onRestart,
  onDismissContextBanner,
  onClose,
  onDragStartPane,
  onDragEndPane,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const keybindingsRef = useRef<KeybindingsMap>(keybindings);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    keybindingsRef.current = keybindings;
  }, [keybindings]);
  const [draftLabel, setDraftLabel] = useState(session.label);
  const [copied, setCopied] = useState(false);
  const [fileDragActive, setFileDragActive] = useState(false);

  const isFileDrag = (e: React.DragEvent) =>
    e.dataTransfer.types.includes('Files') && !e.dataTransfer.types.includes('text/jcode-pane');

  const handleFileDragOver = (e: React.DragEvent) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!fileDragActive) setFileDragActive(true);
  };

  const handleFileDragLeave = (e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setFileDragActive(false);
    }
  };

  const handleFileDrop = (e: React.DragEvent) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setFileDragActive(false);
    const paths = Array.from(e.dataTransfer.files)
      .map((file) => window.jcode.getPathForFile(file))
      .filter(Boolean);
    if (paths.length === 0 || !termRef.current) return;
    termRef.current.paste(`${paths.map(escapeDroppedPath).join(' ')} `);
    onFocus(session.id);
    termRef.current.focus();
  };

  const preset = CLI_PRESETS[session.cliKind];
  const badgeText =
    session.cliKind === 'custom'
      ? session.command.trim() || 'zsh'
      : preset.name;

  useEffect(() => {
    setDraftLabel(session.label);
  }, [session.label]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      fontSize: 14,
      lineHeight: 1.32,
      fontFamily: MONO_FONT_STACK,
      scrollback: 5000,
      macOptionIsMeta: true,
      allowTransparency: true,
      theme: {
        background: 'rgba(12, 12, 15, 0)',
        foreground: '#f5f5f7',
        cursor: '#ffffff',
        cursorAccent: '#0c0c0f',
        selectionBackground: 'rgba(255, 255, 255, 0.22)',
        black: '#27272a',
        red: '#f87171',
        green: '#4ade80',
        yellow: '#fbbf24',
        blue: '#7aa2f7',
        magenta: '#d8b4fe',
        cyan: '#5eead4',
        white: '#f5f5f7',
        brightBlack: '#71717a',
        brightRed: '#fca5a5',
        brightGreen: '#86efac',
        brightYellow: '#fde68a',
        brightBlue: '#93c5fd',
        brightMagenta: '#e9d5ff',
        brightCyan: '#99f6e4',
        brightWhite: '#ffffff',
      },
    });

    const fitAddon = new FitAddon();
    const webLinksAddon = new WebLinksAddon((event, uri) => {
      event.preventDefault();
      void window.jcode.openUrlExternal(uri);
    });
    term.loadAddon(fitAddon);
    term.loadAddon(webLinksAddon);
    term.open(container);

    termRef.current = term;
    fitRef.current = fitAddon;

    const safeFit = () => {
      if (!container.offsetWidth || !container.offsetHeight) return;
      try {
        fitAddon.fit();
        window.jcode.resizePty(session.id, term.cols, term.rows);
      } catch {
        // Ignore teardown races
      }
    };

    const dataDisposable = term.onData((data) => {
      window.jcode.writePty(session.id, data);
    });

    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true;
      const isBackspace = e.key === 'Backspace' || e.code === 'Backspace';
      const lowerKey = e.key.toLowerCase();

      // App-level shortcuts (new tab, panels...) are handled by the window listener in App;
      // keep xterm from also sending them to the shell (matters off macOS, where they use Ctrl).
      if (APP_ACTIONS.some((action) => matchesShortcut(e, keybindingsRef.current[action]))) {
        return false;
      }

      if (!IS_MAC) {
        const ctrlOnly = e.ctrlKey && !e.metaKey && !e.altKey;
        // Ctrl+C copies when text is selected, otherwise falls through to send SIGINT;
        // Ctrl+Shift+C always copies (Windows Terminal behaviour).
        if (ctrlOnly && lowerKey === 'c' && (e.shiftKey || term.hasSelection())) {
          e.preventDefault();
          if (term.hasSelection()) {
            window.jcode.copyToClipboard(term.getSelection());
            term.clearSelection();
          }
          return false;
        }
        // Ctrl+V / Ctrl+Shift+V paste.
        if (ctrlOnly && lowerKey === 'v') {
          e.preventDefault();
          window.jcode.readFromClipboard().then((text) => {
            if (text) term.paste(text);
          });
          return false;
        }
      }

      // Cmd+C -> copy selected text (never kill process; Ctrl+C still sends SIGINT)
      if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && lowerKey === 'c') {
        if (term.hasSelection()) {
          e.preventDefault();
          e.stopPropagation();
          window.jcode.copyToClipboard(term.getSelection());
          term.clearSelection();
          return false;
        }
        return false;
      }

      // Cmd+V -> paste clipboard via xterm bracketed paste
      if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && lowerKey === 'v') {
        e.preventDefault();
        e.stopPropagation();
        void (async () => {
          const text = await window.jcode.readFromClipboard();
          if (text) {
            term.paste(text);
            return;
          }
          // No text: if the clipboard holds an image (e.g. a screenshot), paste its saved path.
          const imagePath = await window.jcode.saveClipboardImage();
          if (imagePath) term.paste(`${escapeDroppedPath(imagePath)} `);
        })();
        return false;
      }

      // Cmd+Z -> readline/zsh undo (Ctrl+_); Ctrl+Z still sends SIGTSTP natively
      if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && lowerKey === 'z') {
        e.preventDefault();
        e.stopPropagation();
        window.jcode.writePty(session.id, '\x1f');
        return false;
      }

      // Cmd+A -> select all in terminal
      if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && lowerKey === 'a') {
        e.preventDefault();
        e.stopPropagation();
        term.selectAll();
        return false;
      }

      // Delete word backward (customizable + Option+Backspace fallback)
      if (
        matchesShortcut(e, keybindingsRef.current.deleteWord) ||
        (isBackspace && e.altKey && !e.metaKey && !e.shiftKey)
      ) {
        e.preventDefault();
        e.stopPropagation();
        window.jcode.writePty(session.id, '\x17');
        return false;
      }

      // Delete entire line (customizable)
      if (matchesShortcut(e, keybindingsRef.current.deleteLine)) {
        e.preventDefault();
        e.stopPropagation();
        window.jcode.writePty(session.id, '\x15');
        return false;
      }

      // Cmd+Left / Cmd+Right -> start / end of line (Ctrl+A / Ctrl+E)
      if (e.metaKey && !e.shiftKey && !e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        window.jcode.writePty(session.id, '\x01');
        return false;
      }
      if (e.metaKey && !e.shiftKey && !e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        window.jcode.writePty(session.id, '\x05');
        return false;
      }

      // Option+Left / Option+Right -> jump word backward / forward
      if (e.altKey && !e.metaKey && !e.shiftKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        window.jcode.writePty(session.id, '\x1bb');
        return false;
      }
      if (e.altKey && !e.metaKey && !e.shiftKey && e.key === 'ArrowRight') {
        e.preventDefault();
        window.jcode.writePty(session.id, '\x1bf');
        return false;
      }

      // Clear terminal scrollback + screen (customizable)
      if (matchesShortcut(e, keybindingsRef.current.clearTerminal)) {
        e.preventDefault();
        term.clear();
        return false;
      }

      return true;
    });

    const unsubData = window.jcode.onPtyData(({ id, data }) => {
      if (id === session.id) {
        term.write(data);
      }
    });

    const resizeObserver = new ResizeObserver(() => {
      requestAnimationFrame(safeFit);
    });
    resizeObserver.observe(container);

    requestAnimationFrame(safeFit);

    return () => {
      resizeObserver.disconnect();
      unsubData();
      dataDisposable.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [session.id]);

  useEffect(() => {
    const term = termRef.current;
    const fitAddon = fitRef.current;
    if (session.restartCount > 0 && term) {
      term.writeln('\r\n\x1b[90m--- Restarting ---\x1b[0m\r\n');
    }
    let cols = 80;
    let rows = 24;
    if (term && fitAddon && mountRef.current?.offsetWidth) {
      try {
        fitAddon.fit();
        cols = term.cols;
        rows = term.rows;
      } catch {
        // Use defaults
      }
    }
    window.jcode
      .createPty({
        id: session.id,
        cwd: session.cwd,
        command: buildLaunchCommand(session),
        cols,
        rows,
      })
      .then((res) => {
        if (!res.ok && termRef.current) {
          termRef.current.writeln(
            `\r\n\x1b[31mFailed to start process: ${res.error || 'Unknown error'}\x1b[0m`
          );
        }
      });
  }, [session.id, session.restartCount]);

  useEffect(() => {
    if (!isVisible) return;
    const raf = requestAnimationFrame(() => {
      if (fitRef.current && termRef.current && mountRef.current?.offsetWidth) {
        try {
          fitRef.current.fit();
          window.jcode.resizePty(session.id, termRef.current.cols, termRef.current.rows);
          if (isFocused) {
            termRef.current.focus();
          }
        } catch {
          // Ignore
        }
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [isVisible, isMaximized, spanFullRow, gridOrder, isFocused, session.id]);

  const commitRename = () => {
    const trimmed = draftLabel.trim();
    if (trimmed) {
      onRename(session.id, trimmed);
    } else {
      setDraftLabel(session.label);
    }
    setEditing(false);
  };

  const primaryPath = session.permittedPaths[0]?.path || session.cwd;

  const handleCopyPath = (e: React.MouseEvent) => {
    e.stopPropagation();
    window.jcode.copyToClipboard(primaryPath);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  const handleDragStart = (e: React.DragEvent) => {
    if (editing) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.setData('text/jcode-pane', session.id);
    e.dataTransfer.effectAllowed = 'move';
    onDragStartPane(session.id);
  };

  return (
    <div
      data-pane-id={session.id}
      className={`terminal-pane${!isVisible ? ' hidden-pane' : ''}${
        spanFullRow ? ' span-full-row' : ''
      }${isFocused ? ' focused' : ''}${isSwapTarget ? ' drag-over' : ''}`}
      style={{ order: gridOrder }}
      onMouseDown={() => onFocus(session.id)}
    >
      <div
        className="pane-header"
        draggable={!editing}
        onDragStart={handleDragStart}
        onDragEnd={onDragEndPane}
        title="Drag header to reorder"
      >
        <div className="pane-header-left">
          <span
            className="pane-cli-mark"
            style={{ color: preset.accent }}
            title={session.command || 'zsh'}
          >
            <CliIcon kind={session.cliKind} size={15} />
          </span>
          {editing ? (
            <input
              className="pane-label-input"
              value={draftLabel}
              autoFocus
              onChange={(e) => setDraftLabel(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') {
                  setDraftLabel(session.label);
                  setEditing(false);
                }
              }}
              onClick={(e) => e.stopPropagation()}
            />
          ) : (
            <span
              className="pane-label"
              onDoubleClick={(e) => {
                e.stopPropagation();
                setEditing(true);
              }}
              title="Double-click to rename"
            >
              {session.label}
            </span>
          )}
          {session.cliKind === 'custom' && session.command.trim() && (
            <span
              className="pane-inline-meta"
              style={{ color: preset.accent }}
              title={session.command}
            >
              {session.command.trim()}
            </span>
          )}
          <span
            className={`status-dot ${session.status}`}
            title={
              session.status === 'running'
                ? 'Running'
                : `Exited (code ${session.exitCode ?? 0})`
            }
          />
          <span
            className="pane-cwd"
            onClick={handleCopyPath}
            title={`${primaryPath} — click to copy`}
          >
            {copied ? (
              <span
                style={{
                  color: '#4ade80',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                }}
              >
                <Check size={11} /> copied
              </span>
            ) : (
              formatShortPath(primaryPath, homeDir)
            )}
          </span>
          {session.permittedPaths.length > 1 && (
            <span
              className="pane-context-badge"
              style={{ color: preset.accent }}
              title={`Permitted context (${session.permittedPaths.length}):\n${session.permittedPaths
                .map((item) => formatShortPath(item.path, homeDir))
                .join('\n')}`}
            >
              +{session.permittedPaths.length - 1}
            </span>
          )}
        </div>

        <div className="pane-actions">
          <button
            className="icon-btn"
            onClick={(e) => {
              e.stopPropagation();
              onRestart(session.id);
            }}
            title="Restart"
          >
            <RotateCw size={12} />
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
            title="Close"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {session.contextNeedsRestart && session.status === 'running' && (
        <div
          className="pane-context-bar"
          style={{ ['--cli-accent' as string]: preset.accent }}
        >
          <span>Permitted context updated — restart to apply</span>
          <div className="pane-exit-actions">
            <button
              className="primary-btn"
              onClick={(e) => {
                e.stopPropagation();
                onRestart(session.id);
              }}
            >
              <RotateCw size={11} /> Restart
            </button>
            <button
              className="icon-btn"
              onClick={(e) => {
                e.stopPropagation();
                onDismissContextBanner(session.id);
              }}
              title="Dismiss"
            >
              <X size={12} />
            </button>
          </div>
        </div>
      )}

      <div
        className="pane-body"
        onClick={() => {
          onFocus(session.id);
          termRef.current?.focus();
        }}
        onDragOver={handleFileDragOver}
        onDragLeave={handleFileDragLeave}
        onDrop={handleFileDrop}
      >
        <div className="xterm-mount" ref={mountRef} />
        {fileDragActive && (
          <div className="pane-file-drop-overlay">Drop to insert file path</div>
        )}
      </div>

      {session.status === 'exited' && (
        <div className="pane-exit-bar">
          <span>
            Exited{typeof session.exitCode === 'number' ? ` (${session.exitCode})` : ''}
          </span>
          <div className="pane-exit-actions">
            <button className="primary-btn" onClick={() => onRestart(session.id)}>
              <RotateCw size={11} /> Restart
            </button>
            <button className="secondary-btn" onClick={() => onClose(session.id)}>
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
