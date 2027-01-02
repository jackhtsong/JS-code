import React, { useRef, useEffect, useState } from 'react';
import { ArrowUp, ChevronDown, Folder, Plus, Shield, SquareSlash, Square, X } from 'lucide-react';
import type { CliKind, CliModelCatalog, ContextUse, SlashCommand } from '../../types';
import { isImagePath } from '../../images';
import { basename } from '../../paths';
import { useImage } from '../images/useImage';
import { ContextBar } from './ContextBar';
import { insertCommand, matchCommands, slashQuery } from './slashMenu';

interface ChatComposerProps {
  cliKind: CliKind;
  value: string;
  placeholder: string;
  effortLabel: string;
  folderName?: string;
  commands: SlashCommand[];
  catalog: CliModelCatalog;
  model: string;
  effort: string;
  mode: string;
  streaming: boolean;
  attachments: string[];
  queued: string[];
  context?: ContextUse;
  accent: string;
  onChange: (next: string) => void;
  onModelChange: (nextModel: string) => void;
  onEffortChange: (nextEffort: string) => void;
  onModeChange: (nextMode: string) => void;
  onAttachFiles: (files: FileList) => void;
  onRemoveAttachment: (path: string) => void;
  onRemoveQueued: (index: number) => void;
  /** Stops the current reply and sends this message next. */
  onSendQueuedNow: (index: number) => void;
  onPasteImage: () => void;
  onSend: () => void;
  onAbort: () => void;
}

const AttachedImage: React.FC<{ path: string }> = ({ path }) => {
  const image = useImage(path);
  return image.status === 'ready' ? (
    <img className="chat-attachment-thumb" src={image.url} alt={basename(path)} />
  ) : (
    <span className="chat-attachment-name">{basename(path)}</span>
  );
};

