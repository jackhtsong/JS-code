import { ChildProcess, spawn } from 'child_process';
import { randomBytes } from 'crypto';
import { promises as fsp } from 'fs';
import * as path from 'path';
import { stripAnsi } from './mcp/tools';

export type DevServerStatus = 'starting' | 'running' | 'exited';

export interface DevServerInfo {
  id: string;
  projectRoot: string;
  label: string;
  command: string;
  status: DevServerStatus;
  url: string | null;
  exitCode: number | null;
  startedAt: number;
}

export interface DevServerStartOptions {
  projectRoot: string;
  command: string;
  label?: string;
  autoOpen?: boolean;
}

export interface DevServerStartResult {
  ok: boolean;
  server?: DevServerInfo;
  alreadyRunning?: boolean;
  error?: string;
}

export interface DevServerManagerDeps {
  getPinnedRoots: () => string[];
  openExternalUrl: (url: string) => void | Promise<void>;
  onUpdate: (servers: DevServerInfo[]) => void;
  onLog: (id: string, chunk: string) => void;
}

interface ManagedDevServer {
  info: DevServerInfo;
  proc: ChildProcess | null;
  autoOpen: boolean;
  logs: string;
  startupTimer: NodeJS.Timeout | null;
  killTimer: NodeJS.Timeout | null;
  exitPromise: Promise<void>;
}

