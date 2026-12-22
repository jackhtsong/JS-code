import * as pty from 'node-pty';
import * as os from 'os';

export interface PtyCreateOptions {
  id: string;
  cwd: string;
  command?: string;
  /** Which run of this id it is (the pane's restart count); reported back on exit. */
  run?: number;
  cols?: number;
  rows?: number;
}

const OUTPUT_LIMIT = 200_000;

export type PtyStatus =
  | { status: 'pending' | 'running' | 'closed' }
  | { status: 'exited'; exitCode: number };

export class PtyManager {
  private sessions = new Map<string, pty.IPty>();
  private outputs = new Map<string, string>();
  private exitCodes = new Map<string, number>();
  private closed = new Set<string>();
  private exits = new Map<string, Promise<void>>();
  private endListeners: ((id: string) => void)[] = [];
  extraEnv: Promise<Record<string, string>> = Promise.resolve({});
  private onDataCallback: (id: string, data: string) => void;
  private onExitCallback: (id: string, exitCode: number, signal?: number, run?: number) => void;

  constructor(
    onData: (id: string, data: string) => void,
    onExit: (id: string, exitCode: number, signal?: number, run?: number) => void
  ) {
    this.onDataCallback = onData;
    this.onExitCallback = onExit;
  }

  onEnd(listener: (id: string) => void): void {
    this.endListeners.push(listener);
  }

  async create(options: PtyCreateOptions): Promise<void> {
    const extraEnv = await this.extraEnv;
    // Clean up existing session with same id (e.g. on Restart)
    if (this.sessions.has(options.id)) {
      this.kill(options.id);
    }

    const shell =
      process.env.SHELL || (process.platform === 'win32' ? 'powershell.exe' : '/bin/zsh');
    const trimmedCmd = options.command?.trim();

    let args: string[] = [];
    if (process.platform === 'win32') {
      args = trimmedCmd ? ['-NoLogo', '-Command', trimmedCmd] : ['-NoLogo'];
    } else if (trimmedCmd) {
      // Login + interactive shell ensures ~/.zprofile, ~/.zshrc, Homebrew, nvm, etc. are loaded
      args = ['-l', '-i', '-c', trimmedCmd];
    } else {
      args = ['-l'];
    }

    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') {
        env[k] = v;
      }
    }
    env.TERM = 'xterm-256color';
    env.COLORTERM = 'truecolor';
    env.LANG = env.LANG || 'en_US.UTF-8';
    Object.assign(env, extraEnv, { JSCODE_PTY_ID: options.id });

    const ptyProcess = pty.spawn(shell, args, {
      name: 'xterm-256color',
      cols: options.cols || 80,
      rows: options.rows || 24,
      cwd: options.cwd || os.homedir(),
      env,
    });

    this.sessions.set(options.id, ptyProcess);
    this.outputs.set(options.id, '');
    this.exitCodes.delete(options.id);
    this.closed.delete(options.id);

    ptyProcess.onData((data) => {
      // Drop output from a pty that was replaced (Restart) or killed.
      if (this.sessions.get(options.id) !== ptyProcess) return;
      const next = (this.outputs.get(options.id) ?? '') + data;
      this.outputs.set(options.id, next.length > OUTPUT_LIMIT ? next.slice(-OUTPUT_LIMIT) : next);
      this.onDataCallback(options.id, data);
    });

    this.exits.set(
      options.id,
      new Promise((resolve) => ptyProcess.onExit(() => resolve()))
    );
    ptyProcess.onExit(({ exitCode, signal }) => {
      // Only report exits of the live pty for this id. A pty replaced by Restart or
      // removed via kill() is no longer in the map, so its exit is suppressed.
      if (this.sessions.get(options.id) !== ptyProcess) return;
      this.sessions.delete(options.id);
      this.exitCodes.set(options.id, exitCode);
      this.emitEnd(options.id);
      this.onExitCallback(options.id, exitCode, signal, options.run);
    });
  }

  output(id: string): string | undefined {
    return this.outputs.get(id);
  }

  status(id: string): PtyStatus {
    if (this.sessions.has(id)) return { status: 'running' };
    const exitCode = this.exitCodes.get(id);
    if (exitCode !== undefined) return { status: 'exited', exitCode };
    return { status: this.closed.has(id) ? 'closed' : 'pending' };
  }

  write(id: string, data: string): void {
    this.sessions.get(id)?.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const proc = this.sessions.get(id);
    if (!proc) return;
    const safeCols = Math.max(2, Math.floor(cols));
    const safeRows = Math.max(1, Math.floor(rows));
    try {
      proc.resize(safeCols, safeRows);
    } catch {
      // Ignore resize race conditions if process just exited
    }
  }

  kill(id: string): void {
    this.outputs.delete(id);
    this.exitCodes.delete(id);
    this.closed.add(id);
    const proc = this.sessions.get(id);
    if (proc) {
      this.sessions.delete(id);
      this.emitEnd(id);
      try {
        proc.kill();
      } catch {
        // Already exited
      }
    }
  }

  /** Wait for this id's last process to be gone. False if it is still there after `ms`. */
  async waitForExit(id: string, ms: number): Promise<boolean> {
    const exit = this.exits.get(id);
    if (!exit) return true;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    });
    const exited = await Promise.race([exit.then(() => true), timeout]);
    clearTimeout(timer);
    return exited;
  }

  private emitEnd(id: string): void {
    for (const listener of this.endListeners) listener(id);
  }

  killAll(): void {
    for (const id of [...this.sessions.keys()]) this.kill(id);
  }
}
