import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Check, AlertCircle, Wrench, Copy, RotateCcw } from 'lucide-react';
import { ChatImages } from './ChatImages';
import { imagePathsIn, splitAttachedImages, toolImages } from './imagePaths';
import { withoutRole } from './rolePrompt';
import { MarkdownContent } from './markdown';

export interface ChatToolCall {
  toolId: string;
  name: string;
  inputSummary: string;
  done: boolean;
  ok?: boolean;
  outputSummary?: string;
  /** The call that started the subagent which made this one. */
  parentToolId?: string;
  /** Subagents only: the file or folder it was given. */
  path?: string;
  /** Background subagents only: whether it is still running. */
  background?: boolean;
}

export interface ChatTurnMessage {
  id: string;
  role: 'user' | 'assistant' | 'error';
  text: string;
  thinking?: string;
  tools?: ChatToolCall[];
  streaming?: boolean;
}

const ToolRow: React.FC<{ tool: ChatToolCall }> = ({ tool }) => {
  const [open, setOpen] = useState(false);
  const hasOutput = Boolean(tool.outputSummary);
  return (
    <div className="chat-tool-row">
      <button
        type="button"
        className="chat-tool-header"
        onClick={() => hasOutput && setOpen((v) => !v)}
        disabled={!hasOutput}
      >
        <span className="chat-tool-icon">
          {!tool.done ? (
            <Wrench size={12} />
          ) : tool.ok === false ? (
            <AlertCircle size={12} style={{ color: '#f87171' }} />
          ) : (
            <Check size={12} style={{ color: '#4ade80' }} />
          )}
        </span>
        <span className="chat-tool-name">{tool.name}</span>
        {tool.inputSummary && <span className="chat-tool-summary">{tool.inputSummary}</span>}
        {hasOutput && (
          <span className="chat-tool-chevron">
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </span>
        )}
      </button>
      {open && tool.outputSummary && (
        <pre className="chat-tool-output">{tool.outputSummary}</pre>
      )}
    </div>
  );
};

const RECENT_TOOLS = 5;

/** The latest commands, with the older ones folded away above them. */
const ToolList: React.FC<{ tools: ChatToolCall[] }> = ({ tools }) => {
  const [open, setOpen] = useState(false);
  const older = tools.slice(0, -RECENT_TOOLS);
  const failed = older.filter((t) => t.done && t.ok === false).length;
  return (
    <div className="chat-tools-list">
      {older.length > 0 && (
        <button
          type="button"
          className="chat-thinking-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <span>
            {older.length} earlier command{older.length === 1 ? '' : 's'}
            {failed > 0 && `, ${failed} failed`}
          </span>
        </button>
      )}
      {(open ? tools : tools.slice(-RECENT_TOOLS)).map((tool) => (
        <ToolRow key={tool.toolId} tool={tool} />
      ))}
    </div>
  );
};

interface ChatMessageViewProps {
  message: ChatTurnMessage;
  cwd?: string;
  onCopy?: (text: string) => void;
  onRetry?: () => void;
  onOpenFile?: (path: string) => void;
  onOpenUrl?: (url: string) => void;
  onOpenImages?: (paths: string[], index: number) => void;
}

export const ChatMessageView: React.FC<ChatMessageViewProps> = ({
  message,
  cwd,
  onCopy,
  onRetry,
  onOpenFile,
  onOpenUrl,
  onOpenImages,
}) => {
  const images = useMemo(() => {
    if (message.role !== 'assistant' || !cwd) return [];
    const named = message.streaming ? [] : imagePathsIn(message.text, cwd);
    return [...new Set([...toolImages(message.tools?.filter((t) => t.done), cwd), ...named])];
  }, [message, cwd]);
  const isThinkingActive = Boolean(message.streaming && !message.text);
  const [userToggledThinking, setUserToggledThinking] = useState(false);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const thinkingBodyRef = useRef<HTMLDivElement | null>(null);

  const handleCopy = () => {
    if (!message.text) return;
    if (onCopy) onCopy(message.text);
    else void navigator.clipboard?.writeText(message.text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  // Auto-open while thinking traces stream in; auto-collapse once the answer begins (unless user toggled).
  useEffect(() => {
    if (userToggledThinking) return;
    if (isThinkingActive && message.thinking) {
      setThinkingOpen(true);
    } else if (!isThinkingActive && message.text) {
      setThinkingOpen(false);
    }
  }, [isThinkingActive, message.thinking, message.text, userToggledThinking]);

  // Keep live thinking trace scrolled to its latest line.
  useEffect(() => {
    if (!thinkingOpen || !isThinkingActive) return;
    const el = thinkingBodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [message.thinking, thinkingOpen, isThinkingActive]);

  if (message.role === 'user') {
    const sent = splitAttachedImages(withoutRole(message.text));
    return (
      <div className="chat-msg chat-msg-user">
        <ChatImages paths={sent.images} nameMissing onOpenInPane={onOpenImages} />
        {sent.text && <div className="chat-user-bubble">{sent.text}</div>}
        <div className="chat-msg-actions user">
          <button
            type="button"
            className="chat-msg-action-btn"
            onClick={handleCopy}
            title="Copy message"
          >
            {copied ? <Check size={11} /> : <Copy size={11} />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>
    );
  }

  if (message.role === 'error') {
    return (
      <div className="chat-msg chat-msg-error-wrap">
        <div className="chat-msg-error">
          <AlertCircle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
          <span>{message.text}</span>
        </div>
        {onRetry && (
          <div className="chat-msg-actions">
            <button type="button" className="chat-msg-action-btn" onClick={onRetry} title="Retry">
              <RotateCcw size={11} />
              <span>Retry</span>
            </button>
          </div>
        )}
      </div>
    );
  }

  // Until something arrives, ChatWorkingRow says that the agent is thinking.
  if (!message.text && !message.thinking && !message.tools?.length && !onRetry) return null;

  return (
    <div className="chat-msg chat-msg-assistant">
      {message.thinking && (
        <div className={`chat-thinking${isThinkingActive ? ' is-thinking' : ''}`}>
          <button
            type="button"
            className="chat-thinking-toggle"
            onClick={() => {
              setUserToggledThinking(true);
              setThinkingOpen((v) => !v);
            }}
          >
            {thinkingOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            {isThinkingActive ? (
              <span className="chat-thinking-shimmer">Thinking</span>
            ) : (
              <span>Thought process</span>
            )}
          </button>
          {thinkingOpen && (
            <div ref={thinkingBodyRef} className="chat-thinking-body">
              {message.thinking}
            </div>
          )}
        </div>
      )}

      {message.tools && message.tools.length > 0 && <ToolList tools={message.tools} />}

      {message.text && (
        <MarkdownContent
          text={message.text}
          cwd={cwd}
          onCopy={onCopy}
          onOpenFile={onOpenFile}
          onOpenUrl={onOpenUrl}
        />
      )}

      <ChatImages paths={images} onOpenInPane={onOpenImages} />

      {!message.streaming && (message.text || onRetry) && (
        <div className="chat-msg-actions">
          {message.text && (
            <button
              type="button"
              className="chat-msg-action-btn"
              onClick={handleCopy}
              title="Copy response"
            >
              {copied ? <Check size={11} /> : <Copy size={11} />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          )}
          {onRetry && (
            <button type="button" className="chat-msg-action-btn" onClick={onRetry} title="Retry">
              <RotateCcw size={11} />
              <span>Retry</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
