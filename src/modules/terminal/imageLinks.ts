import type { IBufferLine, ILink, ILinkProvider, Terminal } from '@xterm/xterm';
import { isImagePath } from '../../images.ts';

export interface ImageLinkOptions {
  /** The folder relative paths start from. */
  cwd: () => string;
  homeDir: () => string;
  open: (path: string) => void;
}

const MAX_CELLS = 4096;
const ANCHORED = /^(?:\/(?!\/)|~\/|\.\.?\/|file:\/\/)/;
const EXTENSION = /\.[a-z0-9]{2,5}(?![\w-])/gi;
const AFTER_IMAGE = /^(?:$|[,;:)\]}*。，、）」→]|[.!?]+(?![A-Za-z0-9]))/;
const SCREENSHOT = /^(?:[^\s]*\/)?(?:Screenshot|Screen Shot|CleanShot) /;
const SCREENSHOT_TAIL = /^(?:\d{1,2}\.\d{2}\.\d{2}\W*)?(?:[AP]M)?\.\w+$/i;
const SCRIPT = /\.(?:sh|[cm]?[jt]s|py|rb)$/i;
const DOMAIN = /^(?:www\.|[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|io|dev|app|ai|co)\/)/i;

interface Cell {
  x: number;
  y: number;
  width: number;
}

interface Join {
  index: number;
  indented: boolean;
}

interface Block {
  text: string;
  cells: Cell[];
  /** Where a row filled to its edge meets the next, separately printed row. */
  joins: Join[];
  cutStart: boolean;
  cutEnd: boolean;
}

interface Match {
  start: number;
  end: number;
  path: string;
}

export function createImageLinkProvider(term: Terminal, options: ImageLinkOptions): ILinkProvider {
  return {
    provideLinks(y, callback) {
      const block = readBlock(term, y - 1);
      if (!block) return callback(undefined);
      const links: ILink[] = [];
      for (const match of findImages(block, options)) {
        const first = block.cells[match.start];
        const last = block.cells[match.end - 1];
        if (first.y > y || last.y < y) continue;
        links.push({
          range: {
            start: { x: first.x, y: first.y },
            end: { x: last.x + last.width - 1, y: last.y },
          },
          text: block.text.slice(match.start, match.end),
          // xterm also calls this after a right click, or a drag that selected part of the path.
          activate: (event) => {
            if (event.button === 0 && !term.hasSelection()) options.open(match.path);
          },
        });
      }
      callback(links.length ? links : undefined);
    },
  };
}

function isFull(line: IBufferLine, cols: number): boolean {
  const last = line.getCell(cols - 1);
  return !!last && (last.getWidth() === 0 || last.getChars().trim() !== '');
}

function indentOf(line: IBufferLine, cols: number): number {
  let x = 0;
  while (x < cols && !line.getCell(x)?.getChars().trim()) x++;
  return x;
}

function readBlock(term: Terminal, row: number): Block | null {
  const buffer = term.buffer.active;
  const cols = term.cols;
  if (!buffer.getLine(row)) return null;

  const continues = (y: number): boolean => {
    const line = buffer.getLine(y);
    const previous = buffer.getLine(y - 1);
    if (!line || !previous) return false;
    return line.isWrapped || (isFull(previous, cols) && indentOf(line, cols) < cols);
  };
  const reach = Math.max(2, Math.floor(MAX_CELLS / 2 / cols));
  let top = row;
  let bottom = row;
  while (row - top < reach && continues(top)) top--;
  while (bottom - row < reach && continues(bottom + 1)) bottom++;

  const block: Block = {
    text: '',
    cells: [],
    joins: [],
    cutStart: continues(top),
    cutEnd: continues(bottom + 1),
  };
  for (let y = top; y <= bottom; y++) {
    const line = buffer.getLine(y)!;
    let x = 0;
    if (y > top && !line.isWrapped) {
      x = indentOf(line, cols);
      block.joins.push({ index: block.text.length, indented: x > 0 });
    }
    const next = y < bottom ? buffer.getLine(y + 1) : undefined;
    for (; x < cols; x++) {
      const cell = line.getCell(x);
      if (!cell || cell.getWidth() === 0) continue;
      const chars = cell.getChars();
      // A wide character that did not fit leaves an empty cell behind.
      if (!chars && x === cols - 1 && next?.isWrapped && next.getCell(0)?.getWidth() === 2) continue;
      const text = chars || ' ';
      for (let i = 0; i < text.length; i++) {
        block.cells.push({ x: x + 1, y: y + 1, width: cell.getWidth() });
      }
      block.text += text;
    }
  }
  return block;
}

