import { ChildProcess, spawn } from 'child_process';
import * as os from 'os';
import { AgentChats } from '../agentChats';
import { getAgentAdapter } from './agents';
import { ChatCliKind, ChatEvent, ChatSendOptions, CliModelCatalog } from './types';

interface ActiveChatProcess {
  proc: ChildProcess;
  cliKind: ChatCliKind;
  cwd: string;
  stdoutBuf: string;
  stderrBuf: string;
  sawTurnDone: boolean;
  aborted: boolean;
}

export class ChatManager {
  private active = new Map<string, ActiveChatProcess>();
  private sessionIds = new Map<string, { cliKind: ChatCliKind; cwd: string; sessionId: string }>();

  constructor(
    private onEvent: (event: ChatEvent) => void,
    private agentChats: AgentChats
  ) {}

  async getModels(cliKind: ChatCliKind): Promise<CliModelCatalog> {
    return getAgentAdapter(cliKind).getModels();
  }

  async send(opts: ChatSendOptions): Promise<{ ok: boolean; error?: string }> {
    const adapter = getAgentAdapter(opts.cliKind);

    // Abort any still-running turn for this pane before starting a new one.
    if (this.active.has(opts.id)) {
      this.abort(opts.id);
    }

    // Resolve session ID: explicit -> chatManager cache -> AgentChats (from Terminal mode).
    const cached = this.sessionIds.get(opts.id);
    let sessionId =
      opts.sessionId ||
      (cached && cached.cliKind === opts.cliKind && cached.cwd === opts.cwd ? cached.sessionId : undefined);
    if (!sessionId && (opts.cliKind === 'claude' || opts.cliKind === 'agy')) {
      sessionId = this.agentChats.getSessionId(opts.id, opts.cliKind, opts.cwd) ?? undefined;
    }

    const { command, stdinLine } = adapter.buildCommand({
      cwd: opts.cwd,
      prompt: opts.prompt,
      model: opts.model,
      effort: opts.effort,
      mode: opts.mode,
      extraDirs: opts.extraDirs,
      sessionId,
    });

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

    try {
      const proc = spawn(shell, args, {
        cwd: opts.cwd || os.homedir(),
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const entry: ActiveChatProcess = {
        proc,
        cliKind: opts.cliKind,
        cwd: opts.cwd,
        stdoutBuf: '',
        stderrBuf: '',
        sawTurnDone: false,
        aborted: false,
      };
      this.active.set(opts.id, entry);

      if (stdinLine) {
        proc.stdin.write(`${stdinLine}\n`);
      }
      proc.stdin.end();

      const handleLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line) return;
        const events = adapter.parseLine(line, opts.id);
        for (const ev of events) {
          if (ev.type === 'session' && ev.sessionId) {
            this.sessionIds.set(opts.id, {
              cliKind: opts.cliKind,
              cwd: opts.cwd,
              sessionId: ev.sessionId,
            });
            if (opts.cliKind === 'claude' || opts.cliKind === 'agy') {
              this.agentChats.rememberSession(opts.id, opts.cliKind, opts.cwd, ev.sessionId);
            }
          }
          if (ev.type === 'turn_done') {
            entry.sawTurnDone = true;
          }
          this.onEvent(ev);
        }
      };

      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk: string) => {
        if (this.active.get(opts.id) !== entry) return;
        entry.stdoutBuf += chunk;
        let idx: number;
        while ((idx = entry.stdoutBuf.indexOf('\n')) !== -1) {
          const line = entry.stdoutBuf.slice(0, idx);
          entry.stdoutBuf = entry.stdoutBuf.slice(idx + 1);
          handleLine(line);
        }
      });

      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (chunk: string) => {
        if (this.active.get(opts.id) !== entry) return;
        entry.stderrBuf = (entry.stderrBuf + chunk).slice(-4000);
      });

      proc.on('error', (err) => {
        if (this.active.get(opts.id) !== entry) return;
        this.active.delete(opts.id);
        this.onEvent({ id: opts.id, type: 'error', message: err.message });
        this.onEvent({ id: opts.id, type: 'exit', exitCode: 1 });
      });

      proc.on('close', (code) => {
        if (this.active.get(opts.id) !== entry) return;
        if (entry.stdoutBuf.trim()) {
          handleLine(entry.stdoutBuf);
          entry.stdoutBuf = '';
        }
        this.active.delete(opts.id);
        const exitCode = code ?? 0;
        if (!entry.aborted && exitCode !== 0 && !entry.sawTurnDone) {
          const stderrText = entry.stderrBuf.trim();
          this.onEvent({
            id: opts.id,
            type: 'error',
            message: stderrText || `${opts.cliKind} exited with code ${exitCode}`,
          });
        }
        if (!entry.sawTurnDone) {
          this.onEvent({ id: opts.id, type: 'turn_done' });
        }
        this.onEvent({ id: opts.id, type: 'exit', exitCode });
      });

      return { ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: message };
    }
  }

  abort(id: string): void {
    const entry = this.active.get(id);
    if (!entry) return;
    entry.aborted = true;
    try {
      entry.proc.kill('SIGINT');
    } catch {
      // Already exited
    }
  }

  kill(id: string): void {
    this.abort(id);
    const entry = this.active.get(id);
    if (entry) {
      this.active.delete(id);
      try {
        entry.proc.kill('SIGTERM');
      } catch {
        // Already exited
      }
    }
    this.sessionIds.delete(id);
  }

  killAll(): void {
    for (const id of [...this.active.keys()]) {
      this.kill(id);
    }
    this.sessionIds.clear();
  }
}
