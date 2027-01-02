import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { commandFile, countedFile } from './workerPath';
import { fileURLToPath } from 'node:url';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const timestamp = (id: string) => parseInt(id.replace(/-/g, '').slice(0, 12), 16);

// Codex uses timestamped thread IDs. Look only in the creation day's directory,
// accounting for local time and UTC, even when the worker is resumed later.
async function rollout(id: string) {
  const date = new Date(timestamp(id));
  const root = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');
  const local = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-');
  for (const day of new Set([local, date.toISOString().slice(0, 10)])) {
    const dir = path.join(root, ...day.split('-'));
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    const file = entries.find(e => e.isFile() && e.name.endsWith('-' + id + '.jsonl'));
    if (file) return path.join(dir, file.name);
  }
}

function callFile(payload: Record<string, unknown>, cwd: string) {
  if (payload.type === 'function_call' && typeof payload.arguments === 'string') {
    const args = JSON.parse(payload.arguments);
    const base = typeof args.workdir === 'string' ? path.resolve(cwd, args.workdir) : cwd;
    const file = args.file_path ?? args.path;
    if (typeof file === 'string') return path.resolve(base, file);
    const command = args.cmd ?? args.command;
    if (typeof command === 'string') return commandFile(command, base);
  }
  if (payload.type !== 'custom_tool_call' || typeof payload.input !== 'string') return;
  if (payload.name === 'apply_patch') {
    const file = /^\*\*\* (?:Update|Add) File: (.+)$/m.exec(payload.input)?.[1];
    if (file) return path.resolve(cwd, file);
  }
  if (payload.name !== 'exec') return;
  // Code-mode wraps exec_command in a JavaScript literal.
  const calls = payload.input.matchAll(/(?:\bcmd\s*:\s*|eval\(load\([^)]+\)\)\(\s*)(["'`])((?:\\.|(?!\1)[^\\])*)\1/g);
  let file: string | undefined;
  for (const [, quote, raw] of calls) {
    if (raw.includes('${')) continue;
    const command = quote === '"' ? JSON.parse('"' + raw + '"') : raw.replace(/\\(['"`\\])/g, '$1');
    file = commandFile(command, cwd) ?? file;
  }
  return file;
}

// The CLI records the actual working directory and parsed reads separately
// from the model's input, including commands issued through code mode.
function completedRead(item: Record<string, unknown>, cwd: string): string | undefined {
  if (item.type !== 'CommandExecution' || item.status !== 'completed' || item.exit_code !== 0) return;
  if (typeof item.cwd === 'string') {
    cwd = item.cwd.startsWith('file:') ? fileURLToPath(item.cwd) : path.resolve(cwd, item.cwd);
  }
  if (Array.isArray(item.parsed_cmd)) {
    const read = item.parsed_cmd.filter(entry => entry?.type === 'read' && typeof entry.path === 'string').at(-1);
    if (read?.path) return path.resolve(cwd, read.path);
  }
  const command = item.command;
  if (!Array.isArray(command) || !command.every(arg => typeof arg === 'string')) return;
  const script = command.length === 3 && /^-[a-z]*c$/.test(command[1]) ? command[2] : command.join(' ');
  return countedFile(script, item.aggregated_output, cwd) ?? commandFile(script, cwd);
}

export function latestWorkerFile(jsonl: string, thread: string, cwd: string, ownTurn = false) {
  let file: string | undefined;
  for (const line of jsonl.split('\n')) {
    if (!line.includes('CommandExecution') && !line.includes('task_started') && !line.includes('turn_context') &&
        !line.includes('function_call') && !line.includes('custom_tool_call')) continue;
    try {
      const { type, payload } = JSON.parse(line);
      if (type === 'turn_context' || (type === 'event_msg' && payload.type === 'task_started')) {
        // Forks copy earlier turns, including their tool calls, into the child file.
        ownTurn = uuid.test(payload.turn_id) && timestamp(payload.turn_id) >= timestamp(thread);
        if (ownTurn && typeof payload.cwd === 'string') cwd = payload.cwd;
      } else if (type === 'event_msg' && payload.type === 'item_completed' && payload.thread_id === thread) {
        file = completedRead(payload.item, cwd) ?? file;
      } else if (ownTurn && type === 'response_item') {
        file = callFile(payload, cwd) ?? file;
      }
    } catch { /* Partial record or unsupported tool arguments. */ }
  }
  return { file, ownTurn, cwd };
}

export function watchWorkerFile(thread: string, cwd: string, active: () => boolean, report: (file: string) => void) {
  if (!uuid.test(thread)) return;
  let filename: string | undefined;
  let offset = 0;
  let last: string | undefined;
  let ownTurn = false;
  async function poll() {
    if (!active()) return;
    try {
      filename ??= await rollout(thread);
      if (!filename) return;
      const handle = await fs.open(filename, 'r');
      try {
        const { size } = await handle.stat();
        if (size < offset) {
          offset = 0;
          ownTurn = false;
        }
        if (size === offset) return;
        // Process appended chunks in order. A large tool result may separate
        // the worker's turn marker from its next read by several megabytes.
        const buffer = Buffer.alloc(Math.min(size - offset, 256 * 1024));
        let candidate: string | undefined;
        while (offset < size && active()) {
          const { bytesRead } = await handle.read(buffer, 0, Math.min(size - offset, buffer.length), offset);
          const end = buffer.subarray(0, bytesRead).lastIndexOf(10) + 1;
          if (!end) {
            if (bytesRead < 256 * 1024) break; // Wait for a partial record.
            offset += bytesRead; // Skip oversized output, never a normal command.
            continue;
          }
          const result = latestWorkerFile(buffer.toString('utf8', 0, end), thread, cwd, ownTurn);
          offset += end;
          ownTurn = result.ownTurn;
          cwd = result.cwd;
          candidate = result.file ?? candidate;
        }
        if (candidate && candidate !== last && active() && (await fs.stat(candidate)).isFile() && active()) {
          last = candidate;
          report(candidate);
        }
      } finally { await handle.close(); }
    } catch { /* The CLI can create or rotate the file between checks. */ }
    finally {
      if (active()) setTimeout(poll, filename ? 400 : 1000).unref();
    }
  }
  void poll();
}
