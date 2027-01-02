import { countedFile } from './workerPath';
import { watchWorkerFile } from './codexWorkerFiles';
import { compactCodex } from './agents/codexCompact';
import { ChildProcess, spawn } from 'child_process';
import * as os from 'os';
import { AgentChats } from '../agentChats';
import { getAgentAdapter } from './agents';
import { ContextWindows } from './context';
import { loadChatHistory, readCodexContext } from './history';
import { knownCommands, rememberClaudeCommands } from './slashCommands';
import { SlashCommand, ChatCliKind, ChatEvent, ChatHistoryMessage, ChatSendOptions, ChatTurnEvent, CliModelCatalog, LiveTurn, PermissionAnswer } from './types';

interface ActiveChatProcess {
  proc: ChildProcess;
  cliKind: ChatCliKind;
  cwd: string;
  stdoutBuf: string;
  stderrBuf: string;
  sawTurnDone: boolean;
  aborted: boolean;
  lastError?: string;
  /** The last context count, and its model. */
  context?: { used: number; model: string };
  codexSessionId?: string;
  /** Only if the CLI can ask for permission. */
  live?: LiveTurn;
  /** Its open questions, by the ID the renderer knows, with what "Allow in this chat" would remember. */
  asked: Map<string, { cliId: string; key?: string }>;
  emit: (event: ChatEvent) => void;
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

  /** Actions the user allowed for the rest of a pane's chat. */
  private allowed = new Map<string, Set<string>>();

  /** The text of each pane's chat, for the overseer's read_agent_output. */
  private transcripts = new Map<string, string>();
  private contextWindows = new ContextWindows();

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

    const compact = opts.cliKind === 'codex' && /^\/compact(?:\s|$)/.test(opts.prompt.trim());
    if (compact && opts.prompt.trim() !== '/compact') {
      return { ok: false, error: 'Send /compact on its own without arguments or attachments.' };
    }
    if (compact && !sessionId) return { ok: false, error: 'Start a Codex conversation before using /compact.' };

    this.record(opts.id, `\n\n> ${opts.prompt}\n\n`);

    const emit = (event: ChatEvent) => this.onEvent({ ...event, turn: opts.turn });
    const emitContext = ({ used, model }: { used: number; model: string }) => {
      const window = this.contextWindows.of(model);
      emit({ id: opts.id, type: 'context', used, ...(window ? { window } : {}) });
    };

