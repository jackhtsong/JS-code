# Git diff and Repo Graph

The sidebar marks changed files, and a user can open any of them as a diff. A Repo Graph draws a folder's files as cards joined by their calls and imports, and finds circular dependencies, unused files and callers.

## Sub-features

- `diff-open` shows a modified or untracked file's changes.
- `diff-refresh` picks up later edits.
- `graph-open` scans a folder and draws it.
- `graph-lens` filters to unused files or cycles.
- `graph-search` finds a function and shows who calls it.
- `graph-stale` offers a refresh when files change.

## How to get to it (user POV)

- Diff: right-click a changed file (yellow or green dot) and choose `View git diff`, or use the diff button in [Audit](./audit.md).
- Graph: right-click any folder and choose `Open graph from this directory`. A folder card in a graph has the same entry.
- In a graph: the `All`, `Impact`, `Cycles` and `Unused` buttons, and `Find a file or function`.

## Driving it with jsc

Preconditions: fresh launch, doctor passes.

- **Untracked diff.** `jsc click text=fixture --in .sidebar-tree`, `jsc wait text=src --in .sidebar-tree`, `jsc click text=notes.md --in .sidebar-tree --right`, `jsc click 'text=View git diff'`. The content shows as added: `jsc wait css=.diff-line.add --contains 'untracked note'`. Close it: `jsc click 'title=Close diff'`.
- **Modified diff.** `jsc click text=src --in .sidebar-tree`, `jsc wait text=format.ts --in .sidebar-tree`, `jsc click text=format.ts --in .sidebar-tree --right`, `jsc click 'text=View git diff'`. Both sides show: `jsc wait css=.diff-line.del --contains 'text.toUpperCase();'` and `jsc wait css=.diff-line.add --contains '!'`. Capture it: `jsc shot diff`.
- **Refresh the diff.** Change the file outside the app: `printf 'export const more = 1;\n' >> "$(jsc info project)/src/format.ts"`. Then `jsc click 'title=Refresh diff'` and `jsc wait css=.diff-line.add --contains 'more = 1'`.
- **Open from the diff.** `jsc click 'title=Open file in editor'` and `jsc wait css=.cm-content --contains shout`.
- **Graph.** `jsc click text=fixture --in .sidebar-tree --right` and `jsc click 'text=Open graph from this directory'`. All six source files are drawn: `jsc wait css=.graph-card --timeout 15000` and `jsc count css=.graph-card | grep -x 6`. Give it room: `jsc click title=Maximize --in .graph-pane`. Capture it: `jsc shot graph`.
- **Unused.** `jsc click 'text^=Unused' --in '[aria-label="What to look at"]'`. The others dim and only the orphan stays lit: `jsc wait css=.graph-card.dimmed` and `jsc attr 'css=.graph-card:not(.dimmed)' title | grep -x src/orphan.ts`.
- **Cycles.** `jsc click 'text^=Cycles' --in '[aria-label="What to look at"]'`. Only the two cycle files are left: `jsc wait css=.graph-card.dimmed --gone` and `jsc count css=.graph-card.in-cycle | grep -x 2`. Capture it: `jsc shot graph-cycles`.
- **Search.** Go back with `jsc click text=All --in '[aria-label="What to look at"]'`. Then `jsc click 'placeholder=Find a file or function'`, `jsc type shout`, `jsc press Enter`. The inspector names the caller: `jsc wait css=.graph-inspector --contains src/greet.ts`. Capture it: `jsc shot graph-inspector`.
- **Stale.** Change a file outside the app: `printf '// touched\n' >> "$(jsc info project)/src/greet.ts"`. Move the pointer out and back in: `jsc hover text=fixture --in .sidebar-tree` and `jsc hover 'placeholder=Find a file or function'`. The refresh button appears and clears: `jsc wait css=.graph-stale`, `jsc click css=.graph-stale`, `jsc wait css=.graph-stale --gone`.

## Gotchas

- `Unused` dims the other cards instead of removing them. `Cycles` removes them.
- Lens buttons include their count in their text (`Unused1`), so match with `text^=`. `All` has no count.
- Staleness is checked when the pointer enters the pane, the window regains focus, or the app sees a Git or file change. There is no timer. Entering the pane does nothing if a check ran in the last 5 seconds, so if `.graph-stale` does not appear, wait that long and hover out and in again.
- `Unused` is disabled when the graph covers only part of a repo, for example `src` alone, and when the scan was cut short or could not read a file. Open the graph from `fixture`.
- `View git diff` is missing from the menu until the file's Git status has loaded. A clean file never has it.
- Not driven: `Impact`, folder folding, double-clicking a card to open it, the right-click menu on cards, and scanning past the file limit.
