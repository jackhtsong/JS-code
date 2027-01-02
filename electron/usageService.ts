import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { execFile } from 'child_process';

export interface CliUsageGroup {
  name: string;
  pct5h: number | null;
  resets5h: string | null;
  pctWk: number | null;
  resetsWk: string | null;
}

export interface CliUsageSummary {
  kind: 'agy' | 'claude' | 'codex';
  /** Null when the CLI's usage could not be looked up. */
  pct5h: number | null;
  pctWk: number | null;
  resets5h?: string | null;
  resetsWk?: string | null;
  meta?: string;
  groups?: CliUsageGroup[];
  /** The percentages are guesses from token counts, not reported by the CLI. */
  estimated5h?: boolean;
  estimatedWk?: boolean;
  primaryText: string;
  detailTooltip: string;
  active: boolean;
}

export interface UsagePayload {
  updatedAt: number;
  items: CliUsageSummary[];
}

// Calibrated 5h / 7d reference budgets for local log percentage estimates
const CODEX_5H_TOKEN_LIMIT = 2_000_000;
const CODEX_WK_TOKEN_LIMIT = 20_000_000;

function formatTokens(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}k`;
  return String(n);
}

function toPct(value: number, limit: number): number {
  if (value <= 0 || limit <= 0) return 0;
  return Math.min(100, Math.round((value / limit) * 100));
}

async function walkRecentJsonl(
  rootDir: string,
  cutoffMs: number,
  maxDepth: number,
  currentDepth = 0
): Promise<string[]> {
  if (currentDepth > maxDepth) return [];
  const results: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(rootDir, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      const sub = await walkRecentJsonl(full, cutoffMs, maxDepth, currentDepth + 1);
      results.push(...sub);
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      try {
        const stat = await fs.stat(full);
        if (stat.mtimeMs >= cutoffMs) {
          results.push(full);
        }
      } catch {
        // Ignore transient files
      }
    }
  }
  return results;
}

/**
 * Incremental JSONL reader. Each poll only reads bytes appended since the previous poll and
 * keeps the parsed records per file, so large transcripts are never re-read or loaded into a
 * single string (which would hit V8's max string length for huge files).
 */
interface FileCache<R> {
  size: number;
  offset: number;
  partial: Buffer;
  records: R[];
}

const READ_CHUNK_BYTES = 4 * 1024 * 1024;

async function readJsonlRecords<R>(
  cache: Map<string, FileCache<R>>,
  file: string,
  parseLine: (line: string) => R | null
): Promise<R[]> {
  let stat;
  try {
    stat = await fs.stat(file);
  } catch {
    cache.delete(file);
    return [];
  }

  let entry = cache.get(file);
  if (!entry || stat.size < entry.size) {
    // New file, or truncated/rewritten: start over.
    entry = { size: 0, offset: 0, partial: Buffer.alloc(0), records: [] };
    cache.set(file, entry);
  }
  if (stat.size === entry.offset) {
    entry.size = stat.size;
    return entry.records;
  }

  let handle;
  try {
    handle = await fs.open(file, 'r');
    const buf = Buffer.alloc(READ_CHUNK_BYTES);
    let pos = entry.offset;
    while (pos < stat.size) {
      const { bytesRead } = await handle.read(buf, 0, Math.min(READ_CHUNK_BYTES, stat.size - pos), pos);
      if (bytesRead <= 0) break;
      pos += bytesRead;
      // Split on the newline byte (never part of a multi-byte UTF-8 sequence) and keep the
      // unterminated tail as raw bytes, so a chunk boundary can't corrupt a character.
      const data = entry.partial.length
        ? Buffer.concat([entry.partial, buf.subarray(0, bytesRead)])
        : Buffer.from(buf.subarray(0, bytesRead));
      const lastNl = data.lastIndexOf(0x0a);
      if (lastNl === -1) {
        entry.partial = data;
        continue;
      }
      entry.partial = Buffer.from(data.subarray(lastNl + 1));
      const text = data.subarray(0, lastNl).toString('utf8');
      for (const line of text.split('\n')) {
        if (!line) continue;
        const rec = parseLine(line);
        if (rec) entry.records.push(rec);
      }
    }
    entry.offset = pos;
    entry.size = stat.size;
  } catch {
    // Ignore unreadable file; keep whatever was parsed so far
  } finally {
    await handle?.close().catch(() => undefined);
  }
  return entry.records;
}

function pruneCache<R>(cache: Map<string, FileCache<R>>, liveFiles: string[]): void {
  const live = new Set(liveFiles);
  for (const key of cache.keys()) {
    if (!live.has(key)) cache.delete(key);
  }
}

/**
 * Real Claude plan utilization, from the same endpoint Claude Code's /usage screen uses.
 * The OAuth token is the one Claude Code stores after login (macOS Keychain, or
 * ~/.claude/.credentials.json elsewhere). Results are cached so the 15s UI poll doesn't
 * hit the API every time.
 */
interface ClaudeLiveUsage {
  pct5h: number;
  pctWk: number;
  resets5h: string | null;
  resetsWk: string | null;
}

const CLAUDE_LIVE_TTL_MS = 3 * 60_000;
/** Minimum gap between forced (hover/click) fetches, so hovering can't hammer the endpoint. */
const CLAUDE_FORCE_MIN_GAP_MS = 15_000;
const CLAUDE_BACKOFF_BASE_MS = 2 * 60_000;
const CLAUDE_BACKOFF_MAX_MS = 15 * 60_000;

interface ClaudeLiveState {
  /** Last time a fetch was attempted. */
  attemptAt: number;
  /** Last good value and when it was fetched. */
  value: ClaudeLiveUsage | null;
  okAt: number;
  /** While rate limited, no fetches (forced or not) until this time. */
  backoffUntil: number;
  backoffMs: number;
  lastError: string | null;
}

const claudeLive: ClaudeLiveState = {
  attemptAt: 0,
  value: null,
  okAt: 0,
  backoffUntil: 0,
  backoffMs: 0,
  lastError: null,
};

function readKeychainCredentials(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'security',
      ['find-generic-password', '-s', 'Claude Code-credentials', '-w'],
      { timeout: 5000 },
      (err, stdout) => resolve(err ? null : stdout.trim() || null)
    );
  });
}

async function readClaudeAccessToken(): Promise<string | null> {
  let raw: string | null = null;
  if (process.platform === 'darwin') raw = await readKeychainCredentials();
  if (!raw) {
    try {
      raw = await fs.readFile(path.join(os.homedir(), '.claude', '.credentials.json'), 'utf-8');
    } catch {
      return null;
    }
  }
  try {
    const parsed = JSON.parse(raw) as { claudeAiOauth?: { accessToken?: string } };
    return parsed.claudeAiOauth?.accessToken || null;
  } catch {
    return null;
  }
}

async function fetchClaudeLiveUsage(now: number, force = false): Promise<ClaudeLiveState> {
  const st = claudeLive;
  if (now < st.backoffUntil) return st;
  const minGap = force ? CLAUDE_FORCE_MIN_GAP_MS : CLAUDE_LIVE_TTL_MS;
  if (st.attemptAt && now - st.attemptAt < minGap) return st;
  st.attemptAt = now;

  try {
    const token = await readClaudeAccessToken();
    if (!token) {
      st.lastError = 'not signed in';
      return st;
    }
    const res = await fetch('https://api.anthropic.com/api/oauth/usage', {
      headers: {
        Authorization: `Bearer ${token}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 429) {
      const retryAfterSec = Number(res.headers.get('retry-after'));
      st.backoffMs = Math.min(CLAUDE_BACKOFF_MAX_MS, st.backoffMs ? st.backoffMs * 2 : CLAUDE_BACKOFF_BASE_MS);
      const wait = Math.max(st.backoffMs, Number.isFinite(retryAfterSec) ? retryAfterSec * 1000 : 0);
      st.backoffUntil = now + wait;
      st.lastError = 'rate limited';
      return st;
    }
    if (!res.ok) {
      st.lastError = `HTTP ${res.status}`;
      return st;
    }
    const body = (await res.json()) as {
      five_hour?: { utilization?: number; resets_at?: string | null } | null;
      seven_day?: { utilization?: number; resets_at?: string | null } | null;
    };
    if (typeof body.five_hour?.utilization !== 'number' && typeof body.seven_day?.utilization !== 'number') {
      st.lastError = 'unexpected response';
      return st;
    }
    st.value = {
      pct5h: Math.min(100, Math.round(body.five_hour?.utilization ?? 0)),
      pctWk: Math.min(100, Math.round(body.seven_day?.utilization ?? 0)),
      resets5h: body.five_hour?.resets_at ?? null,
      resetsWk: body.seven_day?.resets_at ?? null,
    };
    st.okAt = now;
    st.backoffMs = 0;
    st.backoffUntil = 0;
    st.lastError = null;
  } catch {
    st.lastError = 'network error';
  }
  return st;
}

