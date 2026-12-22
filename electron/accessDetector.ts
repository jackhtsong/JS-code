import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface PtyAccessEvent {
  id: string;
  status: 'granted' | 'declined';
  path?: string;
  /** Which run of the terminal it is about. */
  run?: number;
}

interface SessionState {
  cwd: string;
  buffer: string;
  /** What the user has typed since the last Enter. */
  typedLine: string;
  /**
   * 'sent' once /add-dir is submitted, 'asked' once Claude shows its question. A result line at any
   * other time is old text being redrawn: a resumed chat or a resize prints it again.
   */
  addDir: 'none' | 'sent' | 'asked';
  resultTimer: NodeJS.Timeout | null;
}

const BUFFER_LIMIT = 8192;
/** Claude redraws the whole chat, old results included, before it prints the new result. */
const RESULT_SETTLE_MS = 500;

// Paths may wrap over several lines in a narrow terminal.
const CLAUDE_ADDED_RE = /Added\s+([~/"'][\s\S]{0,600}?)\s+as\s+a\s+working\s+directory/gi;
const GRANTED_DIR_PATTERNS: RegExp[] = [
  // agy
  /Added\s+([~/"'][\s\S]{0,600}?)\s+to\s+workspace/gi,
  /Added directory:\s*([^\r\n]+)/gi,
  /([~/][^\r\n]*?)\s+is\s+already\s+(?:added\s+as\s+a\s+working\s+directory|accessible\s+within)/gi,
];

// Claude Code's answer when `/add-dir` is declined or cancelled at any of its prompts.
const DECLINED_DIR_RE = /Did\s+not\s+add\s+(?:[~/"'][\s\S]{0,600}?\s+as\s+)?a\s+working\s+directory/i;

// The first thing Claude asks after `/add-dir`: whether to trust the folder, or how to add it.
const ADD_DIR_QUESTION_RE = /Adding\s+a\s+new\s+directory|Add\s+directory\s+to\s+workspace/i;

function stripAnsi(raw: string): string {
  return raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;]*[HfrB]/g, '\n')
    // Cursor-right and go-to-column: Claude Code uses them instead of spaces between words.
    .replace(/\x1b\[[0-9]*[CG]/g, ' ')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/\r\n?/g, '\n');
}

function trimTrailingSep(p: string): string {
  if (p === '/' || /^[A-Za-z]:[\\/]?$/.test(p)) return p;
  return p.replace(/[\\/]+$/, '');
}

function isInside(target: string, root: string): boolean {
  const normTarget = trimTrailingSep(path.resolve(target));
  const normRoot = trimTrailingSep(path.resolve(root));
  if (normTarget === normRoot) return true;
  const sep = normRoot.endsWith(path.sep) ? '' : path.sep;
  return normTarget.startsWith(normRoot + sep);
}

function cleanCandidate(raw: string): string {
  let s = raw.trim();
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'")) ||
    (s.startsWith('`') && s.endsWith('`'))
  ) {
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/[.,:;?)\]}]+$/, '');
  return s;
}

/** Resolve a path the CLI printed as added. It must be an existing folder. */
function resolveGrantedDir(raw: string, cwd: string): string | null {
  for (const joiner of ['', ' ']) {
    const candidate = cleanCandidate(raw.replace(/\s*\n\s*/g, joiner)).replace(/^~(?=\/|$)/, os.homedir());
    if (!path.isAbsolute(candidate)) continue;
    const dir = trimTrailingSep(path.resolve(candidate));
    try {
      if (fs.statSync(dir).isDirectory()) return cwd && isInside(dir, cwd) ? null : dir;
    } catch {
      // Try the next way of joining wrapped lines.
    }
  }
  return null;
}

function findLastGrantedDir(
  text: string,
  cwd: string,
  patterns: RegExp[]
): { index: number; dir: string } | null {
  let best: { index: number; dir: string } | null = null;
  for (const re of patterns) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const dir = resolveGrantedDir(m[1], cwd);
      if (dir && (!best || m.index >= best.index)) {
        best = { index: m.index, dir };
      }
    }
  }
  return best;
}

function lastIndexOfMatch(text: string, re: RegExp): number {
  let last = -1;
  for (const m of text.matchAll(new RegExp(re.source, 'gi'))) last = m.index;
  return last;
}

