/** One screen row, by column. The second column of a wide character is an empty string. */
export interface Row {
  cells: string[];
  /** Columns in faint text: placeholders and suggestions, which the user did not type. */
  faint: boolean[];
  /** Continues the row above because the line was too long. */
  wrapped: boolean;
}

/** What the row of a shell prompt held on each side of the cursor before anything was typed. */
export interface PromptStart {
  before: string;
  after: string;
}

export interface PromptInput {
  start: { row: number; col: number };
  /** `col` is the column after the last character. */
  end: { row: number; col: number };
  text: string;
}

const RULE_RE = /^\s*[╭┌├╰└]?─{8,}/;
const PROMPT_RE = /^\s*(?:[│┃]\s*)?[❯›>!#]\s/;

const textOf = (row: Row) => row.cells.join('');

/** The typed text from `col` of the first row, and `laterCol` of the others. Null if nothing is typed. */
function typedText(
  rows: Row[],
  first: number,
  last: number,
  col: number,
  laterCol = col,
  after = ''
): PromptInput | null {
  let end: PromptInput['end'] | null = null;
  let text = '';
  let skipped = '';
  for (let r = first; r <= last; r++) {
    const row = rows[r];
    const from = r === first ? col : row.wrapped ? 0 : laterCol;
    let to = row.cells.length;
    if (r < last && rows[r + 1].wrapped) {
      // Full to the edge, so a space there was typed.
      text += skipped + row.cells.slice(from).join('');
      skipped = '';
      end = { row: r, col: to };
      continue;
    }
    // A prompt's right-hand side, or the right border of a box.
    const side = r === first && after.trim() ? after.trim() : '│';
    const line = textOf(row).trimEnd();
    if (line.endsWith(side)) {
      const length = side.length;
      while (row.cells.slice(0, to).join('').trimEnd().length > line.length - length) to--;
    }
    while (to > from && (row.faint[to - 1] || !row.cells[to - 1].trim())) {
      // The empty half of a wide character belongs to the character before it.
      if (row.cells[to - 1] === '' && row.cells[to - 2]?.trim() && !row.faint[to - 2]) break;
      to--;
    }
    if (r > first && !row.wrapped) skipped += '\n';
    if (to <= from) continue;
    text += skipped + row.cells.slice(from, to).join('').replace(/\u00a0/g, ' ');
    skipped = '';
    end = { row: r, col: to };
  }
  return end && { start: { row: first, col }, end, text };
}

/** The prompt box of an agent: "❯ text" between two lines (claude, agy), or "› text" on its own (codex). */
export function findAgentInput(rows: Row[]): PromptInput | null {
  const startCol = (row: Row) => {
    const match = PROMPT_RE.exec(textOf(row));
    return match && match[0].length;
  };
  let bottom = -1;
  for (let r = rows.length - 1; r >= 0; r--) {
    if (!RULE_RE.test(textOf(rows[r]))) continue;
    const col = bottom > r + 1 ? startCol(rows[r + 1]) : null;
    if (col !== null) return typedText(rows, r + 1, bottom - 1, col);
    bottom = r;
  }
  for (let r = rows.length - 1; r >= 0; r--) {
    const col = startCol(rows[r]);
    if (col === null) continue;
    let last = r;
    while (last + 1 < rows.length && textOf(rows[last + 1]).trim()) last++;
    return typedText(rows, r, last, col);
  }
  return null;
}

/** The command being typed at a shell prompt: from the nearest row above the cursor that starts like the prompt did. */
export function findShellInput(rows: Row[], cursorRow: number, prompt: PromptStart): PromptInput | null {
  let first = cursorRow;
  while (first >= 0 && !textOf(rows[first]).startsWith(prompt.before)) first--;
  if (first < 0) return null;
  // zsh wraps long lines itself, so the terminal does not know: a row that is full goes on in the next one.
  const side = prompt.after.trim();
  const isFull = (r: number) =>
    !(r === first && side && textOf(rows[r]).trimEnd().endsWith(side)) &&
    rows[r].cells.slice(-2).some((cell) => cell.trim());
  const command = rows.map((row, r) => (r > first && isFull(r - 1) ? { ...row, wrapped: true } : row));
  let last = cursorRow;
  while (command[last + 1]?.wrapped) last++;
  let col = 0;
  while (command[first].cells.slice(0, col).join('').length < prompt.before.length) col++;
  // Later rows of a command start at the left edge.
  return typedText(command, first, last, col, 0, prompt.after);
}
