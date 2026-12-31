import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  Check,
  Crown,
  Maximize2,
  Minimize2,
  Minus,
  RotateCw,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import { useModuleApi } from '../../core';
import {
  CLI_PRESETS,
  ChatCliKind,
  ChatTurn,
  CliModelCatalog,
  TerminalSession,
  displayCliKind,
} from '../../types';
import { CliIcon } from '../../components/CliIcons';
import { basename, dirname, trimTrailingSep } from '../../paths';
import { getAgentUi } from './agents';
import { ChatComposer } from './ChatComposer';
import { ChatMessageView, ChatTurnMessage } from './ChatMessageView';

export interface ChatPaneProps {
  session: TerminalSession;
  homeDir: string;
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
  onClose: (id: string) => void;
  onSwitchViewMode: (id: string, nextMode: 'terminal' | 'chat') => void;
  onUpdateModelConfig: (id: string, patch: { model?: string; effort?: string; mode?: string }) => void;
  onTurnChange: (id: string, turn: ChatTurn | undefined) => void;
  onDragStartPane: (id: string) => void;
  onDragEndPane: () => void;
  strip: React.ReactNode;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|heic|tiff?|bmp)$/i;
const PERMISSION_HINT_RE = /\b(permission|approve|approval|not allowed|denied|sandbox|interactive)\b/i;

function isImageFile(file: File, filePath: string): boolean {
  return file.type.startsWith('image/') || IMAGE_EXT_RE.test(filePath || file.name);
}

function normalizePath(p: string): string {
  return trimTrailingSep(p) || p;
}

/** Unique across panes and remounts, so events of an older turn are never taken for a newer one. */
let lastTurn = 0;

