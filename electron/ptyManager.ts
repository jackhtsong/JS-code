import * as pty from 'node-pty';
import * as os from 'os';

export interface PtyCreateOptions {
  id: string;
  cwd: string;
  command?: string;
  cols?: number;
  rows?: number;
}

export class PtyManager {
  private sessions = new Map<string, pty.IPty>();
  private onDataCallback: (id: string, data: string) => void;
  private onExitCallback: (id: string, exitCode: number, signal?: number) => void;

  constructor(
    onData: (id: string, data: string) => void,
    onExit: (id: string, exitCode: number, signal?: number) => void
  ) {
    this.onDataCallback = onData;
    this.onExitCallback = onExit;
  }

  create(options: PtyCreateOptions): void {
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

    const ptyProcess = pty.spawn(shell, args, {
      name: 'xterm-256color',
      cols: options.cols || 80,
      rows: options.rows || 24,
      cwd: options.cwd || os.homedir(),
      env,
    });

    this.sessions.set(options.id, ptyProcess);

    ptyProcess.onData((data) => {
      // Drop output from a pty that was replaced (Restart) or killed.
      if (this.sessions.get(options.id) !== ptyProcess) return;
      this.onDataCallback(options.id, data);
    });

    ptyProcess.onExit(({ exitCode, signal }) => {
      // Only report exits of the live pty for this id. A pty replaced by Restart or
      // removed via kill() is no longer in the map, so its exit is suppressed.
      if (this.sessions.get(options.id) !== ptyProcess) return;
      this.sessions.delete(options.id);
      this.onExitCallback(options.id, exitCode, signal);
    });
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
    const proc = this.sessions.get(id);
    if (proc) {
      this.sessions.delete(id);
      try {
        proc.kill();
      } catch {
        // Already exited
      }
    }
  }

  killAll(): void {
    for (const [id, proc] of this.sessions.entries()) {
      try {
        proc.kill();
      } catch {
        // Ignore
      }
      this.sessions.delete(id);
    }
  }
}
