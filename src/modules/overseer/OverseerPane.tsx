import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  Bot,
  Check,
  ChevronDown,
  ImagePlus,
  RotateCw,
  X,
} from 'lucide-react';
import { useModuleApi } from '../../core';
import {
  AppSettings,
  CLI_PRESETS,
  ChatCliKind,
  AgentRoles,
  CliModelCatalog,
  ContextUse,
} from '../../types';
import { CliIcon } from '../../components/CliIcons';
import { trimTrailingSep } from '../../paths';
import { getAgentUi } from '../chat/agents';
import { ChatComposer } from '../chat/ChatComposer';
import { ChatMessageView, ChatTurnMessage } from '../chat/ChatMessageView';
import { ChatWorkingRow } from '../chat/ChatWorkingRow';
import { composePrompt } from '../chat/slashMenu';
import { useSlashCommands } from '../chat/useSlashCommands';
import { AgentRolesMenu } from './AgentRolesMenu';
import { buildCliHandoffPrompt, OverseerHandoffMessage } from './handoff';

export interface OverseerPaneProps {
  isOpen: boolean;
  pinnedRoots: string[];
  attachedFolders: string[];
  agentRoles: AgentRoles | undefined;
  homeDir: string;
  overseerName: string;
  overseerIcon?: string;
  overseerCli: ChatCliKind;
  pendingExternalPrompt: { seq: number; text: string } | null;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onOpenImages: (paths: string[], index: number) => void;
  onClose: () => void;
}

const OVERSEER_CHAT_ID = 'overseer';
const CLI_OPTIONS: ChatCliKind[] = ['claude', 'agy', 'codex'];
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|heic|tiff?|bmp)$/i;

function isImageFile(file: File, filePath: string): boolean {
  return file.type.startsWith('image/') || IMAGE_EXT_RE.test(filePath || file.name);
}

function normalizePath(p: string): string {
  return trimTrailingSep(p) || p;
}

function readOnlyModeForCli(cli: ChatCliKind): string {
  return cli === 'codex' ? 'read-only' : 'plan';
}

let lastOverseerTurn = 0;

