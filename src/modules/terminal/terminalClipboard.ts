/**
 * Pasted text may hold an end-of-paste code, after which the shell runs the rest as if it were typed.
 * Show escape characters as a symbol instead of sending them.
 */
export function sanitizePaste(text: string): string {
  return text.replace(/[\x1b\x9b]/g, '\u241b');
}

/** The text a program asks to put on the clipboard with OSC 52. Null for a request to read it, which is refused. */
export function decodeOsc52(data: string): string | null {
  const payload = data.slice(data.indexOf(';') + 1);
  if (!payload || payload === '?') return null;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(payload), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}
