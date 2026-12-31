# Files and editor

A user browses pinned folders, opens a file in an editor pane, edits and saves it, and creates or renames files from the sidebar. Unsaved work is never dropped without asking.

## Sub-features

- `tree-browse` expands folders and can show dotfiles.
- `file-open` shows a file, reusing the tab's editor pane.
- `file-save` marks unsaved changes and writes them to disk.
- `file-guard` asks before replacing an unsaved file.
- `file-create` and `file-rename` change files on disk.

## How to get to it (user POV)

- Click a folder to expand it, and a file to open it.
- Save with Command+S or the pane's `Save` button.
- Right-click a folder or empty sidebar space for `New file...` and `New folder...`.
- Right-click a file, or a folder that is not pinned, for `Rename...`.
- Choose `Show dotfiles` at the top of the sidebar.
- Files also open from a diff's `Open file in editor` and from a Repo Graph. See [Git diff and Repo Graph](./diff-and-graph.md).

## Driving it with jsc

Preconditions: fresh launch, doctor passes.

- **Browse.** `jsc click text=fixture --in .sidebar-tree`, `jsc wait text=src --in .sidebar-tree`, `jsc click text=src --in .sidebar-tree`, `jsc wait text=greet.ts --in .sidebar-tree`.
- **Open.** `jsc click text=greet.ts --in .sidebar-tree` and `jsc wait css=.cm-content --contains 'export function greet'`.
- **Edit.** `jsc click css=.cm-content`, `jsc press Meta+ArrowDown`, `jsc type '// edited by verify'`. The unsaved dot appears: `jsc wait 'title^=Unsaved changes'`. Capture it: `jsc shot file-unsaved`.
- **Guard.** Open another file and refuse to discard: `jsc click text=index.ts --in .sidebar-tree --dialog dismiss`. The same file stays open: `jsc wait css=.pane-label --contains greet.ts`.
- **Save.** Focus the editor again: `jsc click css=.cm-content`, then `jsc press Meta+s`. The dot goes away: `jsc wait 'title^=Unsaved changes' --gone`. The text is on disk: `grep 'edited by verify' "$(jsc info project)/src/greet.ts"`.
- **Create.** `jsc click text=src --in .sidebar-tree --right`, `jsc click 'text=New file...'`, `jsc type fresh.ts`, `jsc press Enter`. It is listed and opens: `jsc wait text=fresh.ts --in .sidebar-tree` and `jsc wait css=.pane-label --contains fresh.ts`. It exists: `ls "$(jsc info project)/src/fresh.ts"`.
- **Rename.** `jsc click text=fresh.ts --in .sidebar-tree --right`, `jsc click 'text=Rename...'`, `jsc press Meta+a`, `jsc type renamed.ts`, `jsc press Enter`. The list and the open editor follow: `jsc wait text=renamed.ts --in .sidebar-tree` and `jsc wait css=.pane-label --contains renamed.ts`. So does the disk: `ls "$(jsc info project)/src/renamed.ts"`.
- **Dotfiles.** `jsc click 'title=Show dotfiles'` and `jsc wait text=.git --in .sidebar-tree`. Capture it: `jsc shot files`.

## Gotchas

- Command+S saves only while the editor has focus. After clicking in the sidebar, even to dismiss a prompt, click back into the editor first.
- The editor draws only the lines in view, so `--contains` misses text further down a long file. Check the disk instead.
- Files made outside the app appear after the window regains focus, the sidebar is hovered (at most every 5 seconds), or `Refresh` in the right-click menu.
- Not driven: the `Save` button, `New folder...`, accepting the discard prompt, `Move to Trash` and `Open in default app` (both leave the sandbox).