export const ChatPane: React.FC<ChatPaneProps> = ({
  session,
  homeDir,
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
  onClose,
  onSwitchViewMode,
  onUpdateModelConfig,
  onTurnChange,
  onDragStartPane,
  onDragEndPane,
  strip,
}) => {
  const { host } = useModuleApi();
  const chatCli: ChatCliKind =
    session.cliKind === 'claude' || session.cliKind === 'agy' || session.cliKind === 'codex'
      ? session.cliKind
      : 'claude';
  const agentUi = getAgentUi(chatCli);
  const displayKind = displayCliKind(session);
  const preset = CLI_PRESETS[displayKind];

  const [catalog, setCatalog] = useState<CliModelCatalog>(agentUi.fallbackCatalog);
  const [messages, setMessages] = useState<ChatTurnMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<string[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [needsTerminalFallback, setNeedsTerminalFallback] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftLabel, setDraftLabel] = useState(session.label);
  const [copied, setCopied] = useState(false);
  const [fileDragActive, setFileDragActive] = useState(false);
  const [atBottom, setAtBottom] = useState(true);

  const feedRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  /** The turn on screen. Events of any other turn (stopped, or before a restart) are dropped. */
  const turnRef = useRef<number | null>(null);

  useEffect(() => {
    setDraftLabel(session.label);
  }, [session.label]);

  useEffect(() => {
    let active = true;
    setCatalog(agentUi.fallbackCatalog);
    host.chat
      .getModels(chatCli)
      .then((res) => {
        if (active && res && res.models.length > 0) setCatalog(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [host, chatCli, agentUi]);

  // Clear local transcript on explicit Restart.
  useEffect(() => {
    if (session.restartCount === 0) return;
    setMessages([]);
    setStreaming(false);
    setNeedsTerminalFallback(false);
    turnRef.current = null;
  }, [session.restartCount]);

  const task = messages.filter((m) => m.role === 'user').at(-1)?.text.split('\n', 1)[0] ?? null;
  const lastTool = messages[messages.length - 1]?.tools?.at(-1);
  const stepTool = lastTool?.name;
  const stepDetail = lastTool?.inputSummary ?? '';
  useEffect(() => {
    const step = stepTool ? { tool: stepTool, detail: stepDetail } : null;
    onTurnChange(session.id, { replying: streaming, task, step });
  }, [streaming, task, stepTool, stepDetail, session.id, onTurnChange]);
  useEffect(() => () => onTurnChange(session.id, undefined), [session.id, onTurnChange]);

  // Subscribe to streaming chat events for this pane.
  useEffect(() => {
    return host.chat.onEvent((ev) => {
      if (ev.id !== session.id || ev.turn !== turnRef.current) return;

      if (ev.type === 'assistant_delta') {
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (last && last.role === 'assistant' && last.streaming) {
            return [...prev.slice(0, -1), { ...last, text: last.text + ev.text }];
          }
          return [
            ...prev,
            { id: `asst-${Date.now()}-${prev.length}`, role: 'assistant', text: ev.text, streaming: true },
          ];
        });
        return;
      }

      if (ev.type === 'thinking_delta') {
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (last && last.role === 'assistant' && last.streaming) {
            return [...prev.slice(0, -1), { ...last, thinking: (last.thinking ?? '') + ev.text }];
          }
          return [
            ...prev,
            {
              id: `asst-${Date.now()}-${prev.length}`,
              role: 'assistant',
              text: '',
              thinking: ev.text,
              streaming: true,
            },
          ];
        });
        return;
      }

      if (ev.type === 'tool_use') {
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          const nextTool = {
            toolId: ev.toolId,
            name: ev.name,
            inputSummary: ev.inputSummary,
            done: false,
          };
          if (last && last.role === 'assistant' && last.streaming) {
            const tools = [...(last.tools ?? []), nextTool];
            return [...prev.slice(0, -1), { ...last, tools }];
          }
          return [
            ...prev,
            {
              id: `asst-${Date.now()}-${prev.length}`,
              role: 'assistant',
              text: '',
              tools: [nextTool],
              streaming: true,
            },
          ];
        });
        return;
      }

      if (ev.type === 'tool_result') {
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (!last || last.role !== 'assistant' || !last.tools) return prev;
          const tools = last.tools.map((t) =>
            t.toolId === ev.toolId
              ? { ...t, done: true, ok: ev.ok, outputSummary: ev.outputSummary }
              : t
          );
          return [...prev.slice(0, -1), { ...last, tools }];
        });
        return;
      }

      if (ev.type === 'error') {
        if (PERMISSION_HINT_RE.test(ev.message)) {
          setNeedsTerminalFallback(true);
        }
        setMessages((prev) => [
          ...prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
          { id: `err-${Date.now()}`, role: 'error', text: ev.message },
        ]);
        return;
      }

      if (ev.type === 'turn_done' || ev.type === 'exit') {
        setStreaming(false);
        setMessages((prev) => prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)));
      }
    });
  }, [host, session.id]);

  // Auto-scroll when pinned to bottom.
  useEffect(() => {
    const el = feedRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages]);

  const extraDirs = useMemo(() => {
    const normCwd = normalizePath(session.cwd);
    const seen = new Set<string>([normCwd]);
    const dirs: string[] = [];
    for (const item of session.permittedPaths) {
      const dir = normalizePath(item.isDirectory ? item.path : dirname(item.path));
      if (!seen.has(dir)) {
        seen.add(dir);
        dirs.push(dir);
      }
    }
    return dirs;
  }, [session.cwd, session.permittedPaths]);

  const handleSend = async () => {
    const trimmed = draft.trim();
    if (!trimmed && attachments.length === 0) return;
    if (streaming) return;

    const fullPrompt =
      attachments.length > 0
        ? `${attachments.join('\n')}${trimmed ? `\n\n${trimmed}` : ''}`
        : trimmed;

    const turn = ++lastTurn;
    turnRef.current = turn;
    setDraft('');
    setAttachments([]);
    setNeedsTerminalFallback(false);
    setStreaming(true);
    stickToBottomRef.current = true;
    setAtBottom(true);

    setMessages((prev) => [
      ...prev,
      { id: `usr-${Date.now()}`, role: 'user', text: fullPrompt },
      { id: `asst-${Date.now() + 1}`, role: 'assistant', text: '', streaming: true },
    ]);

    const effectiveMode = session.mode ?? catalog.defaultMode;
    const res = await host.chat.send({
      id: session.id,
      cliKind: chatCli,
      cwd: session.cwd,
      prompt: fullPrompt,
      model: session.model || undefined,
      effort: session.effort || undefined,
      mode: effectiveMode || undefined,
      extraDirs,
      turn,
    });

    if (!res.ok && turnRef.current === turn) {
      setStreaming(false);
      setMessages((prev) => [
        ...prev.filter((m) => !m.streaming || m.text),
        { id: `err-${Date.now()}`, role: 'error', text: res.error || 'Failed to run CLI' },
      ]);
    }
  };

  const handleAbort = () => {
    void host.chat.abort(session.id);
    turnRef.current = null;
    setStreaming(false);
    setMessages((prev) => prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)));
  };

  const handleFeedScroll = () => {
    const el = feedRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
    stickToBottomRef.current = nearBottom;
    setAtBottom(nearBottom);
  };

  const jumpToBottom = () => {
    const el = feedRef.current;
    if (!el) return;
    stickToBottomRef.current = true;
    setAtBottom(true);
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  const commitRename = () => {
    setEditing(false);
    const trimmed = draftLabel.trim();
    if (trimmed && trimmed !== session.label) {
      onRename(session.id, trimmed);
    } else {
      setDraftLabel(session.label);
    }
  };

  const primaryPath = session.permittedPaths[0]?.path || session.cwd;
  const rootFolderName = basename(primaryPath) || primaryPath;

  const handleCopyPath = (e: React.MouseEvent) => {
    e.stopPropagation();
    host.clipboard.write(primaryPath);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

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
      if (paths.length === 0) return;
      setAttachments((prev) => {
        const next = [...prev];
        for (const p of paths) {
          if (!next.includes(p)) next.push(p);
        }
        return next;
      });
    });
  };

  return (
    <div
      className={`terminal-pane chat-pane${isFocused ? ' focused' : ''}${isSwapTarget ? ' drag-over' : ''}${
        !isVisible ? ' hidden-pane' : ''
      }`}
      data-pane-id={session.id}
      style={{ gridArea, order: gridOrder }}
      onMouseDown={() => onFocus(session.id)}
      onDragOver={handleFileDragOver}
      onDragLeave={handleFileDragLeave}
      onDrop={handleFileDrop}
    >
      <div
        className="pane-header"
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData('text/jscode-pane', session.id);
          e.dataTransfer.effectAllowed = 'move';
          onDragStartPane(session.id);
        }}
        onDragEnd={onDragEndPane}
      >
        <div className="pane-header-left">
          {session.lineage.kind === 'overlord' && (
            <Crown size={12} className="overlord-crown" aria-label="Overlord" />
          )}
          <span
            className="pane-cli-mark"
            style={{ color: preset.accent }}
            title={agentUi.displayName}
          >
            <CliIcon kind={displayKind} size={15} />
          </span>
          {editing ? (
            <input
              className="pane-label-input"
              autoFocus
              value={draftLabel}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setDraftLabel(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') {
                  setDraftLabel(session.label);
                  setEditing(false);
                }
              }}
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
          <span className={`status-dot ${streaming ? 'running' : session.status}`} />
          <span
            className="pane-cwd"
            onClick={handleCopyPath}
            title={`${primaryPath} — click to copy`}
          >
            {copied ? (
              <span style={{ color: '#4ade80', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <Check size={11} /> copied
              </span>
            ) : (
              rootFolderName
            )}
          </span>
          {session.permittedPaths.length > 1 && (
            <span
              className="pane-context-badge"
              style={{ color: preset.accent }}
              title={session.permittedPaths.map((p) => p.path).join('\n')}
            >
              +{session.permittedPaths.length - 1}
            </span>
          )}
        </div>

        <div className="pane-actions" onClick={(e) => e.stopPropagation()}>
          <button
            className="icon-btn"
            onClick={() => onSwitchViewMode(session.id, 'terminal')}
            title={
              agentUi.supportsTerminalResume
                ? 'Switch to Terminal view (resumes chat)'
                : 'Switch to Terminal view'
            }
          >
            <TerminalIcon size={12} />
          </button>
          <button
            className="icon-btn"
            onClick={() => onRestart(session.id)}
            title="New conversation"
          >
            <RotateCw size={12} />
          </button>
          <button
            className="icon-btn"
            onClick={() => onToggleMaximize(session.id)}
            title={isMaximized ? 'Restore grid' : 'Maximize pane'}
          >
            {isMaximized ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
          </button>
          <button
            className="icon-btn"
            onClick={() => onMinimize(session.id)}
            title="Minimize to tray"
          >
            <Minus size={12} />
          </button>
          <button className="icon-btn" onClick={() => onClose(session.id)} title="Close pane">
            <X size={12} />
          </button>
        </div>
      </div>

      {strip}

      {needsTerminalFallback && (
        <div className="pane-context-bar">
          <span>Needs approval in Terminal.</span>
          <button
            className="secondary-btn"
            onClick={() => onSwitchViewMode(session.id, 'terminal')}
          >
            Switch to Terminal
          </button>
        </div>
      )}

      <div className="chat-body">
        <div ref={feedRef} className="chat-feed" onScroll={handleFeedScroll}>
          {messages.map((msg) => (
            <ChatMessageView key={msg.id} message={msg} />
          ))}
        </div>

        {!atBottom && messages.length > 0 && (
          <button
            type="button"
            className="chat-jump-btn"
            onClick={jumpToBottom}
            title="Jump to latest"
          >
            <ArrowDown size={13} />
          </button>
        )}

        {fileDragActive && <div className="pane-file-drop-overlay">Drop to attach file path</div>}
      </div>

      <ChatComposer
        cliKind={displayKind}
        value={draft}
        placeholder={agentUi.placeholder}
        effortLabel={agentUi.effortLabel}
        catalog={catalog}
        model={session.model ?? ''}
        effort={session.effort ?? ''}
        mode={session.mode ?? catalog.defaultMode ?? ''}
        streaming={streaming}
        attachments={attachments}
        accent={preset.accent}
        onChange={setDraft}
        onModelChange={(model) => onUpdateModelConfig(session.id, { model })}
        onEffortChange={(effort) => onUpdateModelConfig(session.id, { effort })}
        onModeChange={(mode) => onUpdateModelConfig(session.id, { mode })}
        onAttachFiles={(files) => {
          const pending = Array.from(files).map(async (file) => {
            const original = host.fs.getPathForFile(file);
            if (!isImageFile(file, original)) return original;
            try {
              const data = new Uint8Array(await file.arrayBuffer());
              return await host.clipboard.saveDroppedImage(file.name, data);
            } catch {
              return original;
            }
          });
          void Promise.all(pending).then((resolved) => {
            const paths = resolved.filter(Boolean);
            if (paths.length === 0) return;
            setAttachments((prev) => {
              const next = [...prev];
              for (const p of paths) {
                if (!next.includes(p)) next.push(p);
              }
              return next;
            });
          });
        }}
        onRemoveAttachment={(path) => setAttachments((prev) => prev.filter((p) => p !== path))}
        onSend={handleSend}
        onAbort={handleAbort}
      />
    </div>
  );
};