const isSpace = (char: string | undefined): boolean => char === ' ' || char === '\t' || char === '\u00a0';
const isWord = (char: string | undefined): boolean => !!char && /[\p{L}\p{N}]/u.test(char);

function isDelimiter(text: string, i: number): boolean {
  const char = text[i];
  if (isSpace(char) || '"`<>|'.includes(char)) return true;
  if (char === "'") return !(isWord(text[i - 1]) && isWord(text[i + 1]));
  return char >= '\u2500' && char <= '\u257f';
}

function findImages(block: Block, options: ImageLinkOptions): Match[] {
  const { text } = block;
  const matches: Match[] = [];
  const unclosed = new Set<string>();
  // Ends of quoted text with spaces whose last word may be only part of a name.
  const unsureEnds = new Set<number>();

  // Returns where to go on reading, or null if the text up to the closer is not one path.
  const readSpaced = (open: number, closer: string): number | null => {
    if (unclosed.has(closer)) return null;
    const close = text.indexOf(closer, open + 1);
    if (close < 0) {
      unclosed.add(closer);
      return null;
    }
    const content = text.slice(open + 1, close);
    if (content.length > 1024 || !/[^\\] /.test(content) || !endsInImage(content)) return null;
    if (/\.\w{2,5}[,;]? /.test(content) && hasInnerImage(content)) return null;
    const joined = block.joins.some((join) => join.index > open && join.index <= close);
    const command = / (?:\/|~\/|\.\.?\/|-)/.test(content) || SCRIPT.test(content.split(' ', 1)[0]);
    const firstWord = content.split(' ', 1)[0];
    const isPath =
      SCREENSHOT.test(content) ||
      ANCHORED.test(content) ||
      (closer !== ')' && /^[\w.@-]+\//.test(firstWord));
    const path = !joined && !command && isPath && !isSpace(content[0]) ? resolve(content, options) : null;
    if (path) {
      matches.push({ start: open + 1, end: close, path });
      return close + 1;
    }
    if (closer !== ')' || joined) unsureEnds.add(close);
    return null;
  };

  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (isDelimiter(text, i)) {
      const opens = '"\'`<'.includes(char) && !isWord(text[i - 1]);
      i = (opens ? readSpaced(i, char === '<' ? '>' : char) : null) ?? i + 1;
      continue;
    }

    const start = i;
    let after: number | null = null;
    while (i < text.length && !isDelimiter(text, i)) {
      if (text[i] === '\\' && i + 1 < text.length) {
        i += 2;
        continue;
      }
      if (text[i] === '(' && !/(?:^|\W)(?:Bash|Shell)$/.test(text.slice(Math.max(0, i - 6), i))) {
        after = readSpaced(i, ')');
        if (after !== null) break;
      }
      i++;
    }
    if (after !== null) {
      i = after;
      continue;
    }
    readToken(block, start, Math.min(i, text.length), unsureEnds, options, matches);
  }
  return matches;
}

function endsInImage(path: string): boolean {
  return /[^/.\s]\.[a-z0-9]{2,5}$/i.test(path.slice(-8)) && isImagePath(path);
}

function hasInnerImage(content: string): boolean {
  for (const word of content.split(' ').slice(0, -1)) {
    if (endsInImage(word.replace(/[,;]$/, ''))) return true;
  }
  return false;
}

