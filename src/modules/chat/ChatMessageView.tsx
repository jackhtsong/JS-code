import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Check, AlertCircle, Wrench } from 'lucide-react';

export interface ChatToolCall {
  toolId: string;
  name: string;
  inputSummary: string;
  done: boolean;
  ok?: boolean;
  outputSummary?: string;
}

export interface ChatTurnMessage {
  id: string;
  role: 'user' | 'assistant' | 'error';
  text: string;
  thinking?: string;
  tools?: ChatToolCall[];
  streaming?: boolean;
}

interface Segment {
  kind: 'text' | 'code';
  content: string;
  lang?: string;
}

function splitMarkdownBlocks(raw: string): Segment[] {
  const segments: Segment[] = [];
  const fenceRe = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = fenceRe.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ kind: 'text', content: raw.slice(lastIndex, match.index) });
    }
    segments.push({ kind: 'code', lang: match[1] || undefined, content: match[2] });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < raw.length) {
    segments.push({ kind: 'text', content: raw.slice(lastIndex) });
  }
  return segments;
}

function renderInline(text: string): React.ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={idx} className="chat-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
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

export const ChatMessageView: React.FC<{ message: ChatTurnMessage }> = ({ message }) => {
  const isThinkingActive = Boolean(message.streaming && !message.text);
  const [userToggledThinking, setUserToggledThinking] = useState(false);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const thinkingBodyRef = useRef<HTMLDivElement | null>(null);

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
    return (
      <div className="chat-msg chat-msg-user">
        <div className="chat-user-bubble">{message.text}</div>
      </div>
    );
  }

  if (message.role === 'error') {
    return (
      <div className="chat-msg chat-msg-error">
        <AlertCircle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
        <span>{message.text}</span>
      </div>
    );
  }

  const segments = splitMarkdownBlocks(message.text);
  const showThinking = isThinkingActive || Boolean(message.thinking);

  return (
    <div className="chat-msg chat-msg-assistant">
      {showThinking && (
        <div className={`chat-thinking${isThinkingActive ? ' is-thinking' : ''}`}>
          <button
            type="button"
            className="chat-thinking-toggle"
            onClick={() => {
              if (!message.thinking) return;
              setUserToggledThinking(true);
              setThinkingOpen((v) => !v);
            }}
            disabled={!message.thinking}
          >
            {message.thinking ? (
              thinkingOpen ? (
                <ChevronDown size={12} />
              ) : (
                <ChevronRight size={12} />
              )
            ) : null}
            {isThinkingActive ? (
              <span className="chat-thinking-shimmer">Thinking...</span>
            ) : (
              <span>Thought process</span>
            )}
          </button>
          {thinkingOpen && message.thinking && (
            <div ref={thinkingBodyRef} className="chat-thinking-body">
              {message.thinking}
            </div>
          )}
        </div>
      )}

      {message.tools && message.tools.length > 0 && (
        <div className="chat-tools-list">
          {message.tools.map((tool) => (
            <ToolRow key={tool.toolId} tool={tool} />
          ))}
        </div>
      )}

      {message.text && (
        <div className="chat-prose">
          {segments.map((seg, i) =>
            seg.kind === 'code' ? (
              <pre key={i} className="chat-code-block">
                {seg.lang && <span className="chat-code-lang">{seg.lang}</span>}
                <code>{seg.content}</code>
              </pre>
            ) : (
              <div key={i} className="chat-text-block">
                {seg.content.split('\n').map((line, li) =>
                  line.trim() === '' ? (
                    <div key={li} className="chat-spacer" />
                  ) : (
                    <p key={li} className="chat-paragraph">
                      {renderInline(line)}
                    </p>
                  )
                )}
              </div>
            )
          )}
        </div>
      )}
    </div>
  );
};
