import { ChildProcess, spawn } from 'child_process';
import * as os from 'os';
import { AgentChats } from '../agentChats';
import { getAgentAdapter } from './agents';
import { loadChatHistory } from './history';
import { knownCommands, rememberClaudeCommands } from './slashCommands';
import { addUsage, UsageTotals } from './usage';
import { TurnUsage, SlashCommand, ChatCliKind, ChatEvent, ChatHistoryMessage, ChatSendOptions, ChatTurnEvent, CliModelCatalog } from './types';

interface ActiveChatProcess {
  proc: ChildProcess;
  cliKind: ChatCliKind;
  cwd: string;
  stdoutBuf: string;
  stderrBuf: string;
  sawTurnDone: boolean;
  aborted: boolean;
  lastError?: string;
  sessionId?: string;
  /** Added up from the parts of the turn, for CLIs that report them. */
  usage?: TurnUsage;
}

const MAX_TRANSCRIPT = 100_000;

/** How long an interrupted CLI gets to save its chat and exit. */
const EXIT_WAIT_MS = 3000;

export class ChatManager {
  private active = new Map<string, ActiveChatProcess>();
  /** The latest send per pane: one that is still waiting must not start after a stop or a newer send. */
  private sends = new Map<string, symbol>();
  /** Codex conversations. AgentChats keeps the ones of claude and agy, which terminals share. */
  private codexSessions = new Map<string, { cwd: string; sessionId: string }>();
  /** Overseer conversations, keyed by `${id}:${cliKind}` so switching CLIs never collides with AgentChats. */
  private overseerSessions = new Map<string, { cwd: string; sessionId: string }>();

  private usageTotals = new UsageTotals();
  /** The text of each pane's chat, for the overseer's read_agent_output. */
  private transcripts = new Map<string, string>();

  private isOverseerPane(id: string, isOverseer?: boolean): boolean {
    return Boolean(isOverseer) || id === 'overseer';
  }

  constructor(
    private onEvent: (event: ChatTurnEvent) => void,
    private agentChats: AgentChats,
    private waitForPtyExit: (id: string, ms: number) => Promise<boolean>
  ) {}

  async getModels(cliKind: ChatCliKind): Promise<CliModelCatalog> {
    return getAgentAdapter(cliKind).getModels();
  }

  getCommands(cliKind: ChatCliKind, cwd: string): Promise<SlashCommand[]> {
    return knownCommands(cliKind, cwd);
  }

  /** What was said in this pane's chat since it opened, or undefined before its first message. */
  transcript(id: string): string | undefined {
    return this.transcripts.get(id);
  }

  private record(id: string, text: string): void {
    this.transcripts.set(id, ((this.transcripts.get(id) ?? '') + text).slice(-MAX_TRANSCRIPT));
  }

  async getHistory(id: string, cliKind: ChatCliKind, cwd: string): Promise<ChatHistoryMessage[]> {
    if (this.isOverseerPane(id)) {
      const overseer = this.overseerSessions.get(`${id}:${cliKind}`);
      const sessionId = overseer?.cwd === cwd ? overseer.sessionId : null;
      if (!sessionId) return [];
      return loadChatHistory(cliKind, sessionId, null);
    }
    const info = this.agentChats.sessionInfo(id, cliKind, cwd);
    const codex = cliKind === 'codex' ? this.codexSessions.get(id) : undefined;
    const sessionId = info?.sessionId ?? (codex?.cwd === cwd ? codex.sessionId : null);
    const transcriptPath = info?.transcriptPath ?? null;
    if (!sessionId && !transcriptPath) return [];
    return loadChatHistory(cliKind, sessionId, transcriptPath);
  }

  /** Wait until nothing else has this pane's conversation open, stopping a turn that still runs. */
  private async endPrevious(id: string): Promise<void> {
    const previous = this.active.get(id);
    // A finished turn is only saving its chat, so let it exit by itself.
    if (previous && !previous.sawTurnDone) this.interrupt(previous);
    if (!(await this.agentChats.waitForChatExit(id, EXIT_WAIT_MS)) && previous) {
      previous.proc.kill('SIGTERM');
      await this.agentChats.waitForChatExit(id, 1000);
    }
    await this.waitForPtyExit(id, EXIT_WAIT_MS);
  }

  private async resumeId(opts: ChatSendOptions): Promise<string | undefined> {
    if (this.isOverseerPane(opts.id, opts.isOverseer)) {
      const last = this.overseerSessions.get(`${opts.id}:${opts.cliKind}`);
      return last?.cwd === opts.cwd ? last.sessionId : undefined;
    }
    if (opts.cliKind === 'codex') {
      const last = this.codexSessions.get(opts.id);
      return last?.cwd === opts.cwd ? last.sessionId : undefined;
    }
    return (await this.agentChats.resumeForChat(opts.id, opts.cliKind, opts.cwd)) ?? undefined;
  }