function formatAgo(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  return `${Math.floor(min / 60)}h ${min % 60}m ago`;
}

/** A window's percentage is meaningless once its reset time has passed. */
function hasReset(iso: string | null, now: number): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  return !Number.isNaN(t) && t <= now;
}

function formatReset(iso: string | null): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  return `, resets ${new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`;
}

async function getClaudeUsage(now: number, force = false): Promise<CliUsageSummary> {
  const st = await fetchClaudeLiveUsage(now, force);
  const live = st.value;
  if (live) {
    const reset5h = hasReset(live.resets5h, now);
    const resetWk = hasReset(live.resetsWk, now);
    const pct5h = reset5h ? 0 : live.pct5h;
    const pctWk = resetWk ? 0 : live.pctWk;
    const part = (pct: number, iso: string | null, reset: boolean) =>
      reset ? `0% (window reset, no fresh data)` : `${pct}%${formatReset(iso)}`;
    let freshness = `updated ${formatAgo(now - st.okAt)}`;
    if (st.lastError) {
      freshness += ` — ${st.lastError}`;
      if (st.backoffUntil > now) freshness += `, retrying in ${Math.ceil((st.backoffUntil - now) / 60_000)}m`;
    }
    return {
      kind: 'claude',
      pct5h,
      pctWk,
      resets5h: reset5h ? null : live.resets5h,
      resetsWk: resetWk ? null : live.resetsWk,
      meta: freshness,
      primaryText: `${pct5h}% 5h · ${pctWk}% wk`,
      detailTooltip: `Claude Code — 5h: ${part(live.pct5h, live.resets5h, reset5h)} | 7d: ${part(live.pctWk, live.resetsWk, resetWk)} (${freshness})`,
      active: true,
    };
  }
  return {
    kind: 'claude',
    pct5h: null,
    pctWk: null,
    meta: st.lastError ?? 'unavailable',
    primaryText: '—',
    detailTooltip: `Claude Code — usage unavailable${st.lastError ? `: ${st.lastError}` : ''}`,
    active: false,
  };
}

