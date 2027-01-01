import type { ImageSession, WorkspacePane } from '../../types';

/** The part of an image pane that says what it shows. */
export type ImageList = Pick<ImageSession, 'paths' | 'index'>;

/** The image pane in this tab that the next image opens in: the focused one, else one on screen. */
export function findReusablePane(
  panes: readonly WorkspacePane[],
  tabId: string,
  focusedId: string | null
): ImageSession | undefined {
  const inTab = panes.filter((p): p is ImageSession => p.kind === 'image' && p.tabId === tabId);
  return (
    inTab.find((p) => p.id === focusedId && !p.minimized) ?? inTab.find((p) => !p.minimized) ?? inTab[0]
  );
}

/** Null when there is nothing to show. */
export function clampList({ paths, index }: ImageList): ImageList | null {
  if (paths.length === 0) return null;
  return { paths, index: Math.min(Math.max(index, 0), paths.length - 1) };
}

/** Stops at both ends. */
export function stepList(list: ImageList, delta: number): ImageList {
  const index = Math.min(Math.max(list.index + delta, 0), list.paths.length - 1);
  return index === list.index ? list : { paths: list.paths, index };
}

function isAtOrInside(filePath: string, target: string): boolean {
  return filePath === target || filePath.startsWith(`${target}/`);
}

/** Follows a renamed file or folder. Returns the same list if nothing in it moved. */
export function renameInList(list: ImageList, oldPath: string, newPath: string): ImageList {
  if (!list.paths.some((p) => isAtOrInside(p, oldPath))) return list;
  return {
    paths: list.paths.map((p) => (isAtOrInside(p, oldPath) ? newPath + p.slice(oldPath.length) : p)),
    index: list.index,
  };
}

/** Drops a trashed file or folder, and returns null once no image is left. */
export function trashFromList(list: ImageList, trashedPath: string): ImageList | null {
  const kept = list.paths.filter((p) => !isAtOrInside(p, trashedPath));
  if (kept.length === list.paths.length) return list;
  // The image on screen stays. If it was trashed, the next one takes its place.
  const keptBefore = list.paths.slice(0, list.index).filter((p) => !isAtOrInside(p, trashedPath));
  return clampList({ paths: kept, index: keptBefore.length });
}