  async send(opts: ChatSendOptions): Promise<{ ok: boolean; error?: string }> {
    const adapter = getAgentAdapter(opts.cliKind);
    const token = Symbol(opts.id);
    this.sends.set(opts.id, token);

    await this.endPrevious(opts.id);
    if (this.sends.get(opts.id) !== token) return { ok: true };
    const sessionId = await this.resumeId(opts);
    if (this.sends.get(opts.id) !== token) return { ok: true };

    this.record(opts.id, `\n\n> ${opts.prompt}\n\n`);

    const emit = (event: ChatEvent) => this.onEvent({ ...event, turn: opts.turn });

    const { command, stdinLine } = adapter.buildCommand({
      cwd: opts.cwd,
      prompt: opts.prompt,
      model: opts.model,
      effort: opts.effort,
      mode: opts.mode,
      extraDirs: opts.extraDirs,
      sessionId,
      systemPrompt: opts.systemPrompt,
      mcp: opts.mcp,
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
      this.agentChats.trackChatProcess(
        opts.id,
        new Promise((resolve) => {
          proc.once('close', () => resolve());
          proc.once('error', () => resolve());
        })
      );

      if (stdinLine) {
        proc.stdin.write(`${stdinLine}\n`);
      }
      proc.stdin.end();

      const handleLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line) return;
        const events = adapter.parseLine(line, opts.id);
        for (const ev of events) {
          if (ev.type === 'usage') {
            entry.usage = addUsage(entry.usage, ev.usage);
            continue;
          }
          if (ev.type === 'commands') {
            rememberClaudeCommands(opts.cwd, ev.names);
            continue;
          }
          if (ev.type === 'assistant_delta') this.record(opts.id, ev.text);
          if (ev.type === 'tool_use') this.record(opts.id, `\n[${ev.name}] ${ev.inputSummary}\n`);
          if (ev.type === 'error') this.record(opts.id, `\n[error] ${ev.message}\n`);
          if (ev.type === 'session') {
            entry.sessionId = ev.sessionId;
            if (this.isOverseerPane(opts.id, opts.isOverseer)) {
              this.overseerSessions.set(`${opts.id}:${opts.cliKind}`, {
                cwd: opts.cwd,
                sessionId: ev.sessionId,
              });
            } else if (opts.cliKind === 'codex') {
              this.codexSessions.set(opts.id, { cwd: opts.cwd, sessionId: ev.sessionId });
            } else {
              this.agentChats.rememberSession(opts.id, opts.cliKind, opts.cwd, ev.sessionId);
            }
            continue;
          }
          if (ev.type === 'turn_done') {
            entry.sawTurnDone = true;
            const { usageIsTotal, usage, ...done } = ev;
            let turnUsage = usage;
            if (usage && usageIsTotal && entry.sessionId) {
              const fromTotal = this.usageTotals.turn(entry.sessionId, usage, Boolean(sessionId));
              turnUsage = entry.usage ?? fromTotal;
            }
            emit(turnUsage ? { ...done, usage: turnUsage } : done);
            continue;
          }
          if (ev.type === 'error') {
            if (ev.message === entry.lastError) continue;
            entry.lastError = ev.message;
          }
          emit(ev);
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
        emit({ id: opts.id, type: 'error', message: err.message });
        emit({ id: opts.id, type: 'exit', exitCode: 1 });
      });

      proc.on('close', (code) => {
        if (this.active.get(opts.id) !== entry) return;
        if (entry.stdoutBuf.trim()) {
          handleLine(entry.stdoutBuf);
          entry.stdoutBuf = '';
        }
        this.active.delete(opts.id);
        if (!entry.sawTurnDone && entry.sessionId) this.usageTotals.missed(entry.sessionId);
        const exitCode = code ?? 0;
        if (!entry.aborted && exitCode !== 0 && !entry.sawTurnDone && !entry.lastError) {
          const stderrText = entry.stderrBuf.trim();
          emit({
            id: opts.id,
            type: 'error',
            message: stderrText || `${opts.cliKind} exited with code ${exitCode}`,
          });
        }
        if (!entry.sawTurnDone) {
          emit({ id: opts.id, type: 'turn_done' });
        }
        emit({ id: opts.id, type: 'exit', exitCode });
      });

      return { ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: message };
    }
  }

  private interrupt(entry: ActiveChatProcess): void {
    // Once is enough: a second Ctrl+C can cut off a CLI that is still saving its chat.
    if (entry.aborted) return;
    entry.aborted = true;
    entry.proc.kill('SIGINT');
  }

  abort(id: string): void {
    this.sends.delete(id);
    const entry = this.active.get(id);
    if (entry && !entry.sawTurnDone) this.interrupt(entry);
  }

  /** Stop the pane's turn and forget its conversation. */
  kill(id: string): void {
    this.abort(id);
    this.active.get(id)?.proc.kill('SIGTERM');
    this.active.delete(id);
    const codexSession = this.codexSessions.get(id);
    if (codexSession) this.usageTotals.forget(codexSession.sessionId);
    this.codexSessions.delete(id);
    this.transcripts.delete(id);
    for (const key of this.overseerSessions.keys()) {
      if (key.startsWith(`${id}:`)) this.overseerSessions.delete(key);
    }
    this.agentChats.forget(id);
  }

  killAll(): void {
    for (const id of new Set([...this.active.keys(), ...this.sends.keys()])) this.kill(id);
    this.codexSessions.clear();
    this.overseerSessions.clear();
    this.usageTotals.clear();
    this.transcripts.clear();
  }
}
