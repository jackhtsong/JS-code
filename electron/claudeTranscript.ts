import { promises as fsp } from 'fs';
import * as os from 'os';
import * as path from 'path';

const BACKUP_DIR = path.join(os.homedir(), '.js-code', 'chat-backups');
const ADD_DIR_MARK = '<command-name>/add-dir</command-name>';
const LINK_FIELDS = ['parentUuid', 'logicalParentUuid', 'leafUuid'] as const;

type Entry = Record<string, unknown>;

function textOf(entry: Entry | undefined): string {
  const message = entry?.message as { content?: unknown } | undefined;
  const content = message?.content ?? entry?.content;
  return typeof content === 'string' ? content : '';
}

/**
 * Drop each `/add-dir` command from a Claude transcript: the command, the note before it and its
 * result. Entries form a chain through parentUuid, so the ones that follow are linked to whatever
 * came before. All other lines stay byte for byte. Null if there is nothing to drop.
 */
export function withoutAddDir(jsonl: string): { text: string; hasMessages: boolean } | null {
  if (!jsonl.includes(ADD_DIR_MARK)) return null;
  const lines = jsonl.split('\n');
  const entries = lines.map((line) => (line.trim() ? (JSON.parse(line) as Entry) : null));

  const byId = new Map<unknown, Entry>();
  const children = new Map<unknown, Entry[]>();
  for (const e of entries) {
    if (!e?.uuid) continue;
    byId.set(e.uuid, e);
    children.set(e.parentUuid, [...(children.get(e.parentUuid) ?? []), e]);
  }

  const dropped = new Set<unknown>();
  for (const e of byId.values()) {
    if (e.type !== 'user' || !textOf(e).startsWith(ADD_DIR_MARK)) continue;
    dropped.add(e.uuid);
    for (const child of children.get(e.uuid) ?? []) {
      if (textOf(child).startsWith('<local-command-std')) dropped.add(child.uuid);
    }
    const note = byId.get(e.parentUuid);
    if (
      note?.isMeta &&
      textOf(note).startsWith('<local-command-caveat>') &&
      children.get(note.uuid)?.length === 1
    ) {
      dropped.add(note.uuid);
    }
  }
  if (dropped.size === 0) return null;

  const keptAncestor = (id: unknown): unknown => {
    let current = id;
    while (dropped.has(current)) current = byId.get(current)?.parentUuid ?? null;
    return current;
  };

  const out: string[] = [];
  let hasMessages = false;
  entries.forEach((e, i) => {
    if (!e) {
      out.push(lines[i]);
      return;
    }
    if (dropped.has(e.uuid) || dropped.has(e.messageId)) return;
    if (e.type === 'assistant') hasMessages = true;
    const relinked: Entry = {};
    for (const field of LINK_FIELDS) {
      if (dropped.has(e[field])) relinked[field] = keptAncestor(e[field]);
    }
    if (relinked.leafUuid === null) return;
    out.push(Object.keys(relinked).length > 0 ? JSON.stringify({ ...e, ...relinked }) : lines[i]);
  });
  return { text: out.join('\n'), hasMessages };
}

/**
 * Remove `/add-dir` commands from a saved chat, keeping a copy of the original in
 * ~/.js-code/chat-backups. Only call this once Claude has exited. Returns false if nothing else was
 * in the chat, so there is nothing to resume. On any problem the chat is left as it is.
 */
export async function cleanTranscript(file: string): Promise<boolean> {
  const temp = `${file}.jscode-tmp`;
  try {
    const before = await fsp.stat(file);
    const cleaned = withoutAddDir(await fsp.readFile(file, 'utf8'));
    if (!cleaned) return true;
    if (!cleaned.hasMessages) return false;

    await fsp.mkdir(BACKUP_DIR, { recursive: true, mode: 0o700 });
    await fsp.copyFile(file, path.join(BACKUP_DIR, path.basename(file)));
    await fsp.writeFile(temp, cleaned.text, { mode: before.mode & 0o777 });
    const now = await fsp.stat(file);
    if (now.mtimeMs !== before.mtimeMs || now.size !== before.size) {
      throw new Error('the chat changed while it was being cleaned');
    }
    await fsp.rename(temp, file);
  } catch (err) {
    console.error('Could not remove /add-dir from the chat:', err);
    await fsp.rm(temp, { force: true }).catch(() => {});
  }
  return true;
}
