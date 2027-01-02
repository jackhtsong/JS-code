const MAX_PREVIEW = 4000;

const mark = (sign: string, text: string) => text.split('\n').map((line) => `${sign} ${line}`).join('\n');

/** The file and what changes in it, for a permission request. */
export function editPreview(file: string, before: unknown, after: unknown): string {
  const change = [
    typeof before === 'string' && before ? mark('-', before) : '',
    typeof after === 'string' && after ? mark('+', after) : '',
  ]
    .filter(Boolean)
    .join('\n');
  return clipPreview(change ? `${file}\n\n${change}` : file);
}

export function clipPreview(text: string): string {
  return text.length > MAX_PREVIEW ? `${text.slice(0, MAX_PREVIEW)}\n… (the rest is not shown)` : text;
}
