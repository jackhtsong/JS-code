import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  Check,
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
  ContextUse,
  PermissionRequest,
  TerminalSession,
} from '../../types';
import { CliIcon } from '../../components/CliIcons';
import { basename, dirname, trimTrailingSep } from '../../paths';
import { getAgentUi } from './agents';
import { ChatComposer } from './ChatComposer';
import { ChatMessageView, ChatTurnMessage } from './ChatMessageView';
import { ChatWorkingRow } from './ChatWorkingRow';
import { PermissionCard } from './PermissionCard';
import { withoutRole } from './rolePrompt';
import { composePrompt } from './slashMenu';
import { ownStep, runningSubagents } from './subagents';
import { useSlashCommands } from './useSlashCommands';
import { PlanCard } from '../team/PlanCard';
import { clearCachedChat, getCachedChat, setCachedChat } from './chatStore';

export interface ChatPaneProps {
  session: TerminalSession;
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
  onInitialPromptTaken: (id: string) => void;
  onOpenImages: (paths: string[], index: number) => void;
  onDragStartPane: (id: string) => void;
  onDragEndPane: () => void;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|heic|tiff?|bmp)$/i;
const PERMISSION_HINT_RE = /\b(permission|approve|approval|not allowed|denied|sandbox|interactive|trusted directory)\b/i;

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
  onInitialPromptTaken,
  onOpenImages,
  onDragStartPane,
  onDragEndPane,
}) => {
  const api = useModuleApi();
  const { host } = api;
  const chatCli: ChatCliKind =
    session.cliKind === 'claude' || session.cliKind === 'agy' || session.cliKind === 'codex'
      ? session.cliKind
      : 'claude';
  const agentUi = getAgentUi(chatCli);
  const displayKind = session.cliKind;
  const preset = CLI_PRESETS[displayKind];

  const initialCache = getCachedChat(session.id, session.restartCount);
  const [catalog, setCatalog] = useState<CliModelCatalog>(agentUi.fallbackCatalog);
  const [messages, setMessages] = useState<ChatTurnMessage[]>(() => initialCache?.messages ?? []);
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<string[]>([]);
  const [queued, setQueued] = useState<string[]>([]);
  /** Not kept across a switch to the terminal, where the chat can grow unseen. */
  const [context, setContext] = useState<ContextUse | undefined>(undefined);
  const [streaming, setStreaming] = useState(false);
  /** Background subagents can outlive the reply, until the CLI exits. */
  const [hasBackground, setHasBackground] = useState(false);
  const [needsTerminalFallback, setNeedsTerminalFallback] = useState(false);
  /** Open questions of this turn, oldest first. */
  const [permissions, setPermissions] = useState<PermissionRequest[]>([]);
  const commands = useSlashCommands(chatCli, session.cwd, streaming);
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
  const prevRestartRef = useRef(session.restartCount);
  useEffect(() => {
    if (session.restartCount === prevRestartRef.current) return;
    prevRestartRef.current = session.restartCount;
    clearCachedChat(session.id);
    setMessages([]);
    setQueued([]);
    setContext(undefined);
    setStreaming(false);
    setHasBackground(false);
    setPermissions([]);
    setNeedsTerminalFallback(false);
    turnRef.current = null;
  }, [session.id, session.restartCount]);

  // Persist messages in memory across Terminal <-> Chat view switches.
  useEffect(() => {
    setCachedChat(session.id, { messages, restartCount: session.restartCount });
  }, [session.id, session.restartCount, messages]);

  // Hydrate conversation history from disk (e.g. when switching from Terminal -> Chat).
  useEffect(() => {
    let active = true;
    host.chat
      .getHistory({ id: session.id, cliKind: chatCli, cwd: session.cwd })
      .then((history) => {
        if (!active || !history || history.length === 0) return;
        setMessages((prev) => {
          if (prev.some((m) => m.streaming)) return prev;
          return history.length >= prev.length ? history : prev;
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [host, session.id, session.cwd, session.restartCount, chatCli]);

  const lastPrompt = messages.filter((m) => m.role === 'user').at(-1)?.text;
  const task = lastPrompt === undefined ? null : withoutRole(lastPrompt).split('\n', 1)[0];
  const lastTools = messages[messages.length - 1]?.tools;
  const activeTool = ownStep(lastTools);
  const stepTool = activeTool?.name;
  const stepDetail = activeTool?.inputSummary ?? '';
  const subagents = useMemo(
    () => (streaming || hasBackground ? runningSubagents(lastTools) : []),
    [streaming, hasBackground, lastTools]
  );
  // A new list on every tool call, but mostly with the same content.
  const subagentsKey = JSON.stringify(subagents);
  const asking = permissions.length > 0;
  useEffect(() => {
    const step = stepTool ? { tool: stepTool, detail: stepDetail } : null;
    onTurnChange(session.id, { replying: streaming, asking, task, step, subagents });
  }, [streaming, asking, task, stepTool, stepDetail, subagentsKey, session.id, onTurnChange]);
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
            parentToolId: ev.parentToolId,
            path: ev.path,
            done: false,
          };
          if (last && last.role === 'assistant' && last.streaming) {
            const existing = last.tools ?? [];
            const idx = existing.findIndex((t) => t.toolId === ev.toolId);
            const tools =
              idx >= 0
                ? existing.map((t, i) =>
                    i === idx ? { ...t, name: ev.name, inputSummary: ev.inputSummary || t.inputSummary,
                      parentToolId: ev.parentToolId ?? t.parentToolId, path: ev.path ?? t.path } : t
                  )
                : [...existing, nextTool];
            // Separate text streamed before a tool call from text that arrives after it.
            const text =
              last.text && !last.text.endsWith('\n') ? `${last.text}\n\n` : last.text;
            return [...prev.slice(0, -1), { ...last, text, tools }];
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
              ? { ...t, done: true, ok: ev.ok, outputSummary: ev.outputSummary, path: ev.path ?? t.path }
              : t
          );
          return [...prev.slice(0, -1), { ...last, tools }];
        });
        return;
      }

      if (ev.type === 'background_task') {
        if (ev.running) setHasBackground(true);
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (!last?.tools?.some((t) => t.toolId === ev.toolId)) return prev;
          const tools = last.tools.map((t) => (t.toolId === ev.toolId ? { ...t, background: ev.running, path: ev.path ?? t.path } : t));
          return [...prev.slice(0, -1), { ...last, tools }];
        });
        return;
      }

      if (ev.type === 'permission_request') {
        const { requestId, title, detail, canRemember } = ev;
        setPermissions((prev) => [...prev, { requestId, title, detail, canRemember }]);
        return;
      }

      if (ev.type === 'permission_resolved') {
        setPermissions((prev) => prev.filter((p) => p.requestId !== ev.requestId));
        return;
      }

      if (ev.type === 'context') {
        setContext({ used: ev.used, window: ev.window });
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
        if (ev.type === 'exit') {
          setHasBackground(false);
          setPermissions([]);
        }
        setMessages((prev) => prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)));
      }
    });
  }, [host, session.id]);

  // Auto-scroll when pinned to bottom.
  useEffect(() => {
    const el = feedRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, streaming]);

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

  const sendPrompt = async (fullPrompt: string) => {
    const turn = ++lastTurn;
    turnRef.current = turn;
    setPermissions([]);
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
      isOverseer: session.isOverseer || undefined,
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

  // The ref keeps a second run of the effect, as in development, from sending it twice.
  const initialPromptRef = useRef(session.initialPrompt);
  useEffect(() => {
    const prompt = initialPromptRef.current;
    if (!prompt) return;
    initialPromptRef.current = undefined;
    setQueued((prev) => [...prev, prompt]);
    onInitialPromptTaken(session.id);
  }, [session.id, onInitialPromptTaken]);

  useEffect(
    () =>
      api.events.on('chat:prompt', ({ paneId, text, draft }) => {
        if (paneId !== session.id) return;
        if (draft) setDraft((prev) => (prev ? `${prev}\n\n${text}` : text));
        else setQueued((prev) => [...prev, text]);
      }),
    [api, session.id]
  );

  // Auto-dispatch the next queued prompt once the current turn finishes.
  // A layout effect, so the chat never shows as idle in between.
  useLayoutEffect(() => {
    if (streaming || queued.length === 0) return;
    const [next, ...rest] = queued;
    setQueued(rest);
    void sendPrompt(next);
  }, [streaming, queued]);

  const handleSend = async () => {
    const trimmed = draft.trim();
    if (!trimmed && attachments.length === 0) return;

    const fullPrompt = composePrompt(trimmed, attachments);

    setDraft('');
    setAttachments([]);

    if (streaming) {
      setQueued((prev) => [...prev, fullPrompt]);
      return;
    }

    await sendPrompt(fullPrompt);
  };

  const handlePasteImage = async () => {
    try {
      const saved = await host.clipboard.saveImage();
      if (!saved) return;
      setAttachments((prev) => (prev.includes(saved) ? prev : [...prev, saved]));
    } catch {
      // Clipboard has no image
    }
  };

  const handleAbort = () => {
    void host.chat.abort(session.id);
    turnRef.current = null;
    setStreaming(false);
    setHasBackground(false);
    setPermissions([]);
    setMessages((prev) => prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)));
  };

  /** Stopping the reply lets the queue send its first message, so this one goes to the front. */
  const handleSendQueuedNow = (index: number) => {
    setQueued((prev) => [prev[index], ...prev.filter((_, i) => i !== index)]);
    handleAbort();
  };

  const handleFeedScroll =() => {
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
          <span
            className="pane-cli-mark"
            style={{ color: session.color ?? preset.accent }}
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
          <span className={`status-dot ${streaming ? 'working' : 'idle'}`} />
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
          <div className="chat-feed-inner">
            {messages.map((msg, idx) => {
              let retryPrompt: string | undefined;
              if (msg.role !== 'user' && !streaming) {
                for (let i = idx - 1; i >= 0; i--) {
                  if (messages[i].role === 'user') {
                    retryPrompt = messages[i].text;
                    break;
                  }
                }
              }
              return (
                <ChatMessageView
                  key={msg.id}
                  message={msg}
                  cwd={session.cwd}
                  onCopy={(text) => host.clipboard.write(text)}
                  onRetry={retryPrompt ? () => void sendPrompt(retryPrompt!) : undefined}
                  onOpenFile={(filePath) => void api.files.open(filePath)}
                  onOpenUrl={(url) => void host.url.openExternal(url)}
                  onOpenImages={onOpenImages}
                />
              );
            })}
            {streaming && (
              <ChatWorkingRow
                key={turnRef.current}
                cliKind={displayKind}
                name={agentUi.displayName}
                accent={preset.accent}
                tools={lastTools}
              />
            )}
          </div>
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

        {permissions[0] && (
          <PermissionCard
            key={permissions[0].requestId}
            request={permissions[0]}
            more={permissions.length - 1}
            onAnswer={(answer) =>
              void host.chat.answerPermission(session.id, permissions[0].requestId, answer)
            }
          />
        )}

        {session.teamPlan && (
          <PlanCard
            plan={session.teamPlan}
            onAnswer={(approved) => void host.team.answer(session.id, approved)}
          />
        )}

        <ChatComposer
          cliKind={displayKind}
          value={draft}
          placeholder="Describe a task or ask a question"
          effortLabel={agentUi.effortLabel}
          folderName={rootFolderName}
          commands={commands}
          catalog={catalog}
          model={session.model ?? ''}
          effort={session.effort ?? ''}
          mode={session.mode ?? catalog.defaultMode ?? ''}
          streaming={streaming}
          attachments={attachments}
          queued={queued}
          context={context}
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
          onRemoveQueued={(index) => setQueued((prev) => prev.filter((_, i) => i !== index))}
          onSendQueuedNow={handleSendQueuedNow}
          onPasteImage={() => void handlePasteImage()}
          onSend={handleSend}
          onAbort={handleAbort}
        />

        {fileDragActive && <div className="pane-file-drop-overlay">Drop to attach file path</div>}
      </div>
    </div>
  );
};
