import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { ChatTurnEvent } from '../chat/types';
import type { OverseerSpawnRequest } from '../mcp/overseerTools';

type Status = 'pending' | 'launching' | 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
export interface Task {
  id: string;
  request: OverseerSpawnRequest;
  status: Status;
  attempts: number;
  result: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export class TaskQueue {
  private db: DatabaseSync;
  private active = new Map<string, { id: string; turn: number; text: string; error?: string }>();
  onFinished?: (task: Task) => void;

  constructor(filename: string) {
    this.db = new DatabaseSync(filename);
    // Only one main process may recover this queue.
    this.db.exec(`
      PRAGMA locking_mode=EXCLUSIVE;
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY, requestId TEXT UNIQUE, agentId TEXT UNIQUE,
        request TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER DEFAULT 0,
        result TEXT, error TEXT, createdAt INTEGER, updatedAt INTEGER
      );
      CREATE INDEX IF NOT EXISTS task_status ON tasks(status);
    `);
    this.db.prepare("UPDATE tasks SET status='interrupted', error='App exited before completion', updatedAt=? WHERE status IN ('launching','running')").run(Date.now());
  }

  private decode(row?: Record<string, unknown>): Task | undefined {
    if (!row) return;
    return { ...row, request: JSON.parse(String(row.request)) } as Task;
  }

  get(id: string) {
    return this.decode(this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id));
  }

  list() {
    return this.db.prepare('SELECT id,agentId,status,attempts,createdAt,updatedAt FROM tasks ORDER BY rowid DESC LIMIT 100').all();
  }

  enqueue(request: OverseerSpawnRequest, requestId?: string): Task {
    if (requestId) {
      const old = this.decode(this.db.prepare('SELECT * FROM tasks WHERE requestId=?').get(requestId));
      if (old) {
        const prior = old.request;
        if (prior.prompt !== request.prompt || prior.cwd !== request.cwd || prior.cli !== request.cli ||
            prior.role !== request.role || prior.model !== request.model || prior.mode !== request.mode) {
          throw new Error('requestId already used for a different task');
        }
        return old;
      }
    }
    const now = Date.now();
    const id = randomUUID();
    this.db.prepare(`INSERT INTO tasks (id,requestId,agentId,request,status,createdAt,updatedAt)
      VALUES (?,?,?,?,'pending',?,?)`).run(id, requestId || null, request.agentId, JSON.stringify(request), now, now);
    return this.get(id)!;
  }

  claimNext(limit = 4) {
    return this.decode(this.db.prepare(`UPDATE tasks SET status='launching', attempts=attempts+1, updatedAt=?
      WHERE rowid=(SELECT rowid FROM tasks WHERE status='pending' ORDER BY rowid LIMIT 1)
      AND (SELECT count(*) FROM tasks WHERE status IN ('launching','running')) < ?
      RETURNING *`).get(Date.now(), limit));
  }

  retry(id: string) {
    const task = this.get(id);
    if (task?.status !== 'launching') return;
    if (task.attempts >= 3) return this.finish(id, 'failed', 'Window unavailable');
    this.db.prepare("UPDATE tasks SET status='pending', updatedAt=? WHERE id=?").run(Date.now(), id);
  }

  running(agentId: string) {
    return this.active.has(agentId);
  }

  accept(agentId: string, turn: number, prompt: string) {
    if (!agentId.startsWith('task_')) return true;
    const task = this.decode(this.db.prepare('SELECT * FROM tasks WHERE agentId=?').get(agentId));
    if (!task) return false;
    if (task.status === 'launching') return this.start(agentId, turn, prompt);
    // A delayed initial prompt must never execute after cancellation or timeout.
    if (task.status === 'pending' || task.status === 'interrupted') return false;
    if (task.status === 'cancelled' && task.request.prompt === prompt) return false;
    return task.status !== 'running';
  }

  start(agentId: string, turn: number, prompt: string) {
    const task = this.decode(this.db.prepare("SELECT * FROM tasks WHERE agentId=? AND status='launching'").get(agentId));
    if (!task || task.request.prompt !== prompt) return false;
    this.db.prepare("UPDATE tasks SET status='running', updatedAt=? WHERE id=?").run(Date.now(), task.id);
    this.active.set(agentId, { id: task.id, turn, text: '' });
    return true;
  }

  stop(agentId: string) {
    const row = this.db.prepare("SELECT id FROM tasks WHERE agentId=? AND status IN ('running','launching')").get(agentId);
    if (row) this.finish(String(row.id), 'cancelled', 'Agent stopped or closed');
  }

  finish(id: string, status: Exclude<Status, 'pending' | 'launching' | 'running'>, error: string | null, result: string | null = null) {
    const task = this.decode(this.db.prepare(`UPDATE tasks SET status=?, error=?, result=?, updatedAt=?
      WHERE id=? AND status IN ('pending','launching','running') RETURNING *`).get(status, error, result, Date.now(), id));
    if (!task) return;
    this.active.delete(task.request.agentId);
    this.onFinished?.(task);
  }

  onEvent(event: ChatTurnEvent) {
    const run = this.active.get(event.id);
    if (!run || run.turn !== event.turn) return;
    if (event.type === 'assistant_delta') run.text += event.text;
    if (event.type === 'tool_use' && !event.parentToolId) run.text = '';
    if (event.type === 'error') run.error = event.message;
    if (event.type === 'exit') {
      const error = run.error || (event.exitCode !== 0 ? 'CLI exited with code ' + event.exitCode : null);
      this.finish(run.id, error ? 'failed' : 'completed', error, run.text);
    }
  }

  interruptAll() {
    this.active.clear();
    this.db.prepare("UPDATE tasks SET status='interrupted', error='Window closed or reloaded', updatedAt=? WHERE status IN ('launching','running')").run(Date.now());
  }

  close() { this.db.close(); }
}
