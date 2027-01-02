import * as path from 'path';

export type AgentCli = 'claude' | 'codex' | 'agy';

const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[@-Z\\-_]|[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]/g;

export function stripAnsi(text: string): string {
  return text
    // Claude Code moves the cursor right instead of printing spaces between words.
    .replace(/\x1b\[\d*C/g, ' ')
    .replace(ANSI_RE, '')
    .replace(/\r+$/, '')
    .split(/\r*\n/)
    .map((line) => line.slice(line.lastIndexOf('\r') + 1))
    .join('\n');
}

export function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}