const MAX_LOG_LINES = 400;
const MAX_LOG_BYTES = 65_536;
const STARTUP_GRACE_MS = 1500;
const STOP_KILL_TIMEOUT_MS = 2000;
const URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d+(?:\/[^\s"'<>)]*)?/i;

function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

function normalizeDetectedUrl(raw: string): string {
  const cleaned = raw.replace(/[.,;:]+$/, '');
  return cleaned.replace(/^(https?:\/\/)(?:0\.0\.0\.0|\[::1\])/i, '$1localhost');
}

function trimLogs(text: string): string {
  let out = text.length > MAX_LOG_BYTES ? text.slice(-MAX_LOG_BYTES) : text;
  const lines = out.split('\n');
  if (lines.length > MAX_LOG_LINES) {
    out = lines.slice(-MAX_LOG_LINES).join('\n');
  }
  return out;
}

function killProcessGroup(proc: ChildProcess, signal: NodeJS.Signals): void {
  if (process.platform !== 'win32' && typeof proc.pid === 'number' && proc.pid > 0) {
    try {
      process.kill(-proc.pid, signal);
      return;
    } catch {
      // Fall back to direct child kill
    }
  }
  try {
    proc.kill(signal);
  } catch {
    // Already exited
  }
}

export class DevServerManager {
  private servers = new Map<string, ManagedDevServer>();

  constructor(private deps: DevServerManagerDeps) {}

  list(): DevServerInfo[] {
    return [...this.servers.values()].map((entry) => ({ ...entry.info }));
  }

  private emitUpdate(): void {
    this.deps.onUpdate(this.list());
  }

  private async resolveAllowedRoot(projectRoot: string): Promise<{ ok: true; realRoot: string } | { ok: false; error: string }> {
    const raw = projectRoot.trim();
    if (!raw) return { ok: false, error: 'Project root is required.' };

    let realRoot: string;
    try {
      realRoot = await fsp.realpath(raw);
      const stat = await fsp.stat(realRoot);
      if (!stat.isDirectory()) {
        return { ok: false, error: `"${raw}" is not a directory.` };
      }
    } catch {
      return { ok: false, error: `Project root "${raw}" does not exist.` };
    }

    const pinnedRoots = this.deps.getPinnedRoots();
    const resolvedPinned = (
      await Promise.all(
        pinnedRoots.map(async (root) => {
          try {
            return await fsp.realpath(root);
          } catch {
            return null;
          }
        })
      )
    ).filter((root): root is string => root !== null);

    if (!resolvedPinned.some((pinned) => isInside(pinned, realRoot))) {
      return { ok: false, error: `Project root "${raw}" is outside pinned folders.` };
    }

    return { ok: true, realRoot };
  }

  async start(opts: DevServerStartOptions): Promise<DevServerStartResult> {
    const command = opts.command.trim();
    if (!command) return { ok: false, error: 'Dev server command is required.' };

    const resolved = await this.resolveAllowedRoot(opts.projectRoot);
    if (!resolved.ok) return { ok: false, error: resolved.error };
    const realRoot = resolved.realRoot;

    // Duplicate handling: reuse an already starting/running server for the same projectRoot.
    for (const entry of this.servers.values()) {
      if (
        entry.info.projectRoot === realRoot &&
        (entry.info.status === 'starting' || entry.info.status === 'running')
      ) {
        if (entry.info.url && opts.autoOpen !== false) {
          this.openUrl(entry.info.url);
        }
        return { ok: true, server: { ...entry.info }, alreadyRunning: true };
      }
    }

    // Remove any previous exited server for the same projectRoot so the list stays tidy.
    for (const [existingId, entry] of this.servers) {
      if (entry.info.projectRoot === realRoot && entry.info.status === 'exited') {
        this.servers.delete(existingId);
      }
    }

    const id = `srv_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`;
    const label = opts.label?.trim() || path.basename(realRoot);
    const info: DevServerInfo = {
      id,
      projectRoot: realRoot,
      label,
      command,
      status: 'starting',
      url: null,
      exitCode: null,
      startedAt: Date.now(),
    };

    const shell =
      process.env.SHELL || (process.platform === 'win32' ? 'powershell.exe' : '/bin/zsh');
    const args =
      process.platform === 'win32'
        ? ['-NoLogo', '-Command', command]
        : ['-l', '-c', command];

    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') {
        env[k] = v;
      }
    }
    env.LANG = env.LANG || 'en_US.UTF-8';

    let proc: ChildProcess;
    try {
      proc = spawn(shell, args, {
        cwd: realRoot,
        env,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    let resolveExit!: () => void;
    const exitPromise = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });

    const entry: ManagedDevServer = {
      info,
      proc,
      autoOpen: opts.autoOpen !== false,
      logs: '',
      startupTimer: null,
      killTimer: null,
      exitPromise,
    };
    this.servers.set(id, entry);

    entry.startupTimer = setTimeout(() => {
      entry.startupTimer = null;
      if (this.servers.get(id) !== entry) return;
      if (entry.info.status === 'starting') {
        entry.info.status = 'running';
        this.emitUpdate();
      }
    }, STARTUP_GRACE_MS);

    const handleChunk = (rawChunk: string) => {
      if (this.servers.get(id) !== entry) return;
      const clean = stripAnsi(rawChunk);
      if (!clean) return;
      entry.logs = trimLogs(entry.logs + clean);
      this.deps.onLog(id, clean);

      if (!entry.info.url) {
        const match = URL_RE.exec(clean);
        if (match) {
          const normalizedUrl = normalizeDetectedUrl(match[0]);
          entry.info.url = normalizedUrl;
          entry.info.status = 'running';
          if (entry.startupTimer) {
            clearTimeout(entry.startupTimer);
            entry.startupTimer = null;
          }
          this.emitUpdate();
          if (entry.autoOpen) {
            this.openUrl(normalizedUrl);
          }
        }
      }
    };

    proc.stdout?.setEncoding('utf8');
    proc.stdout?.on('data', handleChunk);
    proc.stderr?.setEncoding('utf8');
    proc.stderr?.on('data', handleChunk);

    const finish = (exitCode: number) => {
      if (entry.startupTimer) {
        clearTimeout(entry.startupTimer);
        entry.startupTimer = null;
      }
      if (entry.killTimer) {
        clearTimeout(entry.killTimer);
        entry.killTimer = null;
      }
      entry.proc = null;
      resolveExit();
      if (this.servers.get(id) !== entry) return;
      if (entry.info.status !== 'exited') {
        entry.info.status = 'exited';
        entry.info.exitCode = exitCode;
        this.emitUpdate();
      }
    };

    proc.once('error', (err) => {
      const msg = `\n[error] ${err.message}\n`;
      entry.logs = trimLogs(entry.logs + msg);
      this.deps.onLog(id, msg);
      finish(1);
    });

    proc.once('close', (code, signal) => {
      finish(code ?? (signal ? 1 : 0));
    });

    this.emitUpdate();
    return { ok: true, server: { ...entry.info } };
  }

  stop(id: string): boolean {
    const entry = this.servers.get(id);
    if (!entry || !entry.proc) return false;

    const proc = entry.proc;
    if (entry.startupTimer) {
      clearTimeout(entry.startupTimer);
      entry.startupTimer = null;
    }

    killProcessGroup(proc, 'SIGTERM');
    if (!entry.killTimer) {
      entry.killTimer = setTimeout(() => {
        entry.killTimer = null;
        if (entry.proc === proc) {
          killProcessGroup(proc, 'SIGKILL');
        }
      }, STOP_KILL_TIMEOUT_MS);
    }
    return true;
  }

  /** Ends the server and everything it started, then takes it off the list. */
  async remove(id: string): Promise<boolean> {
    const entry = this.servers.get(id);
    if (!entry) return false;
    const proc = entry.proc;
    if (proc) {
      this.stop(id);
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        entry.exitPromise,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, STOP_KILL_TIMEOUT_MS);
        }),
      ]);
      clearTimeout(timer);
      // The command may be gone while something it started ignored the request to stop.
      killProcessGroup(proc, 'SIGKILL');
    }
    if (this.servers.get(id) !== entry) return true;
    if (entry.killTimer) {
      clearTimeout(entry.killTimer);
      entry.killTimer = null;
    }
    this.servers.delete(id);
    this.emitUpdate();
    return true;
  }

  async restart(id: string): Promise<{ ok: boolean; server?: DevServerInfo; error?: string }> {
    const entry = this.servers.get(id);
    if (!entry) return { ok: false, error: `Unknown dev server "${id}".` };

    const { projectRoot, command, label } = entry.info;
    if (entry.proc) {
      this.stop(id);
      await Promise.race([
        entry.exitPromise,
        new Promise<void>((resolve) => setTimeout(resolve, STOP_KILL_TIMEOUT_MS + 500)),
      ]);
    }
    this.servers.delete(id);
    this.emitUpdate();

    const started = await this.start({
      projectRoot,
      command,
      label,
      autoOpen: false,
    });
    return started.ok
      ? { ok: true, server: started.server }
      : { ok: false, error: started.error };
  }

  getLogs(id: string, lines?: number): string {
    const entry = this.servers.get(id);
    if (!entry) return '';
    if (typeof lines !== 'number' || !Number.isFinite(lines)) {
      return entry.logs;
    }
    const count = Math.min(MAX_LOG_LINES, Math.max(1, Math.floor(lines)));
    return entry.logs.trimEnd().split('\n').slice(-count).join('\n');
  }

  openUrl(url: string): { ok: boolean; error?: string } {
    let parsed: URL;
    try {
      parsed = new URL(url.trim());
    } catch {
      return { ok: false, error: `Invalid URL "${url}".` };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'Only http:// and https:// localhost URLs are allowed.' };
    }
    if (parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
      return { ok: false, error: 'Only localhost or 127.0.0.1 URLs are allowed.' };
    }
    if (!parsed.port) {
      return { ok: false, error: 'URL must include a port number.' };
    }
    try {
      void this.deps.openExternalUrl(parsed.toString());
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  stopAll(): void {
    for (const entry of this.servers.values()) {
      if (entry.startupTimer) {
        clearTimeout(entry.startupTimer);
        entry.startupTimer = null;
      }
      if (entry.killTimer) {
        clearTimeout(entry.killTimer);
        entry.killTimer = null;
      }
      if (entry.proc) {
        killProcessGroup(entry.proc, 'SIGTERM');
        entry.proc = null;
      }
    }
    this.servers.clear();
  }
}
