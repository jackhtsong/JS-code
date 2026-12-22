import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface PtyAccessEvent {
  id: string;
  status: 'pending' | 'granted' | 'cleared';
  path?: string;
}

interface SessionState {
  cwd: string;
  buffer: string;
  pendingPath: string | null;
  pendingAt: number;
  selectedIndex: number;
  /** Whether the row the CLI last drew as highlighted approves; null when not known. */
  highlightApproves: boolean | null;
  outputSincePending: number;
  lastGrantedPath: string | null;
  lastGrantedAt: number;
}

const BUFFER_LIMIT = 8192;
const PROMPT_TAIL_LIMIT = 2400;

const CONFIRM_MARKER_RE =
  /(?:do you want to (?:proceed|allow)|allow (?:once|for (?:this )?session|reading|writing|edits?|access)|yes,\s*(?:proceed|allow)|would you like to|1\.\s*yes\b|permission required|approve\?|grant access)/i;

const EXPLICIT_ACCESS_PATTERNS: RegExp[] = [
  /(?:allow|grant)\s+(?:reading|writing|all\s+edits|edits?|access)\s+(?:from|to|in)\s+("[^"]+"|'[^']+'|[~/][^\s"'`)\],;]+)/gi,
  /(?:requested\s+permissions?|wants?)\s+to\s+(?:read|write|edit|access)\s+(?:from\s+|in\s+|to\s+)?("[^"]+"|'[^']+'|[~/][^\s"'`)\],;]+)/gi,
  /(?:outside\s+(?:the\s+)?(?:workspace|project|working\s+directory|root|current\s+directory))[^\n]{0,120}?("[^"]+"|'[^']+'|[~/][^\s"'`)\],;]+)/gi,
];

const GRANTED_DIR_PATTERNS: RegExp[] = [
  /Added\s+([^\r\n]+?)\s+as a working directory/gi,
  /Added directory:\s*([^\r\n]+)/gi,
];

const TOOL_PATH_RE =
  /(?:Read|Edit|Write|Update|Create|MultiEdit|ListDir|Glob|Grep|LS|Bash)\s*\([^)\n]{0,240}?("[^"]+"|'[^']+'|[~/][^\s"'`)\],;]+)/gi;

const GENERIC_PATH_RE = /(?:^|[\s("'`])((?:~\/|\/)[^\s"'`)\],;]+)/g;

// One menu row, e.g. "❯ 1. Yes", "  3. No, and tell Claude..." or "> Yes, allow once".
const MENU_ROW_RE = /^[\s│|]*([❯›>▸➤]\s*)?(?:(\d)[.)]\s*)?(yes|allow|no|deny)\b/i;

interface MenuRow {
  highlighted: boolean;
  number: number | null;
  approves: boolean;
}

function parseMenuRows(text: string): MenuRow[] {
  const rows: MenuRow[] = [];
  for (const line of text.split('\n')) {
    const m = MENU_ROW_RE.exec(line);
    if (!m) continue;
    rows.push({
      highlighted: Boolean(m[1]),
      number: m[2] ? Number(m[2]) : null,
      approves: /^(yes|allow)$/i.test(m[3]),
    });
  }
  return rows;
}

/** Whether each option of the prompt on screen approves, top to bottom. Later redraws win. */
function parseMenu(text: string): boolean[] {
  const rows = parseMenuRows(text);
  const numbered: boolean[] = [];
  for (const row of rows) {
    if (row.number) numbered[row.number - 1] = row.approves;
  }
  if (numbered.length > 0) return numbered;

  // Unnumbered menus list approvals first, so an approval after a denial starts a new redraw.
  let menu: boolean[] = [];
  let complete: boolean[] = [];
  for (const row of rows) {
    if (row.approves && menu.includes(false)) menu = [];
    menu.push(row.approves);
    if (menu.includes(true) && menu.includes(false)) complete = menu;
  }
  return complete;
}

/** Whether pressing Enter now approves. If the menu can't be read, only the first row counts. */
function enterApproves(state: SessionState): boolean {
  if (state.highlightApproves !== null) return state.highlightApproves;
  return parseMenu(state.buffer)[state.selectedIndex] ?? state.selectedIndex === 0;
}

function stripAnsi(raw: string): string {
  return raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;]*[HfrB]/g, '\n')
    .replace(/\x1b\[[0-9]*C/g, ' ')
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

function resolveCandidateDir(raw: string, cwd: string): string | null {
  let candidate = cleanCandidate(raw);
  if (!candidate) return null;

  if (candidate === '~') {
    candidate = os.homedir();
  } else if (candidate.startsWith('~/') || candidate.startsWith('~\\')) {
    candidate = path.join(os.homedir(), candidate.slice(2));
  }

  if (!path.isAbsolute(candidate)) return null;

  const resolved = trimTrailingSep(path.resolve(candidate));
  if (resolved === '/' || resolved.length <= 1) return null;

  let dir: string | null = null;
  try {
    const stat = fs.statSync(resolved);
    dir = stat.isDirectory() ? resolved : trimTrailingSep(path.dirname(resolved));
  } catch {
    const parent = trimTrailingSep(path.dirname(resolved));
    if (parent && parent !== '/' && parent !== resolved) {
      try {
        if (fs.statSync(parent).isDirectory()) {
          dir = parent;
        }
      } catch {
        return null;
      }
    }
  }

  if (!dir || dir === '/') return null;
  if (cwd && isInside(dir, cwd)) return null;
  return dir;
}

function findLastExplicitPath(text: string, cwd: string): string | null {
  let best: { index: number; dir: string } | null = null;
  for (const re of EXPLICIT_ACCESS_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const dir = resolveCandidateDir(m[1], cwd);
      if (dir && (!best || m.index >= best.index)) {
        best = { index: m.index, dir };
      }
    }
  }
  return best?.dir ?? null;
}

function findLastGrantedDir(text: string, cwd: string): string | null {
  let best: { index: number; dir: string } | null = null;
  for (const re of GRANTED_DIR_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const dir = resolveCandidateDir(m[1], cwd);
      if (dir && (!best || m.index >= best.index)) {
        best = { index: m.index, dir };
      }
    }
  }
  return best?.dir ?? null;
}