    // The overseer's own chat never asks: it has no tools that would need to.
    const live =
      !compact && !this.isOverseerPane(opts.id, opts.isOverseer) && adapter.askModes.includes(opts.mode ?? '');
    const turnOptions = {
      cwd: opts.cwd,
      prompt: opts.prompt,
      model: opts.model,
      effort: opts.effort,
      mode: opts.mode,
      extraDirs: opts.extraDirs,
      sessionId,
      systemPrompt: opts.systemPrompt,
      mcp: opts.mcp,
      live,
    };
    const { command, stdinLine } = compact
      ? { command: 'codex app-server --listen stdio://', stdinLine: undefined }
      : adapter.buildCommand(turnOptions);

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
        asked: new Map(),
        emit,
      };
      this.active.set(opts.id, entry);
      this.agentChats.trackChatProcess(
        opts.id,
        new Promise((resolve) => {
          proc.once('close', () => resolve());
          proc.once('error', () => resolve());
        })
      );

      const onCompactLine = compact && sessionId
        ? compactCodex(proc, opts, sessionId, (event) => {
            if (this.active.get(opts.id) !== entry || entry.aborted) return;
            if (event.type === 'turn_done') entry.sawTurnDone = true;
            if (event.type === 'error') entry.lastError = event.message;
            if (event.type === 'assistant_delta') this.record(opts.id, event.text);
            emit(event);
          })
        : undefined;
      if (onCompactLine) entry.codexSessionId = sessionId;
      else if (live) {
        // The CLI may be gone already; its exit is reported anyway.
        proc.stdin.on('error', () => {});
        entry.live = adapter.liveTurn(
          turnOptions,
          {
            send: (message) => {
              if (proc.stdin.writable) proc.stdin.write(`${JSON.stringify(message)}\n`);
            },
            end: () => proc.stdin.end(),
          },
          opts.id
        );
        entry.live.start();
      } else proc.stdin.end(stdinLine ? `${stdinLine}\n` : undefined);

      const workers = new Map<string, symbol>();
      const workerCommands = new Map<string, string>();
      const handleLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line) return;
        if (onCompactLine) {
          if (!entry.aborted) onCompactLine(line);
          return;
        }
        const events = entry.live ? entry.live.parse(line) : adapter.parseLine(line, opts.id);
        for (const ev of events) {
          if (opts.cliKind === 'codex' && ev.type === 'background_task' && ev.toolId.startsWith('codex-agent:')) {
            const { toolId } = ev;
            if (!ev.running) workers.delete(toolId);
            else if (!workers.has(toolId)) {
              const key = Symbol();
              workers.set(toolId, key);
              watchWorkerFile(toolId.slice('codex-agent:'.length), opts.cwd,
                () => this.active.get(opts.id) === entry && !entry.aborted && workers.get(toolId) === key,
                path => emit({ id: opts.id, type: 'background_task', toolId, running: true, path }));
            }
          }
          if (ev.type === 'tool_use' && ev.parentToolId && /^(Bash|Shell|run_command)$/i.test(ev.name)) {
            workerCommands.set(ev.toolId, ev.inputSummary);
          }
          if (ev.type === 'tool_result') {
            const command = workerCommands.get(ev.toolId);
            workerCommands.delete(ev.toolId);
            if (command && ev.ok) {
              const path = countedFile(command, ev.outputSummary, opts.cwd);
              if (path) ev.path = path;
            }
          }
          if (ev.type === 'commands') {
            rememberClaudeCommands(opts.cwd, ev.names);
            continue;
          }
          if (ev.type === 'context') {
            entry.context = { used: ev.used, model: ev.model ?? '' };
            emitContext(entry.context);
            continue;
          }
          if (ev.type === 'context_windows') {
            this.contextWindows.learn(ev.windows);
            if (entry.context) emitContext(entry.context);
            continue;
          }
          if (ev.type === 'permission_request') {
            this.onPermissionRequest(opts, entry, ev);
            continue;
          }
          if (ev.type === 'permission_resolved') {
            const requestId = `${opts.turn}:${ev.requestId}`;
            if (entry.asked.delete(requestId)) emit({ ...ev, requestId });
            continue;
          }
          if (ev.type === 'assistant_delta') this.record(opts.id, ev.text);
          if (ev.type === 'tool_use') this.record(opts.id, `\n[${ev.name}] ${ev.inputSummary}\n`);
          if (ev.type === 'error') this.record(opts.id, `\n[error] ${ev.message}\n`);
          if (ev.type === 'session') {
            if (opts.cliKind === 'codex') entry.codexSessionId = ev.sessionId;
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
          if (ev.type === 'turn_done') entry.sawTurnDone = true;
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

      proc.on('close', (code, signal) => {
        entry.live?.closed?.();
        if (this.active.get(opts.id) !== entry) return;
        if (entry.stdoutBuf.trim()) {
          handleLine(entry.stdoutBuf);
          entry.stdoutBuf = '';
        }
        this.active.delete(opts.id);
        const exitCode = code ?? (signal && !entry.aborted ? 1 : 0);
        if (!entry.aborted && (exitCode !== 0 || compact) && !entry.sawTurnDone && !entry.lastError) {
          const stderrText = entry.stderrBuf.trim();
          emit({
            id: opts.id,
            type: 'error',
            message: compact
              ? 'Codex App Server exited before compaction finished.'
              : stderrText || `${opts.cliKind} exited with code ${exitCode}`,
          });
        }
        if (!entry.sawTurnDone) {
          emit({ id: opts.id, type: 'turn_done' });
        }
        emit({ id: opts.id, type: 'exit', exitCode });
        if (entry.codexSessionId) {
          void readCodexContext(entry.codexSessionId).then((context) => {
            if (context) emit({ id: opts.id, type: 'context', ...context });
          });
        }
      });

      return { ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: message };
    }
  }

  private onPermissionRequest(
    opts: ChatSendOptions,
    entry: ActiveChatProcess,
    { rememberKey: key, ...ev }: Extract<ChatEvent, { type: 'permission_request' }>
  ): void {
    const known = key !== undefined && this.allowed.get(opts.id)?.has(`${opts.cliKind}:${key}`);
    if (entry.aborted || known) {
      entry.live?.answer(ev.requestId, !entry.aborted);
      return;
    }
    // CLIs count from 1 in every process, so a late click could otherwise answer another turn's question.
    const requestId = `${opts.turn}:${ev.requestId}`;
    entry.asked.set(requestId, { cliId: ev.requestId, key });
    this.record(opts.id, `\n[waiting for the user] ${ev.title} ${ev.detail}\n`);
    entry.emit({ ...ev, requestId, canRemember: key !== undefined });
  }

  /** The user's answer to a `permission_request`. */
  answerPermission(id: string, requestId: string, answer: PermissionAnswer): void {
    const entry = this.active.get(id);
    const asked = entry?.asked.get(requestId);
    if (!entry || !asked) return;
    const same = [requestId];
    if (answer === 'chat' && asked.key !== undefined) {
      const allowed = this.allowed.get(id) ?? new Set();
      this.allowed.set(id, allowed.add(`${entry.cliKind}:${asked.key}`));
      for (const [other, { key }] of entry.asked) if (other !== requestId && key === asked.key) same.push(other);
    }
    for (const each of same) {
      entry.live?.answer(entry.asked.get(each)!.cliId, answer !== 'deny');
      entry.asked.delete(each);
      this.record(id, `\n[${answer === 'deny' ? 'denied' : 'allowed'}]\n`);
      entry.emit({ id, type: 'permission_resolved', requestId: each });
    }
  }

  private interrupt(entry: ActiveChatProcess): void {
    // Once is enough: a second Ctrl+C can cut off a CLI that is still saving its chat.
    if (entry.aborted) return;
    entry.aborted = true;
    if (!entry.live?.stop) {
      entry.proc.kill('SIGINT');
      return;
    }
    entry.live.stop();
    const timer = setTimeout(() => entry.proc.kill('SIGTERM'), EXIT_WAIT_MS);
    entry.proc.once('close', () => clearTimeout(timer));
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
    this.codexSessions.delete(id);
    this.transcripts.delete(id);
    this.allowed.delete(id);
    for (const key of this.overseerSessions.keys()) {
      if (key.startsWith(`${id}:`)) this.overseerSessions.delete(key);
    }
    this.agentChats.forget(id);
  }

  killAll(): void {
    for (const id of new Set([...this.active.keys(), ...this.sends.keys()])) this.kill(id);
    this.codexSessions.clear();
    this.overseerSessions.clear();
    this.transcripts.clear();
    this.allowed.clear();
  }
}
