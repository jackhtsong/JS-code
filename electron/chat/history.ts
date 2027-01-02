import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { summarizeInput as summarizeAgyInput } from './agents/agy';
import { summarizeInput as summarizeClaudeInput } from './agents/claude';
import { codexContext, type ContextUse } from './context';
import type { ChatCliKind, ChatHistoryMessage, ChatHistoryToolCall } from './types';

const SESSION_ID_RE = /^[0-9a-f-]{36}$/i;

function summarizeToolOutput(content: unknown): string {
  if (typeof content === 'string') return content.slice(0, 400);
  if (Array.isArray(content)) {
    return content
      .map((item) =>
        item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string'
          ? (item as { text: string }).text
          : ''
      )
      .filter(Boolean)
      .join('\n')
      .slice(0, 400);
  }
  return '';
}

function isInternalClaudePrompt(text: string): boolean {
  const t = text.trimStart();
  return (
    t.startsWith('<command-name>') ||
    t.startsWith('<local-command-') ||
    t.startsWith('<task-notification>')
  );
}

/** Parses a Claude Code JSONL transcript into Chat GUI messages. */
export function parseClaudeTranscript(jsonl: string): ChatHistoryMessage[] {
  const messages: ChatHistoryMessage[] = [];
  const toolIndex = new Map<string, ChatHistoryToolCall>();

  const ensureAssistant = (): ChatHistoryMessage => {
    const last = messages[messages.length - 1];
    if (last && last.role === 'assistant') return last;
    const msg: ChatHistoryMessage = {
      id: `hist-asst-${messages.length}`,
      role: 'assistant',
      text: '',
    };
    messages.push(msg);
    return msg;
  };

  for (const rawLine of jsonl.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!entry || entry.isMeta) continue;
    const msgObj = entry.message as { content?: unknown } | undefined;
    const content = msgObj?.content ?? entry.content;

    if (entry.type === 'user') {
      if (typeof content === 'string') {
        if (!content.trim() || isInternalClaudePrompt(content)) continue;
        messages.push({
          id: `hist-usr-${messages.length}`,
          role: 'user',
          text: content.trim(),
        });
      } else if (Array.isArray(content)) {
        const textParts: string[] = [];
        for (const block of content) {
          if (!block || typeof block !== 'object') continue;
          const b = block as Record<string, unknown>;
          if (b.type === 'text' && typeof b.text === 'string' && !isInternalClaudePrompt(b.text)) {
            textParts.push(b.text);
          } else if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
            const tool = toolIndex.get(b.tool_use_id);
            if (tool) {
              tool.done = true;
              tool.ok = !b.is_error;
              tool.outputSummary = summarizeToolOutput(b.content);
            }
          }
        }
        const combined = textParts.join('\n').trim();
        if (combined) {
          messages.push({
            id: `hist-usr-${messages.length}`,
            role: 'user',
            text: combined,
          });
        }
      }
      continue;
    }

    if (entry.type === 'assistant') {
      if (typeof content === 'string' && content.trim()) {
        const asst = ensureAssistant();
        asst.text = asst.text ? `${asst.text}\n${content}` : content;
      } else if (Array.isArray(content)) {
        let asst: ChatHistoryMessage | null = null;
        for (const block of content) {
          if (!block || typeof block !== 'object') continue;
          const b = block as Record<string, unknown>;
          if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking) {
            asst ??= ensureAssistant();
            asst.thinking = asst.thinking ? `${asst.thinking}\n${b.thinking}` : b.thinking;
          } else if (b.type === 'text' && typeof b.text === 'string' && b.text) {
            asst ??= ensureAssistant();
            asst.text = asst.text ? `${asst.text}\n${b.text}` : b.text;
          } else if (b.type === 'tool_use' && typeof b.name === 'string') {
            asst ??= ensureAssistant();
            const toolId = typeof b.id === 'string' ? b.id : `tool-${messages.length}-${asst.tools?.length ?? 0}`;
            const tool: ChatHistoryToolCall = {
              toolId,
              name: b.name,
              inputSummary: summarizeClaudeInput(b.input),
              done: true,
              ok: true,
            };
            asst.tools = [...(asst.tools ?? []), tool];
            toolIndex.set(toolId, tool);
          }
        }
      }
    }
  }

  return messages.filter((m) => m.text || m.thinking || (m.tools && m.tools.length > 0));
}