export const ChatComposer: React.FC<ChatComposerProps> = ({
  cliKind,
  value,
  placeholder,
  effortLabel,
  folderName,
  commands,
  catalog,
  model,
  effort,
  mode,
  streaming,
  attachments,
  queued,
  context,
  accent,
  onChange,
  onModelChange,
  onEffortChange,
  onModeChange,
  onAttachFiles,
  onRemoveAttachment,
  onRemoveQueued,
  onSendQueuedNow,
  onPasteImage,
  onSend,
  onAbort,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(180, Math.max(24, el.scrollHeight))}px`;
  }, [value]);

  /** Opened with the button. Typing a command opens the list by itself. */
  const [menuOpen, setMenuOpen] = useState(false);
  /** Closed while a command was being typed. Stays closed until that text is gone. */
  const [dismissed, setDismissed] = useState(false);
  const [selected, setSelected] = useState(0);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const query = slashQuery(value);
  const matches = menuOpen || query !== null ? matchCommands(commands, query ?? '') : [];
  // A lone slash gets an answer even when there is nothing to list.
  const showMenu =
    menuOpen || (!dismissed && (matches.length > 0 || (query === '' && commands.length === 0)));
  const active = Math.min(selected, matches.length - 1);

  useEffect(() => {
    setSelected(0);
    if (query === null) setDismissed(false);
  }, [query]);

  useEffect(() => {
    menuRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active, showMenu]);

  const closeMenu = () => {
    setMenuOpen(false);
    setDismissed(query !== null);
  };

  const pickCommand = (command: SlashCommand) => {
    onChange(insertCommand(value, command));
    setMenuOpen(false);
    textareaRef.current?.focus();
  };

  const hasInput = value.trim().length > 0 || attachments.length > 0;
  const canSend = hasInput && !streaming;
  // A model can be set from outside, such as for a role, without being in the list.
  const models =
    !model || catalog.models.some((m) => m.id === model)
      ? catalog.models
      : [{ id: model, label: model }, ...catalog.models];
  const activeModelLabel = models.find((m) => m.id === model)?.label ?? models[0]?.label ?? 'Default';
  const activeEffortLabel =
    catalog.efforts.find((e) => e.id === effort)?.label ?? catalog.efforts[0]?.label ?? 'Default';
  const activeModeLabel =
    catalog.modes.find((m) => m.id === mode)?.label ?? catalog.modes[0]?.label ?? 'Accept Edits';

  return (
    <div className="chat-composer-shell">
      <div className="chat-composer-inner">
        {showMenu && (
          <div ref={menuRef} className="chat-slash-menu" role="listbox" aria-label="Commands">
            {matches.length === 0 && (
              <p>{commands.length === 0 ? 'This agent has no commands here.' : 'No matching commands.'}</p>
            )}
            {matches.map((command, i) => (
              <button
                key={command.insert}
                type="button"
                role="option"
                aria-selected={i === active}
                className="chat-slash-option"
                onMouseMove={() => setSelected(i)}
                // Keeps the focus in the message.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pickCommand(command)}
                title={command.description}
              >
                <span className="chat-slash-name">{command.insert}</span>
                <span className="chat-slash-desc">{command.description}</span>
              </button>
            ))}
          </div>
        )}

        <ContextBar context={context} />

        <div className="chat-composer" style={{ ['--cli-accent' as string]: accent }}>
          {queued.length > 0 && (
            <div className="chat-queued-list">
              {queued.map((item, idx) => (
                <div key={idx} className="chat-queued-item">
                  <span className="chat-queued-label">Queued</span>
                  <span className="chat-queued-text" title={item}>
                    {item.split('\n', 1)[0]}
                  </span>
                  <button
                    type="button"
                    className="chat-queued-send"
                    onClick={() => onSendQueuedNow(idx)}
                    title="Stop the current reply and send this message"
                  >
                    Send now
                  </button>
                  <button
                    type="button"
                    className="chat-attachment-remove"
                    onClick={() => onRemoveQueued(idx)}
                    title="Remove queued message"
                  >
                    <X size={10} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {attachments.length > 0 && (
            <div className="chat-attachments">
              {attachments.map((p) => (
                <span key={p} className="chat-attachment-chip" title={p}>
                  {isImagePath(p) ? (
                    <AttachedImage path={p} />
                  ) : (
                    <span className="chat-attachment-name">{basename(p)}</span>
                  )}
                  <button
                    type="button"
                    className="chat-attachment-remove"
                    onClick={() => onRemoveAttachment(p)}
                    title="Remove attachment"
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          )}

          <textarea
            ref={textareaRef}
            className="chat-input"
            rows={1}
            value={value}
            placeholder={streaming ? 'Type to queue the next message' : placeholder}
            onChange={(e) => onChange(e.target.value)}
            onPaste={(e) => {
              const hasImage = Array.from(e.clipboardData?.items ?? []).some((item) =>
                item.type.startsWith('image/')
              );
              if (hasImage) {
                e.preventDefault();
                onPasteImage();
              }
            }}
            onBlur={() => setMenuOpen(false)}
            onKeyDown={(e) => {
              if (showMenu && !e.nativeEvent.isComposing) {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  closeMenu();
                  return;
                }
                if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && matches.length > 0) {
                  e.preventDefault();
                  const step = e.key === 'ArrowDown' ? 1 : -1;
                  setSelected((active + step + matches.length) % matches.length);
                  return;
                }
                const command = matches[active];
                // Enter sends a command that is already typed out.
                if (command && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && value !== command.insert))) {
                  e.preventDefault();
                  pickCommand(command);
                  return;
                }
              }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (hasInput) onSend();
              } else if (e.key === 'Escape' && streaming) {
                e.preventDefault();
                onAbort();
              }
            }}
          />

          <input
            ref={fileInputRef}
            type="file"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                onAttachFiles(e.target.files);
              }
              e.target.value = '';
            }}
          />

          <div className="chat-composer-footer">
            <div className="chat-composer-left">
              <button
                type="button"
                className="chat-attach-btn"
                onClick={() => fileInputRef.current?.click()}
                title="Attach files"
                aria-label="Attach files"
              >
                <Plus size={15} />
              </button>
              <button
                type="button"
                className="chat-attach-btn"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  if (showMenu) closeMenu();
                  else setMenuOpen(true);
                  textareaRef.current?.focus();
                }}
                title="Commands"
                aria-label="Commands"
                aria-expanded={showMenu}
              >
                <SquareSlash size={14} />
              </button>
              {catalog.modes.length > 0 && (
                <label className="chat-inline-select mode" title="Permission mode">
                  <Shield size={13} className="chat-mode-shield" />
                  <span className="chat-select-text">{activeModeLabel}</span>
                  <ChevronDown size={13} className="chat-select-chevron" />
                  <select
                    className="chat-native-select"
                    value={mode}
                    onChange={(e) => onModeChange(e.target.value)}
                    aria-label="Permission mode"
                  >
                    {catalog.modes.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {folderName && (
                <span className="chat-control-folder" title={folderName}>
                  <Folder size={13} />
                  <span>{folderName}</span>
                </span>
              )}
            </div>

            <div className="chat-composer-right">
              <label className="chat-inline-select" title="Model">
                <span className="chat-select-text">{activeModelLabel}</span>
                <ChevronDown size={13} className="chat-select-chevron" />
                <select
                  className="chat-native-select"
                  value={model}
                  onChange={(e) => onModelChange(e.target.value)}
                  aria-label="Model"
                >
                  {models.map((opt) => (
                    <option key={opt.id || '__default'} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              {catalog.efforts.length > 0 && (
                <label className="chat-inline-select muted" title={effortLabel}>
                  <span className="chat-select-text">
                    {effort ? activeEffortLabel : effortLabel}
                  </span>
                  <ChevronDown size={13} className="chat-select-chevron" />
                  <select
                    className="chat-native-select"
                    value={effort}
                    onChange={(e) => onEffortChange(e.target.value)}
                    aria-label={effortLabel}
                  >
                    {catalog.efforts.map((opt) => (
                      <option key={opt.id || '__default'} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {streaming ? (
                <button
                  type="button"
                  className="chat-send-btn stop"
                  onClick={onAbort}
                  title="Stop (Esc)"
                  aria-label="Stop"
                >
                  <Square size={11} fill="currentColor" />
                </button>
              ) : (
                <button
                  type="button"
                  className="chat-send-btn"
                  disabled={!canSend}
                  onClick={onSend}
                  title="Send (Enter)"
                  aria-label="Send"
                >
                  <ArrowUp size={15} strokeWidth={2.4} />
                </button>
              )}
            </div>
          </div>
        </div>

      </div>
    </div>
  );
};