function findPathNearPrompt(text: string, cwd: string): string | null {
  const markerMatch = CONFIRM_MARKER_RE.exec(text);
  if (!markerMatch) return null;

  // Prefer an explicit access phrase anywhere in the prompt window.
  const explicit = findLastExplicitPath(text, cwd);
  if (explicit) return explicit;

  // Look in the window around the confirmation prompt for a tool call or path.
  const windowStart = Math.max(0, markerMatch.index - 1200);
  const windowEnd = Math.min(text.length, markerMatch.index + 400);
  const snippet = text.slice(windowStart, windowEnd);

  let bestTool: string | null = null;
  TOOL_PATH_RE.lastIndex = 0;
  let tm: RegExpExecArray | null;
  while ((tm = TOOL_PATH_RE.exec(snippet)) !== null) {
    const dir = resolveCandidateDir(tm[1], cwd);
    if (dir) bestTool = dir;
  }
  if (bestTool) return bestTool;

  let bestGeneric: string | null = null;
  GENERIC_PATH_RE.lastIndex = 0;
  let gm: RegExpExecArray | null;
  while ((gm = GENERIC_PATH_RE.exec(snippet)) !== null) {
    const dir = resolveCandidateDir(gm[1], cwd);
    if (dir) bestGeneric = dir;
  }
  return bestGeneric;
}

export class AccessDetector {
  private sessions = new Map<string, SessionState>();
  private onEvent: (event: PtyAccessEvent) => void;

  constructor(onEvent: (event: PtyAccessEvent) => void) {
    this.onEvent = onEvent;
  }

  onCreate(id: string, cwd: string): void {
    const prev = this.sessions.get(id);
    if (prev?.pendingPath) {
      this.onEvent({ id, status: 'cleared' });
    }
    this.sessions.set(id, {
      cwd,
      buffer: '',
      pendingPath: null,
      pendingAt: 0,
      selectedIndex: 0,
      highlightApproves: null,
      outputSincePending: 0,
      lastGrantedPath: null,
      lastGrantedAt: 0,
    });
  }

  onEnd(id: string): void {
    const prev = this.sessions.get(id);
    if (prev?.pendingPath) {
      this.onEvent({ id, status: 'cleared' });
    }
    this.sessions.delete(id);
  }