interface CodexLimit {
  pct: number;
  /** When this rate-limit window resets (ms epoch); after that the percentage is stale. */
  resetsAtMs: number;
}

interface CodexRecord {
  ts: number;
  tok: number;
  /** Tokens of the whole session so far, if reported. */
  total: number | null;
  primary: CodexLimit | null;
  secondary: CodexLimit | null;
}

const codexCache = new Map<string, FileCache<CodexRecord>>();

function toCodexLimit(
  raw: { used_percent?: number; resets_at?: number; resets_in_seconds?: number; window_minutes?: number } | undefined,
  ts: number,
  defaultWindowMs: number
): CodexLimit | null {
  if (!raw || typeof raw.used_percent !== 'number') return null;
  let resetsAtMs: number;
  if (typeof raw.resets_at === 'number') {
    resetsAtMs = raw.resets_at < 1e12 ? raw.resets_at * 1000 : raw.resets_at;
  } else if (typeof raw.resets_in_seconds === 'number') {
    resetsAtMs = ts + raw.resets_in_seconds * 1000;
  } else if (typeof raw.window_minutes === 'number') {
    resetsAtMs = ts + raw.window_minutes * 60 * 1000;
  } else {
    resetsAtMs = ts + defaultWindowMs;
  }
  return { pct: Math.round(raw.used_percent), resetsAtMs };
}

function parseCodexLine(line: string): CodexRecord | null {
  if (!line.includes('token_count')) return null;
  try {
    const parsed = JSON.parse(line) as {
      timestamp?: string;
      payload?: {
        type?: string;
        info?: {
          last_token_usage?: { total_tokens?: number };
          total_token_usage?: { total_tokens?: number };
        } | null;
        rate_limits?: {
          primary?: { used_percent?: number; resets_at?: number; resets_in_seconds?: number; window_minutes?: number };
          secondary?: { used_percent?: number; resets_at?: number; resets_in_seconds?: number; window_minutes?: number };
        } | null;
      };
    };
    const p = parsed.payload;
    if (!p || p.type !== 'token_count') return null;
    const ts = parsed.timestamp ? Date.parse(parsed.timestamp) : NaN;
    if (Number.isNaN(ts)) return null;
    return {
      ts,
      tok: p.info?.last_token_usage?.total_tokens || 0,
      total: p.info?.total_token_usage?.total_tokens ?? null,
      primary: toCodexLimit(p.rate_limits?.primary ?? undefined, ts, 5 * 60 * 60 * 1000),
      secondary: toCodexLimit(p.rate_limits?.secondary ?? undefined, ts, 7 * 24 * 60 * 60 * 1000),
    };
  } catch {
    return null; // Ignore partial line
  }
}