/** Parses an agy transcript_full.jsonl file into Chat GUI messages. */
export function parseAgyTranscript(jsonl: string): ChatHistoryMessage[] {
  const messages: ChatHistoryMessage[] = [];

  const ensureAssistant = (): ChatHistoryMessage => {
    const last = messages[messages.length - 1];
    if (last && last.role === 'assistant') return last;
    const msg: ChatHistoryMessage = {
      id: `hist-asst-${messages.length}`,
      role: 'assistant',
      text: '',
    };
    messages.push(msg);
    return msg;
  };

  for (const rawLine of jsonl.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!entry) continue;

    const isUser = entry.type === 'USER_INPUT' || entry.source === 'USER';
    const isModel = entry.type === 'PLANNER_RESPONSE' || entry.source === 'MODEL';

    if (isUser && typeof entry.content === 'string' && entry.content.trim()) {
      messages.push({
        id: `hist-usr-${messages.length}`,
        role: 'user',
        text: entry.content.trim(),
      });
      continue;
    }

    if (isModel) {
      const content = typeof entry.content === 'string' ? entry.content : '';
      const thinking = typeof entry.thinking === 'string' ? entry.thinking : '';
      const toolCalls = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];
      if (!content && !thinking && toolCalls.length === 0) continue;

      const asst = ensureAssistant();
      if (thinking) asst.thinking = asst.thinking ? `${asst.thinking}\n${thinking}` : thinking;
      if (content) asst.text = asst.text ? `${asst.text}\n${content}` : content;
      for (let i = 0; i < toolCalls.length; i++) {
        const tc = toolCalls[i] as Record<string, unknown> | null;
        if (!tc || typeof tc.name !== 'string') continue;
        asst.tools = [
          ...(asst.tools ?? []),
          {
            toolId: `agy-hist-${String(entry.step_index ?? messages.length)}-${i}`,
            name: tc.name,
            inputSummary: summarizeAgyInput(tc.args ?? tc.arguments ?? tc.input),
            done: true,
            ok: true,
          },
        ];
      }
    }
  }

  return messages.filter((m) => m.text || m.thinking || (m.tools && m.tools.length > 0));
}

