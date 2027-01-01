# JS Code

A small desktop app for launching coding agents and terminals in specific folders.

## What it does

- **Folder sidebar**: Pin project folders, browse files, create/rename/trash files, and see changed Git files.
- **Launch agents**: Start `agy`, `claude`, `codex`, `zsh`, or a custom command in any folder.
- **Clone repos**: Paste a repo URL in the Launch popup to clone it into the selected folder and start an agent in it.
- **Split panes and tabs**: Show up to 4 panes at once per tab. Mix terminals, file editors, and Git diffs. Drag panes to move or swap them.
- **File editor and diffs**: Edit code files with syntax highlighting and view Git diffs inside the app.
- **GitHub panel**: View pull requests, issues, and workflow runs for the current repo (uses the `gh` CLI).
- **Skills panel**: Keep shared skills in `~/.js-code/skills` and link them to `agy`, `claude`, and `codex`.
- **Usage bar**: Shows 5-hour and weekly usage for `agy`, `claude`, and `codex`.
- **Custom shortcuts**: Rebind keyboard shortcuts in Settings.

## Requirements

- Computer
- Agent CLIs you want to run (`agy`, `claude`, `codex`)

## Setup and run

```bash
npm install
npm run dev
```

If `node-pty` fails to load, rebuild it for Electron:

```bash
npm run rebuild
```

## Scripts

- `npm run dev` — Start Vite and Electron in dev mode
- `npm start` — Build and launch the app
- `npm run build` — Build the UI and Electron code
- `npm run typecheck` — Check TypeScript types
- `npm run verify:chat-lifecycle` — Run the TLA+ / TLC model check for Terminal/Chat conversation lifecycle (requires Java 11+)
- `npm run rebuild` — Rebuild `node-pty` for Electron

## Default shortcuts

All shortcuts can be changed in Settings (`Cmd + ,`).

| Shortcut | Action |
| --- | --- |
| `Cmd + Shift + N` | Create a new folder and launch |
| `Cmd + T` | New tab |
| `Cmd + G` | Toggle GitHub panel |
| `Cmd + Shift + S` | Toggle Plugins panel |
| `Cmd + ,` | Toggle Settings |
| `Cmd + S` | Save file |
| `Cmd + K` | Clear terminal |
| `Cmd + Backspace` | Delete word |
| `Shift + Backspace` | Delete line |

## Project structure

- `src/` — React UI (sidebar, terminal, editor, diff viewer, side panels)
- `electron/` — Electron main process, terminal sessions (`node-pty`), Git/GitHub, plugins/skills, and usage tracking
- `verification/` — Formal TLA+ models and runners (Terminal/Chat conversation lifecycle)
