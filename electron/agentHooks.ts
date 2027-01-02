import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

export interface HookInstallPaths {
  agyHooksPath?: string;
  codexHooksPath?: string;
}

const postIfInJsCode = (route: string, stdout = '') =>
  '[ -n "$JSCODE_HOOK_URL" ] && [ -n "$JSCODE_PTY_ID" ] && ' +
  'curl -s -m 2 --noproxy "*" -o /dev/null -X POST ' +
  '-H "X-JSCode-Secret: $JSCODE_HOOK_SECRET" ' +
  '-H "X-JSCode-Pty: $JSCODE_PTY_ID" --data-binary @- ' +
  `"$JSCODE_HOOK_URL${route}" || true${stdout ? `; ${stdout}` : ''}`;

export const AGY_HOOK_COMMAND = postIfInJsCode('/agy/hook', "printf '{}'");
export const CODEX_HOOK_COMMAND = postIfInJsCode('/codex/hook');

const AGY_HOOK_ENTRY = {
  enabled: true,
  PreToolUse: [
    {
      matcher: '*',
      hooks: [{ type: 'command', command: AGY_HOOK_COMMAND, timeout: 5 }],
    },
  ],
  PostToolUse: [
    {
      matcher: '*',
      hooks: [{ type: 'command', command: AGY_HOOK_COMMAND, timeout: 5 }],
    },
  ],
  Stop: [{ type: 'command', command: AGY_HOOK_COMMAND, timeout: 5 }],
};

const CODEX_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'SubagentStart', 'SubagentStop', 'Interrupt', 'Stop'] as const;

const CODEX_HOOK_GROUP = {
  matcher: '',
  hooks: [{ type: 'command', command: CODEX_HOOK_COMMAND, timeout: 5 }],
};

function defaultAgyHooksPath(): string {
  return path.join(os.homedir(), '.gemini', 'config', 'hooks.json');
}

function defaultCodexHooksPath(): string {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  return path.join(codexHome, 'hooks.json');
}

async function readJsonObject(filePath: string): Promise<Record<string, unknown> | null | 'invalid'> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : 'invalid';
  } catch {
    return 'invalid';
  }
}

async function writeIfChanged(filePath: string, data: Record<string, unknown>): Promise<boolean> {
  const next = `${JSON.stringify(data, null, 2)}\n`;
  const current = await fs.readFile(filePath, 'utf8').catch(() => null);
  if (current === next) return false;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.jscode.tmp`;
  await fs.writeFile(tmp, next, 'utf8');
  await fs.rename(tmp, filePath);
  return true;
}

/** Installs JS Code's hook entry into agy's hooks.json without touching other hooks. */
export async function installAgyHooks(filePath = defaultAgyHooksPath()): Promise<boolean> {
  const existing = await readJsonObject(filePath);
  if (existing === 'invalid') return false;
  const next: Record<string, unknown> = { ...(existing ?? {}), jscode: AGY_HOOK_ENTRY };
  return writeIfChanged(filePath, next);
}

function isJsCodeCodexGroup(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object') return false;
  const hooks = (entry as { hooks?: unknown }).hooks;
  if (!Array.isArray(hooks)) return false;
  return hooks.some(
    (h) =>
      h &&
      typeof h === 'object' &&
      typeof (h as { command?: unknown }).command === 'string' &&
      (h as { command: string }).command.includes('/codex/hook')
  );
}

function hasExactJsCodeCodexGroup(entries: unknown[]): boolean {
  return entries.some((entry) => JSON.stringify(entry) === JSON.stringify(CODEX_HOOK_GROUP));
}

/**
 * Installs JS Code's hook entries into Codex's hooks.json without touching other hooks.
 * Never rewrites the file if the exact entries are already present, preserving Codex hook trust.
 */
export async function installCodexHooks(filePath = defaultCodexHooksPath()): Promise<boolean> {
  const existing = await readJsonObject(filePath);
  if (existing === 'invalid') return false;
  const root: Record<string, unknown> = { ...(existing ?? {}) };
  const rawHooks = root.hooks;
  if (rawHooks !== undefined && (typeof rawHooks !== 'object' || rawHooks === null || Array.isArray(rawHooks))) {
    return false;
  }
  const hooks: Record<string, unknown> = { ...((rawHooks as Record<string, unknown> | undefined) ?? {}) };

  let changed = false;
  for (const event of CODEX_EVENTS) {
    const list = Array.isArray(hooks[event]) ? [...(hooks[event] as unknown[])] : [];
    if (hasExactJsCodeCodexGroup(list)) continue;
    const filtered = list.filter((entry) => !isJsCodeCodexGroup(entry));
    filtered.push(CODEX_HOOK_GROUP);
    hooks[event] = filtered;
    changed = true;
  }

  if (!changed) return false;
  root.hooks = hooks;
  return writeIfChanged(filePath, root);
}

export async function installAgentHooks(paths: HookInstallPaths = {}): Promise<void> {
  if (process.platform === 'win32') return;
  await Promise.all([
    installAgyHooks(paths.agyHooksPath).catch((err) => {
      console.error('Failed to install agy hooks:', err);
    }),
    installCodexHooks(paths.codexHooksPath).catch((err) => {
      console.error('Failed to install codex hooks:', err);
    }),
  ]);
}
