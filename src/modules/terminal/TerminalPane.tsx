import React, { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { Maximize2, Minimize2, Minus, RotateCw, X, Check, Crown, MessageSquare } from 'lucide-react';
import { useModuleApi } from '../../core';
import { CLI_PRESETS, TerminalSession, displayCliKind } from '../../types';
import { CliIcon } from '../../components/CliIcons';
import { APP_ACTIONS, IS_MAC, KeybindingsMap, matchesShortcut } from '../../keybindings';
import { MONO_FONT_STACK } from '../../fonts';
import { dirname, formatShortPath, trimTrailingSep } from '../../paths';
import { shellQuote } from '../../shell';

interface TerminalPaneProps {
  session: TerminalSession;
  homeDir: string;
  keybindings: KeybindingsMap;
  isVisible: boolean;
  isMaximized: boolean;
  isFocused: boolean;
  isSwapTarget: boolean;
  gridArea: string | undefined;
  gridOrder: number;
  onFocus: (id: string) => void;
  onRename: (id: string, nextLabel: string) => void;
  onToggleMaximize: (id: string) => void;
  onMinimize: (id: string) => void;
  onRestart: (id: string) => void;
  onDismissContextBanner: (id: string) => void;
  onClose: (id: string) => void;
  onSwitchViewMode?: (id: string, nextMode: 'terminal' | 'chat') => void;
  onDragStartPane: (id: string) => void;
  onDragEndPane: () => void;
  strip: React.ReactNode;
}

function parentDirOf(filePath: string): string {
  return dirname(filePath);
}

function normalizePath(p: string): string {
  return trimTrailingSep(p) || p;
}

// Escape a path the way Terminal.app/iTerm do on file drop, which agent CLIs recognize as attachments.
function escapeDroppedPath(p: string): string {
  return p.replace(/([\s'"\\$`!&*()[\]{};<>?|#~])/g, '\\$1');
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|heic|tiff?|bmp)$/i;

function isImageFile(file: File, filePath: string): boolean {
  return file.type.startsWith('image/') || IMAGE_EXT_RE.test(filePath || file.name);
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
  gridArea,
  gridOrder,
  onFocus,
  onRename,
  onToggleMaximize,
  onMinimize,
  onRestart,
  onDismissContextBanner,
  onClose,
  onSwitchViewMode,
  onDragStartPane,
  onDragEndPane,
  strip,
}) => {
  const { host } = useModuleApi();
  const mountRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const keybindingsRef = useRef<KeybindingsMap>(keybindings);
  const isVisibleRef = useRef(isVisible);
  isVisibleRef.current = isVisible;
  const scrollStateRef = useRef<{ atBottom: boolean; line: number }>({ atBottom: true, line: 0 });
  const isFittingRef = useRef(false);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    keybindingsRef.current = keybindings;
  }, [keybindings]);
  const [draftLabel, setDraftLabel] = useState(session.label);
  const [copied, setCopied] = useState(false);
  const [fileDragActive, setFileDragActive] = useState(false);

  const isFileDrag = (e: React.DragEvent) =>
    e.dataTransfer.types.includes('Files') && !e.dataTransfer.types.includes('text/jscode-pane');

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
    // Images are copied to a stable temp file: the macOS screenshot thumbnail hands over a file
    // that disappears right after the drop, before Claude Code reads the pasted path. Reads start
    // synchronously here, while the file still exists.
    const pending = Array.from(e.dataTransfer.files).map(async (file) => {
      const original = host.fs.getPathForFile(file);
      if (!isImageFile(file, original)) return original;
      try {
        const data = new Uint8Array(await file.arrayBuffer());
        return await host.clipboard.saveDroppedImage(file.name, data);
      } catch {
        return original;
      }
    });
    onFocus(session.id);
    void Promise.all(pending).then((resolved) => {
      const paths = resolved.filter(Boolean);
      const term = termRef.current;
      if (paths.length === 0 || !term) return;
      term.paste(`${paths.map(escapeDroppedPath).join(' ')} `);
      term.focus();
    });
  };

  const displayKind = displayCliKind(session);
  const preset = CLI_PRESETS[displayKind];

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
      void host.url.openExternal(uri);
    });
    term.loadAddon(fitAddon);
    term.loadAddon(webLinksAddon);
    term.open(container);

    termRef.current = term;
    fitRef.current = fitAddon;

    const viewport = container.querySelector<HTMLElement>('.xterm-viewport');

    const restoreScroll = () => {
      const { atBottom, line } = scrollStateRef.current;
      isFittingRef.current = true;
      try {
        if (atBottom) {
          term.scrollToBottom();
        } else {
          term.scrollToLine(Math.min(line, term.buffer.active.baseY));
        }
      } finally {
        isFittingRef.current = false;
      }
    };

    const safeFit = () => {
      if (!container.offsetWidth || !container.offsetHeight) return;
      try {
        const proposed = fitAddon.proposeDimensions();
        if (!proposed || (proposed.cols === term.cols && proposed.rows === term.rows)) {
          return;
        }
        isFittingRef.current = true;
        try {
          fitAddon.fit();
          host.pty.resize(session.id, term.cols, term.rows);
          restoreScroll();
        } finally {
          isFittingRef.current = false;
        }
      } catch {
        // Ignore teardown races
      }
    };

    // While the container is resizing, xterm emits scrolls from reflow and DOM clamping that
    // are not the user's; recording them would restore the pane to the top once fit runs.
    let resizing = false;
    let resizeSettleTimer: number | undefined;

    // xterm's Viewport._handleScroll calls scrollLines(..., suppressScrollEvent: true), so user
    // wheel/trackpad/scrollbar scrolls never emit term.onScroll. Listen to both so scrollStateRef
    // stays current for programmatic output and user scrolling alike.
    const recordScroll = () => {
      if (resizing || isFittingRef.current || !isVisibleRef.current || !container.offsetHeight) return;
      const buf = term.buffer.active;
      const domAtBottom =
        viewport !== null &&
        viewport.scrollHeight > 0 &&
        viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 2;
      scrollStateRef.current = {
        atBottom: buf.viewportY >= buf.baseY || domAtBottom,
        line: buf.viewportY,
      };
    };

    const scrollDisposable = term.onScroll(recordScroll);
    viewport?.addEventListener('scroll', recordScroll, { passive: true });

    const dataDisposable = term.onData((data) => {
      host.pty.write(session.id, data);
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

      // Shift+Enter -> newline instead of submit. xterm sends a bare CR for it; send ESC+CR
      // (Meta+Enter), which claude/codex/agy read as "insert newline" and zsh inserts as one.
      if (
        e.key === 'Enter' &&
        e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.isComposing
      ) {
        e.preventDefault();
        host.pty.write(session.id, '\x1b\r');
        return false;
      }

      if (!IS_MAC) {
        const ctrlOnly = e.ctrlKey && !e.metaKey && !e.altKey;
        // Ctrl+C copies when text is selected, otherwise falls through to send SIGINT;
        // Ctrl+Shift+C always copies (Windows Terminal behaviour).
        if (ctrlOnly && lowerKey === 'c' && (e.shiftKey || term.hasSelection())) {
          e.preventDefault();
          if (term.hasSelection()) {
            host.clipboard.write(term.getSelection());
            term.clearSelection();
          }
          return false;
        }
        // Ctrl+V / Ctrl+Shift+V paste.
        if (ctrlOnly && lowerKey === 'v') {
          e.preventDefault();
          host.clipboard.read().then((text) => {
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
          host.clipboard.write(term.getSelection());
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
          const text = await host.clipboard.read();
          if (text) {
            term.paste(text);
            return;
          }
          // No text: if the clipboard holds an image (e.g. a screenshot), paste its saved path.
          const imagePath = await host.clipboard.saveImage();
          if (imagePath) term.paste(`${escapeDroppedPath(imagePath)} `);
        })();
        return false;
      }

      // Cmd+Z -> readline/zsh undo (Ctrl+_); Ctrl+Z still sends SIGTSTP natively
      if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && lowerKey === 'z') {
        e.preventDefault();
        e.stopPropagation();
        host.pty.write(session.id, '\x1f');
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
        host.pty.write(session.id, '\x17');
        return false;
      }

      // Delete entire line (customizable)
      if (matchesShortcut(e, keybindingsRef.current.deleteLine)) {
        e.preventDefault();
        e.stopPropagation();
        host.pty.write(session.id, '\x15');
        return false;
      }

      // Cmd+Left / Cmd+Right -> start / end of line (Ctrl+A / Ctrl+E)
      if (e.metaKey && !e.shiftKey && !e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        host.pty.write(session.id, '\x01');
        return false;
      }
      if (e.metaKey && !e.shiftKey && !e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        host.pty.write(session.id, '\x05');
        return false;
      }

      // Option+Left / Option+Right -> jump word backward / forward
      if (e.altKey && !e.metaKey && !e.shiftKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        host.pty.write(session.id, '\x1bb');
        return false;
      }
      if (e.altKey && !e.metaKey && !e.shiftKey && e.key === 'ArrowRight') {
        e.preventDefault();
        host.pty.write(session.id, '\x1bf');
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

    const unsubData = host.pty.onData(({ id, data }) => {
      if (id === session.id) {
        term.write(data);
      }
    });

    const resizeObserver = new ResizeObserver(() => {
      resizing = true;
      requestAnimationFrame(safeFit);
      window.clearTimeout(resizeSettleTimer);
      resizeSettleTimer = window.setTimeout(() => {
        restoreScroll();
        resizing = false;
      }, 150);
    });
    resizeObserver.observe(container);

    requestAnimationFrame(safeFit);

    return () => {
      resizeObserver.disconnect();
      window.clearTimeout(resizeSettleTimer);
      unsubData();
      viewport?.removeEventListener('scroll', recordScroll);
      scrollDisposable.dispose();
      dataDisposable.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [host, session.id]);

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
    host.pty
      .create({
        id: session.id,
        cwd: session.cwd,
        command: buildLaunchCommand(session),
        // Without the first prompt a spawned agent was launched with: resuming must not send it again.
        chat:
          session.cliKind === 'claude' || session.cliKind === 'agy'
            ? {
                cli: session.cliKind,
                resumeCommand: buildLaunchCommand({
                  ...session,
                  command: CLI_PRESETS[session.cliKind].command,
                }),
              }
            : undefined,
        run: session.restartCount,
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
  }, [host, session.id, session.restartCount]);

  // Render visible terminals with WebGL. The default DOM renderer draws block and box
  // characters (agent banners, TUI borders) from the font, which leaves gaps between rows at
  // our lineHeight; WebGL draws them as custom glyphs that fill the whole cell. Hidden panes
  // drop their context, since browsers cap live WebGL contexts (~16) and old ones get lost.
  useEffect(() => {
    const term = termRef.current;
    if (!isVisible || !term) return;
    let addon: WebglAddon | null = null;
    try {
      addon = new WebglAddon();
      addon.onContextLoss(() => {
        // Falls back to the DOM renderer until the pane is shown again.
        addon?.dispose();
        addon = null;
      });
      term.loadAddon(addon);
    } catch {
      // No WebGL available: keep the DOM renderer.
      addon = null;
    }
    return () => {
      try {
        addon?.dispose();
      } catch {
        // The terminal may already be disposed.
      }
    };
  }, [host, isVisible, session.id]);

  useEffect(() => {
    if (!isVisible) return;
    const raf = requestAnimationFrame(() => {
      const term = termRef.current;
      const fitAddon = fitRef.current;
      if (fitAddon && term && mountRef.current?.offsetWidth) {
        try {
          isFittingRef.current = true;
          try {
            const proposed = fitAddon.proposeDimensions();
            if (proposed && (proposed.cols !== term.cols || proposed.rows !== term.rows)) {
              fitAddon.fit();
              host.pty.resize(session.id, term.cols, term.rows);
            }
            const { atBottom, line } = scrollStateRef.current;
            if (atBottom) {
              term.scrollToBottom();
            } else {
              term.scrollToLine(Math.min(line, term.buffer.active.baseY));
            }
          } finally {
            isFittingRef.current = false;
          }
          const activeTag = document.activeElement?.tagName;
          if (isFocused && activeTag !== 'INPUT' && activeTag !== 'TEXTAREA') {
            term.focus();
          }
        } catch {
          // Ignore
        }
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [host, isVisible, isMaximized, gridArea, gridOrder, isFocused, session.id]);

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
    host.clipboard.write(primaryPath);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  const handleDragStart = (e: React.DragEvent) => {
    if (editing) {
      e.preventDefault();
      return;
    }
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
        draggable={!editing}
        onDragStart={handleDragStart}
        onDragEnd={onDragEndPane}
        title="Drag header to reorder"
      >
        <div className="pane-header-left">
          {session.lineage.kind === 'overlord' && (
            <Crown size={13} className="overlord-crown" aria-label="Overlord" />
          )}
          <span
            className="pane-cli-mark"
            style={{ color: preset.accent }}
            title={session.command || 'zsh'}
          >
            <CliIcon kind={displayKind} size={15} />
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
                  gap: 4,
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
          {onSwitchViewMode &&
            (session.cliKind === 'claude' ||
              session.cliKind === 'agy' ||
              session.cliKind === 'codex') && (
              <button
                className="icon-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onSwitchViewMode(session.id, 'chat');
                }}
                title="Switch to Chat GUI"
              >
                <MessageSquare size={12} />
              </button>
            )}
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

      {strip}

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
