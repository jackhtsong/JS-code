import React, { useRef, useEffect } from 'react';
import { ArrowUp, ChevronDown, Plus, Shield, Square, X } from 'lucide-react';
import type { CliKind, CliModelCatalog } from '../../types';
import { CliIcon } from '../../components/CliIcons';
import { basename } from '../../paths';

interface ChatComposerProps {
  cliKind: CliKind;
  value: string;
  placeholder: string;
  effortLabel: string;
  catalog: CliModelCatalog;
  model: string;
  effort: string;
  mode: string;
  streaming: boolean;
  attachments: string[];
  accent: string;
  onChange: (next: string) => void;
  onModelChange: (nextModel: string) => void;
  onEffortChange: (nextEffort: string) => void;
  onModeChange: (nextMode: string) => void;
  onAttachFiles: (files: FileList) => void;
  onRemoveAttachment: (path: string) => void;
  onSend: () => void;
  onAbort: () => void;
}

export const ChatComposer: React.FC<ChatComposerProps> = ({
  cliKind,
  value,
  placeholder,
  effortLabel,
  catalog,
  model,
  effort,
  mode,
  streaming,
  attachments,
  accent,
  onChange,
  onModelChange,
  onEffortChange,
  onModeChange,
  onAttachFiles,
  onRemoveAttachment,
  onSend,
  onAbort,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(160, Math.max(22, el.scrollHeight))}px`;
  }, [value]);

  const canSend = (value.trim().length > 0 || attachments.length > 0) && !streaming;
  const activeModelLabel =
    catalog.models.find((m) => m.id === model)?.label ?? catalog.models[0]?.label ?? 'Default';
  const activeEffortLabel =
    catalog.efforts.find((e) => e.id === effort)?.label ?? catalog.efforts[0]?.label ?? 'Default';
  const activeModeLabel =
    catalog.modes.find((m) => m.id === mode)?.label ?? catalog.modes[0]?.label ?? 'Accept Edits';

  return (
    <div className="chat-composer-shell">
      <div className="chat-composer" style={{ ['--cli-accent' as string]: accent }}>
        {attachments.length > 0 && (
          <div className="chat-attachments">
            {attachments.map((p) => (
              <span key={p} className="chat-attachment-chip" title={p}>
                <span className="chat-attachment-name">{basename(p)}</span>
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
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (canSend) onSend();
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
              <Plus size={16} strokeWidth={2} />
            </button>

            <label className="chat-inline-select" title="Model">
              <span className="chat-select-icon" style={{ color: accent }}>
                <CliIcon kind={cliKind} size={14} />
              </span>
              <span className="chat-select-text">{activeModelLabel}</span>
              <ChevronDown size={13} className="chat-select-chevron" />
              <select
                className="chat-native-select"
                value={model}
                onChange={(e) => onModelChange(e.target.value)}
                aria-label="Model"
              >
                {catalog.models.map((opt) => (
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
          </div>

          <div className="chat-composer-right">
            {catalog.modes.length > 0 && (
              <label className="chat-inline-select mode" title="Permission mode">
                <Shield size={14} className="chat-mode-shield" />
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

            {streaming ? (
              <button
                type="button"
                className="chat-send-btn stop"
                onClick={onAbort}
                title="Stop (Esc)"
                aria-label="Stop"
              >
                <Square size={12} fill="currentColor" />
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
                <ArrowUp size={16} strokeWidth={2.4} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