/** Watches a CLI's output for the answer to `/add-dir`: whether the folder was added or declined. */
export class AccessDetector {
  private sessions = new Map<string, SessionState>();
  private onEvent: (event: PtyAccessEvent) => void;

  constructor(onEvent: (event: PtyAccessEvent) => void) {
    this.onEvent = onEvent;
  }

  onCreate(id: string, cwd: string): void {
    this.onEnd(id);
    this.sessions.set(id, {
      cwd,
      buffer: '',
      typedLine: '',
      addDir: 'none',
      resultTimer: null,
    });
  }

  onEnd(id: string): void {
    const timer = this.sessions.get(id)?.resultTimer;
    if (timer) clearTimeout(timer);
    this.sessions.delete(id);
  }

  onData(id: string, rawData: string): void {
    const state = this.sessions.get(id);
    if (!state) return;

    const clean = stripAnsi(rawData);
    if (!clean) return;

    const nextBuf = state.buffer + clean;
    state.buffer = nextBuf.length > BUFFER_LIMIT ? nextBuf.slice(-BUFFER_LIMIT) : nextBuf;

    if (state.addDir !== 'asked') {
      const question = state.buffer.search(ADD_DIR_QUESTION_RE);
      if (question !== -1) {
        state.addDir = 'asked';
        state.buffer = state.buffer.slice(question);
      }
    }
    if (state.addDir !== 'none' && !state.resultTimer && this.findAddDirResult(state)) {
      state.resultTimer = setTimeout(() => this.settleAddDir(id, state), RESULT_SETTLE_MS);
    }
  }

  onInput(id: string, data: string): void {
    const state = this.sessions.get(id);
    if (state) this.trackAddDirCommand(id, state, data);
  }

  /** Whether Claude's question about an /add-dir is open. */
  isAsking(id: string): boolean {
    return this.sessions.get(id)?.addDir === 'asked';
  }

  /** The CLI is idle again. An /add-dir it never reacted to was lost, e.g. to a question that was open. */
  onIdle(id: string): void {
    const state = this.sessions.get(id);
    if (state?.addDir !== 'sent' || state.resultTimer) return;
    state.addDir = 'none';
    this.onEvent({ id, status: 'declined' });
  }

  /** The last /add-dir result on screen, or null if there is none or Claude is still asking. */
  private findAddDirResult(state: SessionState): { dir: string | null } | null {
    const asked = state.addDir === 'asked';
    const granted = findLastGrantedDir(
      state.buffer,
      state.cwd,
      asked ? [CLAUDE_ADDED_RE, ...GRANTED_DIR_PATTERNS] : GRANTED_DIR_PATTERNS
    );
    const grantedAt = granted?.index ?? -1;
    const declinedAt = asked ? lastIndexOfMatch(state.buffer, DECLINED_DIR_RE) : -1;
    const resultAt = Math.max(grantedAt, declinedAt);
    if (resultAt === -1 || lastIndexOfMatch(state.buffer, ADD_DIR_QUESTION_RE) > resultAt) return null;
    return { dir: grantedAt > declinedAt ? granted!.dir : null };
  }

  private settleAddDir(id: string, state: SessionState): void {
    state.resultTimer = null;
    if (this.sessions.get(id) !== state) return;
    const result = this.findAddDirResult(state);
    if (!result) return;
    state.addDir = 'none';
    state.buffer = '';
    this.onEvent(result.dir ? { id, status: 'granted', path: result.dir } : { id, status: 'declined' });
  }

  private trackAddDirCommand(id: string, state: SessionState, data: string): void {
    const text = data.replace(/\x1b\[20[01]~/g, '');
    if (text === '\x1b' || text === '\x03' || text === '\x15') {
      state.typedLine = '';
      return;
    }
    if (text.startsWith('\x1b')) return;
    for (const ch of text) {
      if (ch === '\r' || ch === '\n') {
        // "/a" is enough: the CLIs complete the rest of the command.
        if (/^\s*\/a/.test(state.typedLine)) {
          // Report the previous result now: the next one would hide it.
          if (state.resultTimer) {
            clearTimeout(state.resultTimer);
            this.settleAddDir(id, state);
          }
          state.addDir = 'sent';
          state.buffer = '';
        }
        state.typedLine = '';
      } else if (ch === '\x7f') {
        state.typedLine = state.typedLine.slice(0, -1);
      } else if (state.typedLine.length < 32) {
        state.typedLine += ch;
      }
    }
  }
}
