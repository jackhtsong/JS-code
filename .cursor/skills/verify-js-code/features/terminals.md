# Terminals

A user opens a shell, a custom command or an agent CLI in any folder. It runs in a labeled pane that shows whether it is running, reports the exit code when it ends, and can be restarted or minimized.

## Sub-features

- `term-open` opens zsh in the chosen folder.
- `term-run` runs typed commands there.
- `term-exit` shows the exit code and offers a restart.
- `term-minimize` moves the pane to the tray and back without ending it.
- `term-custom` runs a one-off command.
- `term-agent` starts an agent CLI.
- `term-context` adds a folder to a terminal's permitted ones and removes it.

## How to get to it (user POV)

- Hover a folder or file in the sidebar and choose a launch button.
- Right-click a folder or file and choose `Open terminal (zsh)`, `Custom command...` or `Launch <agent>`.
- Use the `Launch` rocket icon in the top bar or Command+Shift+N, which also creates a folder. See [Tabs and panes](./tabs-and-panes.md).
- Right-click a card in a Repo Graph and choose `Open terminal here`.

## Driving it with jsc

Preconditions: fresh launch, doctor passes.

- **Open.** Hover the folder and choose zsh: `jsc click 'title=Open terminal (zsh)' --in .root-row --hover '.root-row .tree-name'`. A prompt appears: `jsc term --contains 'verify$'`.
- **Run.** Focus it: `jsc click css=.xterm-screen`. Type `jsc type 'echo proof-$((6*7)) > made.txt; cat made.txt; pwd'` and `jsc press Enter`. The result and the fixture path print: `jsc term --contains proof-42`. The file is on disk: `grep -x proof-42 "$(jsc info project)/made.txt"`.
- **Proof.** Capture it: `jsc shot terminal`.
- **Context.** Expand the folder: `jsc click text=fixture --in .sidebar-tree` and `jsc wait text=src --in .sidebar-tree`. Add one: `jsc click text=src --in .sidebar-tree --right`, `jsc click 'text=Add to fixture context'` and `jsc wait css=.pane-context-badge --contains +1`. Remove it: `jsc click text=src --in .sidebar-tree --right`, `jsc click 'text=Remove from fixture context'` and `jsc wait css=.pane-context-badge --gone`. Focus the terminal again: `jsc click css=.xterm-screen`.
- **Exit.** End the shell: `jsc type 'exit 3'` and `jsc press Enter`. The bar shows the code: `jsc wait css=.pane-exit-bar --contains 'Exited (3)'`.
- **Restart.** `jsc click text=Restart --in .pane-exit-bar`. The bar goes away: `jsc wait css=.pane-exit-bar --gone`.
- **Minimize.** `jsc click 'title=Minimize to tray'` and `jsc wait css=.tray-chip`. Restore it: `jsc click css=.tray-chip` and `jsc wait css=.tray-chip --gone`.
- **Custom command.** `jsc click 'title=Custom command' --in .root-row --hover '.root-row .tree-name'`. The modal opens with the command field focused. `jsc type 'echo custom-$((40+2))'` and `jsc press Enter`. A second pane exits cleanly: `jsc wait css=.pane-exit-bar --contains 'Exited (0)'`. Its output: `jsc term --nth 1 --contains custom-42`.
- **Agent.** `jsc click 'title=Launch claude' --in .root-row --hover '.root-row .tree-name'`. The stub exits: `jsc wait css=.pane-exit-bar --contains 'Exited (1)'`. It was started: `jsc term --nth 2 --contains 'claude is stubbed'`. Capture it: `jsc shot terminal-agent`.

## Gotchas

- The launch buttons are hidden until the row is hovered. Use `--hover` on the click: a separate `jsc hover` can be undone by the user's real mouse before the click lands.
- `--nth` counts visible terminals in creation order, starting at 0.
- `jsc term` prints the whole stream since the pane opened, across restarts. Old text still matches `--contains`.
- For zsh, context only changes what JS Code shows. Real agents also get `/add-dir` or a restart, which the stubs cannot prove.
- Command+A selects only what is typed at the prompt. `Select all` in the right-click menu selects the whole terminal.
- Copying and pasting use the user's real clipboard, so do not press Meta+c or Meta+v here, or use the terminal's right-click menu.
- A click on a button or empty space returns the keyboard to the focused terminal. Text fields, dialogs and menus keep it.
- Not driven: the right-click launch entries, launching from a file row, the `agy` and `codex` buttons, and dropping files onto a terminal (HTML drag and drop, which the harness does not do).
