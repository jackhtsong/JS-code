// Path helpers for the renderer, which has no Node 'path' module. Paths come from the main
// process in the OS's own format, so accept both '/' (macOS, Linux) and '\' (Windows).

function lastSeparator(p: string): number {
  return Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
}

/** Removes trailing separators: '/a/b/' -> '/a/b', 'C:\a\' -> 'C:\a'. */
export function trimTrailingSep(p: string): string {
  return p.replace(/[\\/]+$/, '');
}

/** Last segment of a path: 'C:\Users\me\project' -> 'project'. */
export function basename(p: string): string {
  const trimmed = trimTrailingSep(p);
  return trimmed.slice(lastSeparator(trimmed) + 1) || p;
}

/** Parent directory: '/a/b' -> '/a', '/a' -> '/', 'C:\a' -> 'C:\'. */
export function dirname(p: string): string {
  const trimmed = trimTrailingSep(p);
  const idx = lastSeparator(trimmed);
  if (idx < 0) return p;
  if (idx === 0) return trimmed[0];
  const parent = trimmed.slice(0, idx);
  // A bare drive ('C:') is not a directory path; keep its separator.
  return /^[A-Za-z]:$/.test(parent) ? parent + trimmed[idx] : parent;
}

/** Shows paths under the home directory as '~/...' (or '~\...' on Windows). */
export function formatShortPath(fullPath: string, homeDir: string): string {
  const home = trimTrailingSep(homeDir);
  if (!home) return fullPath;
  if (fullPath === home) return '~';
  const next = fullPath[home.length];
  if (fullPath.startsWith(home) && (next === '/' || next === '\\')) {
    return `~${fullPath.slice(home.length)}`;
  }
  return fullPath;
}