async function getCodexUsage(now: number): Promise<CliUsageSummary> {
  const sessionsDir = path.join(os.homedir(), '.codex', 'sessions');
  const fiveHoursAgo = now - 5 * 60 * 60 * 1000;
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000;

  const files = await walkRecentJsonl(sessionsDir, weekAgo, 4);
  pruneCache(codexCache, files);

  let latestPrimary: { ts: number; limit: CodexLimit } | null = null;
  let latestSecondary: { ts: number; limit: CodexLimit } | null = null;
  let tokens5h = 0;
  let tokensWk = 0;
  let turnsWk = 0;

  for (const file of files) {
    const records = await readJsonlRecords(codexCache, file, parseCodexLine);
    let lastTotal: number | null = null;
    for (const r of records) {
      // Codex repeats the last count when only its rate limits changed.
      const repeated: boolean = r.total !== null && r.total === lastTotal;
      lastTotal = r.total ?? lastTotal;
      if (r.ts < weekAgo) continue;
      if (r.tok > 0 && !repeated) {
        tokensWk += r.tok;
        turnsWk += 1;
        if (r.ts >= fiveHoursAgo) tokens5h += r.tok;
      }
      if (r.primary && (!latestPrimary || r.ts >= latestPrimary.ts)) {
        latestPrimary = { ts: r.ts, limit: r.primary };
      }
      if (r.secondary && (!latestSecondary || r.ts >= latestSecondary.ts)) {
        latestSecondary = { ts: r.ts, limit: r.secondary };
      }
    }
  }

  // A reported percentage only applies until its window resets; after that it is stale and
  // the real usage is whatever happened since (estimated from tokens).
  const livePrimary = latestPrimary && latestPrimary.limit.resetsAtMs > now ? latestPrimary.limit.pct : null;
  const liveSecondary =
    latestSecondary && latestSecondary.limit.resetsAtMs > now ? latestSecondary.limit.pct : null;

  const pct5h = livePrimary !== null ? livePrimary : toPct(tokens5h, CODEX_5H_TOKEN_LIMIT);
  const pctWk = liveSecondary !== null ? liveSecondary : toPct(tokensWk, CODEX_WK_TOKEN_LIMIT);

  const resets5h =
    livePrimary !== null && latestPrimary ? new Date(latestPrimary.limit.resetsAtMs).toISOString() : null;
  const resetsWk =
    liveSecondary !== null && latestSecondary ? new Date(latestSecondary.limit.resetsAtMs).toISOString() : null;

  const about5h = livePrimary === null && pct5h > 0 ? '~' : '';
  const aboutWk = liveSecondary === null && pctWk > 0 ? '~' : '';

  return {
    kind: 'codex',
    pct5h,
    pctWk,
    resets5h,
    resetsWk,
    estimated5h: livePrimary === null,
    estimatedWk: liveSecondary === null,
    meta: turnsWk > 0 ? `${formatTokens(tokensWk)} tok · ${turnsWk} turns` : undefined,
    primaryText: `${about5h}${pct5h}% 5h · ${aboutWk}${pctWk}% wk`,
    detailTooltip: `Codex — 5h: ${about5h}${pct5h}% | 7d: ${aboutWk}${pctWk}%${turnsWk > 0 ? ` (${formatTokens(tokensWk)} tok, ${turnsWk} turns)` : ''}`,
    active: pct5h > 0 || pctWk > 0,
  };
}

interface AgyBucket {
  group: string;
  window: '5h' | 'weekly';
  usedPct: number;
  resetsAt: string | null;
}

// A Finder-launched app gets a minimal PATH, so check the usual install locations first.
const AGY_BIN_CANDIDATES = [
  path.join(os.homedir(), '.local', 'bin', 'agy'),
  '/opt/homebrew/bin/agy',
  '/usr/local/bin/agy',
];