function readToken(
  block: Block,
  tokenStart: number,
  tokenEnd: number,
  unsureEnds: Set<number>,
  options: ImageLinkOptions,
  matches: Match[],
): void {
  const { text } = block;
  let start = tokenStart;

  // Settle each row join inside the token: separate words, one path, or unsure.
  for (const join of block.joins) {
    if (join.index <= start || join.index >= tokenEnd) continue;
    const head = text.slice(start, join.index);
    const tail = text.slice(join.index, tokenEnd);
    const plain = head.slice(candidateStart(head));
    if (head.includes('://') && !plain.startsWith('file://')) return;
    if (endsInImage(head) || /^(?:~|\.\.?)\//.test(tail)) {
      readSegment(block, start, join.index, unsureEnds, options, matches);
      start = join.index;
    } else if (!join.indented || !ANCHORED.test(plain) || tail.startsWith('/')) {
      return;
    }
  }
  readSegment(block, start, tokenEnd, unsureEnds, options, matches);
}

function readSegment(
  block: Block,
  segmentStart: number,
  segmentEnd: number,
  unsureEnds: Set<number>,
  options: ImageLinkOptions,
  matches: Match[],
): void {
  const { text } = block;
  const segment = text.slice(segmentStart, segmentEnd);
  if (segment.length > 2048) return;
  let from = 0;
  for (const found of segment.matchAll(EXTENSION)) {
    const end = found.index + found[0].length;
    const raw = segment.slice(from, end);
    if (!endsInImage(raw)) continue;
    const rest = segment.slice(end, end + 8);
    if (!AFTER_IMAGE.test(rest)) continue;
    if (/:\/\//.test(raw.replace(/file:\/\//, ''))) return;

    const offset = candidateStart(raw);
    const start = segmentStart + from + offset;
    const candidate = raw.slice(offset);
    from = end + (/^[,;:)\]}*。，、）」→]/.test(rest) ? 1 : 0);

    if (rest.startsWith('](')) continue;
    if (block.cutStart && start === 0) continue;
    if (block.cutEnd && segmentStart + end === text.length) continue;
    if (raw[offset - 1] === '*' && !rest.startsWith('*')) continue;
    if (!ANCHORED.test(candidate)) {
      if (unsureEnds.has(segmentStart + end)) continue;
      if (isSpace(text[start - 1]) && SCREENSHOT_TAIL.test(candidate)) continue;
      if (/^[-~/]/.test(candidate) || DOMAIN.test(candidate)) continue;
    }
    if (/[*?$[\]{}…]|^\.{3}|\\[A-Za-z0-9]/.test(candidate)) continue;
    if (hasUnmatchedClose(candidate)) continue;
    if (candidate.replace(/^file:\/\//, '').includes(':')) continue;

    const path = resolve(candidate.replace(/\\(.)/g, '$1'), options);
    if (path) matches.push({ start, end: segmentStart + end, path });
  }
}

/** Skips opening brackets, `Read(`, `](`, `--out=` and bold markers before a path. */
function candidateStart(raw: string): number {
  const open: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\') i++;
    else if ('([{'.includes(raw[i])) open.push(i);
    else if (')]}'.includes(raw[i])) open.pop();
  }
  let start = open.length ? open[open.length - 1] + 1 : 0;
  start += /^(?:--?[\w-]+=|\w+=)?\**/.exec(raw.slice(start))![0].length;
  return start;
}

function hasUnmatchedClose(path: string): boolean {
  let depth = 0;
  for (const char of path) {
    if (char === '(') depth++;
    else if (char === ')' && --depth < 0) return true;
  }
  return false;
}

function resolve(path: string, { cwd, homeDir }: ImageLinkOptions): string | null {
  if (path.startsWith('file://')) {
    const rest = path.slice(7).replace(/^localhost(?=\/)/, '');
    if (!rest.startsWith('/')) return null;
    try {
      return normalize(decodeURIComponent(rest));
    } catch {
      return null;
    }
  }
  if (path.startsWith('/')) return normalize(path);
  if (path.startsWith('~/')) return homeDir() ? normalize(homeDir() + path.slice(1)) : null;
  return cwd() ? normalize(`${cwd()}/${path}`) : null;
}

function normalize(path: string): string {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return `/${parts.join('/')}`;
}