/** Parses a Codex rollout JSONL file into Chat GUI messages. */
export function parseCodexTranscript(jsonl: string): ChatHistoryMessage[] {
  const messages: ChatHistoryMessage[] = [];
  const toolIndex = new Map<string, ChatHistoryToolCall>();

  const ensureAssistant = (): ChatHistoryMessage => {
    const last = messages[messages.length - 1];
    if (last && last.role === 'assistant') return last;
    const msg: ChatHistoryMessage = {
      id: `hist-asst-${messages.length}`,
      role: 'assistant',
      text: '',
    };
    messages.push(msg);
    return msg;
  };

  for (const rawLine of jsonl.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!entry) continue;

    if (entry.type === 'response_item' && entry.payload && typeof entry.payload === 'object') {
      const p = entry.payload as Record<string, unknown>;
      if (p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
        const parts = Array.isArray(p.content) ? p.content : [];
        const text = parts
          .map((part) => {
            if (!part || typeof part !== 'object') return '';
            const obj = part as Record<string, unknown>;
            return typeof obj.text === 'string' ? obj.text : '';
          })
          .filter(Boolean)
          .join('\n')
          .trim();
        if (!text) continue;
        if (p.role === 'user') {
          messages.push({ id: `hist-usr-${messages.length}`, role: 'user', text });
        } else {
          const asst = ensureAssistant();
          asst.text = asst.text ? `${asst.text}\n${text}` : text;
        }
      } else if (p.type === 'reasoning' && Array.isArray(p.summary)) {
        const thought = p.summary
          .map((s) => (s && typeof s === 'object' && typeof (s as { text?: unknown }).text === 'string' ? (s as { text: string }).text : ''))
          .filter(Boolean)
          .join('\n')
          .trim();
        if (thought) {
          const asst = ensureAssistant();
          asst.thinking = asst.thinking ? `${asst.thinking}\n${thought}` : thought;
        }
      } else if (p.type === 'function_call' && typeof p.name === 'string') {
        const asst = ensureAssistant();
        const toolId = typeof p.call_id === 'string' ? p.call_id : `codex-hist-${messages.length}-${asst.tools?.length ?? 0}`;
        let parsedArgs: unknown = p.arguments;
        if (typeof p.arguments === 'string') {
          try {
            parsedArgs = JSON.parse(p.arguments);
          } catch {
            // Keep raw string
          }
        }
        const inputSummary =
          typeof parsedArgs === 'string' ? parsedArgs.slice(0, 140) : summarizeClaudeInput(parsedArgs);
        const tool: ChatHistoryToolCall = {
          toolId,
          name: p.name,
          inputSummary,
          done: true,
          ok: true,
        };
        asst.tools = [...(asst.tools ?? []), tool];
        toolIndex.set(toolId, tool);
      } else if (p.type === 'function_call_output' && typeof p.call_id === 'string') {
        const tool = toolIndex.get(p.call_id);
        if (tool && typeof p.output === 'string') {
          tool.outputSummary = p.output.slice(0, 400);
        }
      }
    }
  }

  return messages.filter((m) => m.text || m.thinking || (m.tools && m.tools.length > 0));
}

function findClaudeTranscript(sessionId: string): string | null {
  if (!SESSION_ID_RE.test(sessionId)) return null;
  const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  try {
    for (const dir of fs.readdirSync(root)) {
      const file = path.join(root, dir, `${sessionId}.jsonl`);
      if (fs.existsSync(file)) return file;
    }
  } catch {
    // No saved chats
  }
  return null;
}

function findAgyTranscript(sessionId: string): string | null {
  if (!SESSION_ID_RE.test(sessionId)) return null;
  const file = path.join(
    os.homedir(),
    '.gemini',
    'antigravity-cli',
    'brain',
    sessionId,
    '.system_generated',
    'logs',
    'transcript_full.jsonl'
  );
  return fs.existsSync(file) ? file : null;
}

function findCodexTranscript(sessionId: string): string | null {
  if (!SESSION_ID_RE.test(sessionId)) return null;
  const sessionsRoot = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');
  const walk = (dir: string, depth: number): string | null => {
    if (depth > 3) return null;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name.endsWith(`${sessionId}.jsonl`)) return full;
      if (entry.isDirectory()) {
        const found = walk(full, depth + 1);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(sessionsRoot, 0);
}

export async function readCodexContext(sessionId: string): Promise<ContextUse | undefined> {
  const file = findCodexTranscript(sessionId);
  const jsonl = file && (await fs.promises.readFile(file, 'utf8').catch(() => null));
  return jsonl ? codexContext(jsonl) : undefined;
}

export async function loadChatHistory(
  cli: ChatCliKind,
  sessionId: string | null,
  transcriptPath: string | null
): Promise<ChatHistoryMessage[]> {
  let file = transcriptPath && fs.existsSync(transcriptPath) ? transcriptPath : null;
  if (!file && sessionId) {
    if (cli === 'claude') file = findClaudeTranscript(sessionId);
    else if (cli === 'agy') file = findAgyTranscript(sessionId);
    else if (cli === 'codex') file = findCodexTranscript(sessionId);
  }
  if (!file) return [];
  try {
    const raw = await fs.promises.readFile(file, 'utf8');
    if (cli === 'claude') return parseClaudeTranscript(raw);
    if (cli === 'agy') return parseAgyTranscript(raw);
    return parseCodexTranscript(raw);
  } catch {
    return [];
  }
}