async function resolveAgyBin(): Promise<string> {
  for (const candidate of AGY_BIN_CANDIDATES) {
    try {
      await fs.access(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return 'agy';
}

function parseAgyUsage(stdout: string): AgyBucket[] {
  const parsed = JSON.parse(stdout) as { command?: { data?: { groups?: unknown } } };
  const groups = parsed.command?.data?.groups;
  if (!Array.isArray(groups)) return [];
  const buckets: AgyBucket[] = [];
  for (const g of groups as Array<{ name?: unknown; buckets?: unknown }>) {
    if (typeof g?.name !== 'string' || !Array.isArray(g.buckets)) continue;
    for (const b of g.buckets as Array<{ window?: unknown; remaining_fraction?: unknown; reset_time?: unknown }>) {
      if (b?.window !== '5h' && b?.window !== 'weekly') continue;
      if (typeof b.remaining_fraction !== 'number' || !Number.isFinite(b.remaining_fraction)) continue;
      buckets.push({
        group: g.name,
        window: b.window,
        usedPct: Math.min(100, Math.max(0, Math.round((1 - b.remaining_fraction) * 100))),
        resetsAt: typeof b.reset_time === 'string' ? b.reset_time : null,
      });
    }
  }
  return buckets;
}

async function runAgyUsage(): Promise<AgyBucket[] | null> {
  const bin = await resolveAgyBin();
  return new Promise((resolve) => {
    execFile(bin, ['usage', '--json'], { timeout: 10_000 }, (err, stdout) => {
      if (err) return resolve(null);
      try {
        const buckets = parseAgyUsage(stdout);
        resolve(buckets.length ? buckets : null);
      } catch {
        resolve(null);
      }
    });
  });
}

const AGY_TTL_MS = 60_000;
let agyLiveCache: { at: number; value: AgyBucket[] | null } | null = null;

async function fetchAgyUsage(now: number, force = false): Promise<AgyBucket[] | null> {
  if (!force && agyLiveCache && now - agyLiveCache.at < AGY_TTL_MS) return agyLiveCache.value;
  let value = await runAgyUsage();
  if (!value && agyLiveCache?.value) value = agyLiveCache.value;
  agyLiveCache = { at: now, value };
  return value;
}

async function getAgyUsage(now: number, force = false): Promise<CliUsageSummary> {
  const buckets = await fetchAgyUsage(now, force);
  if (!buckets) {
    return {
      kind: 'agy',
      pct5h: null,
      pctWk: null,
      primaryText: '—',
      detailTooltip: 'Antigravity — usage unavailable (is agy installed and signed in?)',
      active: false,
    };
  }

  const maxBucket = (window: AgyBucket['window']) =>
    buckets
      .filter((b) => b.window === window)
      .reduce<AgyBucket | null>((best, b) => (!best || b.usedPct > best.usedPct ? b : best), null);
  const top5h = maxBucket('5h');
  const topWk = maxBucket('weekly');
  const pct5h = top5h?.usedPct ?? 0;
  const pctWk = topWk?.usedPct ?? 0;

  const groupNames = [...new Set(buckets.map((b) => b.group))];
  const groups: CliUsageGroup[] = groupNames.map((name) => {
    const b5h = buckets.find((x) => x.group === name && x.window === '5h');
    const bWk = buckets.find((x) => x.group === name && x.window === 'weekly');
    return {
      name,
      pct5h: b5h ? b5h.usedPct : null,
      resets5h: b5h?.resetsAt ?? null,
      pctWk: bWk ? bWk.usedPct : null,
      resetsWk: bWk?.resetsAt ?? null,
    };
  });

  const describe = (group: string, window: AgyBucket['window'], label: string) => {
    const b = buckets.find((x) => x.group === group && x.window === window);
    return b ? `${label}: ${b.usedPct}%${formatReset(b.resetsAt)}` : `${label}: —`;
  };
  const detail = groupNames
    .map((g) => `${g} ${describe(g, '5h', '5h')} | ${describe(g, 'weekly', 'wk')}`)
    .join(' · ');

  return {
    kind: 'agy',
    pct5h,
    pctWk,
    resets5h: top5h?.resetsAt ?? null,
    resetsWk: topWk?.resetsAt ?? null,
    groups,
    primaryText: `${pct5h}% 5h · ${pctWk}% wk`,
    detailTooltip: `Antigravity — ${detail}`,
    active: true,
  };
}

export async function getAllCliUsage(force = false): Promise<UsagePayload> {
  const now = Date.now();
  const [agy, claude, codex] = await Promise.all([
    getAgyUsage(now, force),
    getClaudeUsage(now, force),
    getCodexUsage(now),
  ]);
  return {
    updatedAt: now,
    items: [agy, claude, codex],
  };
}