  onData(id: string, rawData: string): void {
    const state = this.sessions.get(id);
    if (!state) return;

    const clean = stripAnsi(rawData);
    if (!clean) return;

    const nextBuf = state.buffer + clean;
    state.buffer = nextBuf.length > BUFFER_LIMIT ? nextBuf.slice(-BUFFER_LIMIT) : nextBuf;

    const highlighted = parseMenuRows(clean).filter((row) => row.highlighted).pop();
    if (highlighted) state.highlightApproves = highlighted.approves;

    // 1. Check for explicit directory addition confirmations (e.g. `/add-dir` in Claude Code).
    const recentChunk = state.buffer.slice(-600);
    const grantedDir = findLastGrantedDir(recentChunk, state.cwd);
    if (grantedDir) {
      const now = Date.now();
      if (grantedDir !== state.lastGrantedPath || now - state.lastGrantedAt > 3000) {
        state.lastGrantedPath = grantedDir;
        state.lastGrantedAt = now;
        state.pendingPath = null;
        state.selectedIndex = 0;
        state.outputSincePending = 0;
        this.onEvent({ id, status: 'granted', path: grantedDir });
        return;
      }
    }

    // 2. Check for an active permission prompt in the tail of the buffer.
    const tail = state.buffer.slice(-PROMPT_TAIL_LIMIT);
    const detected = findPathNearPrompt(tail, state.cwd);

    if (detected) {
      if (state.pendingPath !== detected) {
        state.pendingPath = detected;
        state.pendingAt = Date.now();
        state.selectedIndex = 0;
        state.outputSincePending = 0;
        this.onEvent({ id, status: 'pending', path: detected });
      }
      return;
    }

    // 3. If a prompt was pending and the CLI moved on with substantial new output
    // that no longer contains prompt markers, clear the pending highlight.
    if (state.pendingPath) {
      state.outputSincePending += clean.length;
      const elapsed = Date.now() - state.pendingAt;
      if (elapsed > 2500 && state.outputSincePending > 400 && !CONFIRM_MARKER_RE.test(state.buffer.slice(-1200))) {
        state.pendingPath = null;
        state.selectedIndex = 0;
        state.outputSincePending = 0;
        this.onEvent({ id, status: 'cleared' });
      }
    }
  }

  onInput(id: string, data: string): void {
    const state = this.sessions.get(id);
    if (!state || !state.pendingPath) return;

    // Ignore focus reporting / mouse sequences.
    if (data === '\x1b[I' || data === '\x1b[O' || data.startsWith('\x1b[<')) {
      return;
    }

    // Track arrow navigation in TUI selection menus.
    if (data === '\x1b[B' || data === '\x1bOB') {
      const last = parseMenu(state.buffer).length - 1;
      state.selectedIndex = last > 0 ? Math.min(last, state.selectedIndex + 1) : state.selectedIndex + 1;
      state.highlightApproves = null;
      return;
    }
    if (data === '\x1b[A' || data === '\x1bOA') {
      state.selectedIndex = Math.max(0, state.selectedIndex - 1);
      state.highlightApproves = null;
      return;
    }
    if (data === '\x1b[C' || data === '\x1b[D' || data === '\x1bOC' || data === '\x1bOD') {
      return;
    }

    const pendingPath = state.pendingPath;

    let approved: boolean;
    if (data === '\x03' || data === '\x1b' || data === 'n' || data === 'N') {
      approved = false;
    } else if (data === 'y' || data === 'Y') {
      approved = true;
    } else if (/^[1-9]$/.test(data)) {
      approved = parseMenu(state.buffer)[Number(data) - 1] ?? data === '1';
    } else if (data === '\r' || data === '\n') {
      approved = enterApproves(state);
    } else {
      return;
    }

    state.pendingPath = null;
    state.selectedIndex = 0;
    state.highlightApproves = null;
    state.outputSincePending = 0;
    state.buffer = '';
    if (approved) {
      state.lastGrantedPath = pendingPath;
      state.lastGrantedAt = Date.now();
      this.onEvent({ id, status: 'granted', path: pendingPath });
    } else {
      this.onEvent({ id, status: 'cleared' });
    }
  }

  /** How many rows the highlight sits below the first option, or null if no prompt is pending. */
  rowsBelowFirst(id: string): number | null {
    const state = this.sessions.get(id);
    return state?.pendingPath ? state.selectedIndex : null;
  }

  /** Whether a prompt is pending and pressing Enter would approve it. */
  canApprove(id: string): boolean {
    const state = this.sessions.get(id);
    return Boolean(state?.pendingPath) && enterApproves(state!);
  }
}
