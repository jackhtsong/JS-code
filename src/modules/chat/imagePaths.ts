/** Keep in step with IMAGE_EXTENSIONS in src/images.ts. */
const EXT = '(?:png|jpe?g|gif|webp)';
const IMAGE_RE = new RegExp(`\\.${EXT}$`, 'i');
const MAX_IMAGES = 12;

function resolve(raw: string, cwd: string): string | null {
  let target = raw.trim();
  if (/^file:\/\//i.test(target)) {
    try {
      target = decodeURIComponent(target.slice('file://'.length));
    } catch {
      return null;
    }
  }
  // Images on the web are never loaded, and a home folder can't be resolved here.
  if (!IMAGE_RE.test(target) || /^[a-z][a-z\d+.-]*:/i.test(target) || target.startsWith('~')) return null;
  return target.startsWith('/') ? target : `${cwd.replace(/\/$/, '')}/${target.replace(/^(\.\/)+/, '')}`;
}

/** The image files a message names, as absolute paths, in the order they appear. Some may not exist. */
export function imagePathsIn(text: string, cwd: string): string[] {
  const patterns = [
    /\]\(<?([^)>\n]+)>?\)/g,
    /`([^`\n]+)`/g,
    new RegExp(`(?:^|[\\s"'(])(/[^\\s"'\`)]+\\.${EXT})(?![\\w/])`, 'gi'),
  ];
  const found = patterns.flatMap((pattern) =>
    [...text.matchAll(pattern)].map((m) => ({ index: m.index, path: resolve(m[1], cwd) }))
  );
  found.sort((a, b) => a.index - b.index);
  const paths = found.map((f) => f.path).filter((p): p is string => p !== null);
  return [...new Set(paths)].slice(0, MAX_IMAGES);
}

/** The images among the files an agent's tools were given. */
export function toolImages(tools: { inputSummary: string }[] | undefined, cwd: string): string[] {
  const paths = (tools ?? [])
    // A summary with spaces is a command, unless it is an absolute path.
    .filter((t) => /^(\/[^\n|;&<>]+|\S+)$/.test(t.inputSummary))
    .map((t) => resolve(t.inputSummary, cwd))
    .filter((p): p is string => p !== null);
  return [...new Set(paths)].slice(0, MAX_IMAGES);
}

/** Splits off the images the composer put on lines of their own around the message. */
export function splitAttachedImages(text: string): { images: string[]; text: string } {
  const images: string[] = [];
  const rest = text.split('\n').filter((line) => {
    if (!line.startsWith('/') || !IMAGE_RE.test(line)) return true;
    images.push(line);
    return false;
  });
  return images.length > 0 ? { images, text: rest.join('\n').trim() } : { images, text };
}
