import * as path from 'node:path';
import { parse } from 'shell-quote';

// Relative operands in chat are resolved against the pane by the sidebar.
function resolveOperand(cwd: string, file: string) {
  return path.isAbsolute(file) ? file : path.join(cwd, file);
}

export function inputPath(input: unknown, cwd = ''): string | undefined {
  if (!input || typeof input !== 'object') return;
  const args = input as Record<string, unknown>;
  const base = args.Cwd ?? args.workdir ?? args.cwd;
  if (typeof base === 'string' && base) cwd = resolveOperand(cwd, base);
  for (const key of ['file_path', 'notebook_path', 'AbsolutePath', 'TargetFile', 'Path', 'path']) {
    const file = args[key];
    if (typeof file === 'string' && file) return resolveOperand(cwd, file);
  }
  const command = args.command ?? args.CommandLine ?? args.cmd;
  if (typeof command === 'string') return commandFile(command, cwd);
}

// Parse literal file operands only. Never execute commands from a transcript.
export function commandFile(command: string, cwd = ''): string | undefined {
  if (command.length > 16384 || /[\n`]|\$\(/.test(command)) return;
  let words: string[] = [];
  let file: string | undefined;
  function inspect() {
    const [name, ...args] = words;
    const last = args.at(-1);
    if (!last || last.startsWith('-') || last.includes('$')) return;
    if (name === 'cd') cwd = resolveOperand(cwd, last);
    else if (/^(cat|head|tail|less|more|nl|bat|wc|sed|awk|rg|grep)$/.test(path.basename(name))) {
      if (/^(sed|awk|rg|grep)$/.test(name) && args.filter(a => !a.startsWith('-')).length < 2) return;
      file = resolveOperand(cwd, last);
    }
  }
  let tokens;
  try { tokens = parse(command, key => '$' + key); } catch { return; }
  for (const token of tokens) {
    if (typeof token === 'string') words.push(token);
    else if ('op' in token && [';', '&&', '|'].includes(token.op)) {
      inspect();
      words = [];
    } else return;
  }
  inspect();
  return file;
}

export function countedFile(script: string, output: unknown, cwd = ''): string | undefined {
  // A shell variable hides the operand until wc prints the resolved name.
  // Never interpret arbitrary command output as a path.
  if (/(?:^|[;&|])\s*(?:\/usr\/bin\/)?wc\s+-[clmw]+\s/.test(script) && typeof output === 'string') {
    const match = /^[ \t]*\d+(?:[ \t]+\d+){0,3}[ \t]+([^\r\n]+)\r?\n?$/.exec(output);
    if (match) return resolveOperand(cwd, match[1]);
  }
}