export const OverseerPane: React.FC<OverseerPaneProps> = ({
  isOpen,
  pinnedRoots,
  attachedFolders,
  agentRoles,
  homeDir,
  overseerName,
  overseerIcon,
  overseerCli,
  pendingExternalPrompt,
  onUpdateSettings,
  onOpenImages,
  onClose,
}) => {
  const api = useModuleApi();
  const { host } = api;
  const agentUi = getAgentUi(overseerCli);
  const preset = CLI_PRESETS[overseerCli];

  const [catalog, setCatalog] = useState<CliModelCatalog>(agentUi.fallbackCatalog);
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [messages, setMessages] = useState<ChatTurnMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<string[]>([]);
  const [queued, setQueued] = useState<string[]>([]);
  const [context, setContext] = useState<ContextUse | undefined>(undefined);
  const [streaming, setStreaming] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [fileDragActive, setFileDragActive] = useState(false);

  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(overseerName);
  const [cliMenuOpen, setCliMenuOpen] = useState(false);

  const feedRef = useRef<HTMLDivElement | null>(null);
  const cliMenuRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const turnRef = useRef<number | null>(null);
  const pendingHandoffFromRef = useRef<ChatCliKind | null>(null);
  const messagesRef = useRef<ChatTurnMessage[]>(messages);
  messagesRef.current = messages;
  const lastHandledPromptSeqRef = useRef<number>(0);

  useEffect(() => {
    setDraftName(overseerName);
  }, [overseerName]);

  useEffect(() => {
    if (!cliMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (cliMenuRef.current && !cliMenuRef.current.contains(e.target as Node)) {
        setCliMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCliMenuOpen(false);
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [cliMenuOpen]);

  useEffect(() => {
    let active = true;
    setCatalog(agentUi.fallbackCatalog);
    host.chat
      .getModels(overseerCli)
      .then((res) => {
        if (active && res && res.models.length > 0) setCatalog(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [host, overseerCli, agentUi]);

  // Subscribe to streaming chat events for the overseer.
  useEffect(() => {
    return host.chat.onEvent((ev) => {
      if (ev.id !== OVERSEER_CHAT_ID || ev.turn !== turnRef.current) return;

      if (ev.type === 'assistant_delta') {
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (last && last.role === 'assistant' && last.streaming) {
            return [...prev.slice(0, -1), { ...last, text: last.text + ev.text }];
          }
          return [
            ...prev,
            {
              id: `ov-asst-${Date.now()}-${prev.length}`,
              role: 'assistant',
              text: ev.text,
              streaming: true,
            },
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
              id: `ov-asst-${Date.now()}-${prev.length}`,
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
            const existing = last.tools ?? [];
            const idx = existing.findIndex((t) => t.toolId === ev.toolId);
            const tools =
              idx >= 0
                ? existing.map((t, i) =>
                    i === idx
                      ? { ...t, name: ev.name, inputSummary: ev.inputSummary || t.inputSummary }
                      : t
                  )
                : [...existing, nextTool];
            const text = last.text && !last.text.endsWith('\n') ? `${last.text}\n\n` : last.text;
            return [...prev.slice(0, -1), { ...last, text, tools }];
          }
          return [
            ...prev,
            {
              id: `ov-asst-${Date.now()}-${prev.length}`,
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

      if (ev.type === 'context') {
        setContext({ used: ev.used, window: ev.window });
        return;
      }

      if (ev.type === 'error') {
        setMessages((prev) => [
          ...prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
          { id: `ov-err-${Date.now()}`, role: 'error', text: ev.message },
        ]);
        return;
      }

      if (ev.type === 'turn_done' || ev.type === 'exit') {
        setStreaming(false);
        setMessages((prev) => prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)));
      }
    });
  }, [host]);

  useEffect(() => {
    const el = feedRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, streaming]);

  const effectiveCwd = pinnedRoots[0] || homeDir;
  const commands = useSlashCommands(overseerCli, effectiveCwd, streaming);

  const extraDirs = useMemo(() => {
    const seen = new Set<string>();
    const dirs: string[] = [];
    for (const root of [...pinnedRoots, ...attachedFolders]) {
      const norm = normalizePath(root);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        dirs.push(norm);
      }
    }
    return dirs;
  }, [pinnedRoots, attachedFolders]);

function selectedFirst<T>(items: readonly T[], match: (item: T) => boolean): T[] {
  const idx = items.findIndex(match);
  if (idx <= 0) return [...items];
  return [items[idx], ...items.slice(0, idx), ...items.slice(idx + 1)];
}

  // No permission mode to choose: the overseer never edits files itself.
  // Put the selected option first so native macOS dropdowns always open consistently downward.
  const composerCatalog = useMemo<CliModelCatalog>(
    () => ({
      ...catalog,
      models: selectedFirst(catalog.models, (m) => m.id === model),
      efforts: selectedFirst(catalog.efforts, (e) => e.id === effort),
      modes: [],
    }),
    [catalog, model, effort]
  );

  const orderedClis = useMemo(
    () => selectedFirst(CLI_OPTIONS, (cli) => cli === overseerCli),
    [overseerCli]
  );

  const sendPrompt = useCallback(
    async (visiblePrompt: string) => {
      const turn = ++lastOverseerTurn;
      turnRef.current = turn;
      setStreaming(true);
      stickToBottomRef.current = true;
      setAtBottom(true);

      let promptToSend = visiblePrompt;
      const handoffFrom = pendingHandoffFromRef.current;
      if (handoffFrom) {
        pendingHandoffFromRef.current = null;
        const history: OverseerHandoffMessage[] = messagesRef.current
          .filter((m): m is ChatTurnMessage & { role: 'user' | 'assistant' } =>
            m.role === 'user' || m.role === 'assistant'
          )
          .map((m) => ({
            role: m.role,
            text: m.text,
            tools: m.tools?.map((t) =>
              t.inputSummary ? `${t.name}(${t.inputSummary})` : t.name
            ),
          }));
        promptToSend = buildCliHandoffPrompt(history, visiblePrompt, handoffFrom, overseerCli);
      }

      setMessages((prev) => [
        ...prev,
        { id: `ov-usr-${Date.now()}`, role: 'user', text: visiblePrompt },
        { id: `ov-asst-${Date.now() + 1}`, role: 'assistant', text: '', streaming: true },
      ]);

      const res = await host.chat.send({
        id: OVERSEER_CHAT_ID,
        cliKind: overseerCli,
        cwd: effectiveCwd,
        prompt: promptToSend,
        model: model || undefined,
        effort: effort || undefined,
        mode: readOnlyModeForCli(overseerCli),
        extraDirs,
        isOverseer: true,
        turn,
      });

      if (!res.ok && turnRef.current === turn) {
        setStreaming(false);
        setMessages((prev) => [
          ...prev.filter((m) => !m.streaming || m.text),
          { id: `ov-err-${Date.now()}`, role: 'error', text: res.error || 'Failed to run CLI' },
        ]);
      }
    },
    [host, overseerCli, effectiveCwd, model, effort, extraDirs]
  );

  useEffect(() => api.events.on('chat:prompt', ({ paneId, text }) => {
    if (paneId === OVERSEER_CHAT_ID) setQueued(prev => [...prev, text]);
  }), [api]);

  // Dispatch queued prompts after current turn finishes.
  // A layout effect, so the chat never shows as idle in between.
  useLayoutEffect(() => {
    if (streaming || queued.length === 0) return;
    const [next, ...rest] = queued;
    setQueued(rest);
    void sendPrompt(next);
  }, [streaming, queued, sendPrompt]);

  // Handle programmatic prompts (e.g. "Start Dev Server" from sidebar context menu).
  useEffect(() => {
    if (!pendingExternalPrompt) return;
    if (pendingExternalPrompt.seq === lastHandledPromptSeqRef.current) return;
    lastHandledPromptSeqRef.current = pendingExternalPrompt.seq;
    const text = pendingExternalPrompt.text.trim();
    if (!text) return;
    if (streaming) {
      setQueued((prev) => [...prev, text]);
    } else {
      void sendPrompt(text);
    }
  }, [pendingExternalPrompt, streaming, sendPrompt]);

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

  const handleAbort = () => {
    void host.chat.abort(OVERSEER_CHAT_ID);
    turnRef.current = null;
    setStreaming(false);
    setMessages((prev) => prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)));
  };

  /** Stopping the reply lets the queue send its first message, so this one goes to the front. */
  const handleSendQueuedNow = (index: number) => {
    setQueued((prev) => [prev[index], ...prev.filter((_, i) => i !== index)]);
    handleAbort();
  };

  const handleSwitchCli =(nextCli: ChatCliKind) => {
    if (nextCli === overseerCli) return;
    if (streaming) {
      void host.chat.abort(OVERSEER_CHAT_ID);
      turnRef.current = null;
      setStreaming(false);
      setMessages((prev) => prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)));
    }
    if (messagesRef.current.length > 0 && !pendingHandoffFromRef.current) {
      pendingHandoffFromRef.current = overseerCli;
    }
    void host.chat.kill(OVERSEER_CHAT_ID);
    setModel('');
    setEffort('');
    setContext(undefined);
    onUpdateSettings({ overseerCli: nextCli });
  };

  const handleNewChat = () => {
    void host.chat.kill(OVERSEER_CHAT_ID);
    turnRef.current = null;
    pendingHandoffFromRef.current = null;
    setStreaming(false);
    setMessages([]);
    setQueued([]);
    setContext(undefined);
  };

  const handleSaveName = () => {
    const trimmed = draftName.trim() || 'Overseer';
    setDraftName(trimmed);
    if (trimmed !== overseerName) {
      onUpdateSettings({ overseerName: trimmed });
    }
  };

  const handlePickIcon = async () => {
    const updated = await host.settings.pickOverseerIcon();
    if (updated) {
      onUpdateSettings({ overseerIcon: updated.overseerIcon });
    }
  };

  const handleClearIcon = async () => {
    const updated = await host.settings.clearOverseerIcon();
    onUpdateSettings({ overseerIcon: updated.overseerIcon });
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

  const projectCount = pinnedRoots.length;
  const projectLabel = `${projectCount} ${projectCount === 1 ? 'project' : 'projects'}`;

  return (
    <div
      className="overseer-stage"
      style={{ display: isOpen ? 'flex' : 'none' }}
      onDragOver={handleFileDragOver}
      onDragLeave={handleFileDragLeave}
      onDrop={handleFileDrop}
    >
      <div className="terminal-pane chat-pane overseer-pane focused">
        <div className="pane-header overseer-header">
          <div className="pane-header-left">
            <button
              type="button"
              className="overseer-avatar"
              onClick={() => void handlePickIcon()}
              onContextMenu={(e) => {
                if (!overseerIcon) return;
                e.preventDefault();
                void handleClearIcon();
              }}
              title={overseerIcon ? 'Click to change icon, right-click to clear' : 'Click to upload icon'}
            >
              {overseerIcon ? (
                <img src={overseerIcon} alt="" className="overseer-avatar-img" />
              ) : (
                <Bot size={14} />
              )}
            </button>
            {editingName ? (
              <input
                className="pane-label-input"
                autoFocus
                value={draftName}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => setDraftName(e.target.value)}
                onBlur={() => {
                  handleSaveName();
                  setEditingName(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSaveName();
                    setEditingName(false);
                  } else if (e.key === 'Escape') {
                    setDraftName(overseerName);
                    setEditingName(false);
                  }
                }}
              />
            ) : (
              <span
                className="pane-label"
                onDoubleClick={() => setEditingName(true)}
                title="Double-click to rename"
              >
                {overseerName}
              </span>
            )}
            <span className={`status-dot ${streaming ? 'working' : 'idle'}`} />
            <span className="pane-cwd" title={pinnedRoots.join('\n')}>
              {projectLabel}
            </span>
          </div>

          <div className="pane-actions">
            {agentRoles && (
              <AgentRolesMenu roles={agentRoles} onChange={(next) => onUpdateSettings({ agentRoles: next })} />
            )}
            <div ref={cliMenuRef} className="overseer-cli-dropdown">
              <button
                type="button"
                className={`chat-inline-select overseer-cli-trigger${cliMenuOpen ? ' open' : ''}`}
                onClick={() => setCliMenuOpen((v) => !v)}
                aria-haspopup="listbox"
                aria-expanded={cliMenuOpen}
                title="Switch agent CLI (hands off conversation context)"
              >
                <span style={{ color: preset.accent, display: 'inline-flex' }}>
                  <CliIcon kind={overseerCli} size={13} />
                </span>
                <span className="chat-select-text">{agentUi.displayName}</span>
                <ChevronDown size={12} className="chat-select-chevron" />
              </button>

              {cliMenuOpen && (
                <div className="overseer-cli-menu" role="listbox" aria-label="Overseer CLI">
                  {orderedClis.map((cli) => {
                    const active = cli === overseerCli;
                    const cliPreset = CLI_PRESETS[cli];
                    return (
                      <button
                        key={cli}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={`overseer-cli-option${active ? ' active' : ''}`}
                        onClick={() => {
                          setCliMenuOpen(false);
                          handleSwitchCli(cli);
                        }}
                      >
                        <span style={{ color: cliPreset.accent, display: 'inline-flex' }}>
                          <CliIcon kind={cli} size={13} />
                        </span>
                        <span className="overseer-cli-option-label">
                          {getAgentUi(cli).displayName}
                        </span>
                        {active && <Check size={12} className="overseer-cli-option-check" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <button
              type="button"
              className="icon-btn"
              onClick={() => void handlePickIcon()}
              title={overseerIcon ? 'Change icon' : 'Upload icon'}
            >
              <ImagePlus size={12} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={handleNewChat}
              title="New conversation"
            >
              <RotateCw size={12} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              title="Back to workspace"
            >
              <X size={12} />
            </button>
          </div>
        </div>

        <div className="chat-body">
          <div ref={feedRef} className="chat-feed" onScroll={handleFeedScroll}>
            <div className="chat-feed-inner">
              {messages.length === 0 ? (
                <div className="overseer-empty">
                  <div className="overseer-empty-avatar">
                    {overseerIcon ? (
                      <img src={overseerIcon} alt="" className="overseer-empty-avatar-img" />
                    ) : (
                      <Bot size={28} />
                    )}
                  </div>
                  <h2 className="overseer-empty-title">{overseerName}</h2>
                  <p className="overseer-empty-desc">
                    Ask about {projectLabel}, hand work to planner, implementer, reviewer and other
                    agents, check on them, or manage dev servers.
                  </p>
                </div>
              ) : (
                messages.map((msg, idx) => {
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
                      cwd={effectiveCwd}
                      onCopy={(text) => host.clipboard.write(text)}
                      onRetry={retryPrompt ? () => void sendPrompt(retryPrompt!) : undefined}
                      onOpenFile={(filePath) => void api.files.open(filePath)}
                      onOpenUrl={(url) => void host.url.openExternal(url)}
                      onOpenImages={onOpenImages}
                    />
                  );
                })
              )}
              {streaming && (
                <ChatWorkingRow
                  key={turnRef.current}
                  cliKind={overseerCli}
                  name={overseerName}
                  accent={preset.accent}
                  tools={messages.at(-1)?.tools}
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

          <ChatComposer
            cliKind={overseerCli}
            value={draft}
            placeholder={`Ask ${overseerName} anything about your workspace...`}
            effortLabel={agentUi.effortLabel}
            folderName={projectLabel}
            commands={commands}
            catalog={composerCatalog}
            model={model}
            effort={effort}
            mode={readOnlyModeForCli(overseerCli)}
            streaming={streaming}
            attachments={attachments}
            queued={queued}
            context={context}
            accent={preset.accent}
            onChange={setDraft}
            onModelChange={setModel}
            onEffortChange={setEffort}
            onModeChange={() => {}}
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
            onSend={() => void handleSend()}
            onAbort={handleAbort}
          />

          {fileDragActive && <div className="pane-file-drop-overlay">Drop to attach file path</div>}
        </div>
      </div>
    </div>
  );
};
