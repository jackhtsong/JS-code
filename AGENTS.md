# AGENTS.md

Guidance for coding agents working in this repository (**JS-Code** / **J-Code**).

## Overview

JS-Code is a lightweight macOS Electron + React + TypeScript desktop app for managing multiple coding-agent CLIs (`agy`, `claude`, `codex`), shells (`zsh`), custom commands, a CodeMirror file editor, Git diffs, GitHub info (`gh`), and shared skills (`~/.j-code/skills`).

## Architecture

- **Renderer (`src/`)** — React 19 + Vite + TypeScript (`tsconfig.json`, `strict: true`)
  - `src/App.tsx`: Top-level state for workspace tabs, panes (terminals, editors, diffs), drag-and-drop layout, keybindings, and side panels.
  - `src/types.ts`: Shared renderer types and the `Window['jcode']` (`JCodeApi`) IPC contract.
  - `src/keybindings.ts`: Default keyboard shortcuts and shortcut matching/formatting helpers.
  - `src/index.css`: All application styles.
  - `src/components/`:
    - `Sidebar.tsx`: Pinned project folders, file tree, file CRUD, Git changed files, CLI launchers.
    - `TerminalPane.tsx`: xterm.js terminal bound to a `node-pty` session.
    - `EditorPane.tsx`: CodeMirror 6 editor with syntax highlighting and save/reload controls.
    - `DiffPane.tsx`: Unified Git diff viewer.
    - `MinimizedTray.tsx`: Tray for minimized panes in the active tab.
    - `GitHubPanel.tsx`, `SkillsPanel.tsx`, `SettingsPanel.tsx`: Toggleable right-hand panels.
    - `NewFolderModal.tsx`, `CustomCmdModal.tsx`, `UsageBar.tsx`, `CliIcons.tsx`: Modals and chrome.
- **Main process (`electron/`)** — Electron 35 + Node.js + CommonJS TypeScript (`tsconfig.electron.json`, compiled to `dist-electron/`)
  - `electron/main.ts`: Window lifecycle, atomic settings persistence (`j-code-settings.json` in `userData`), and IPC handlers.
  - `electron/preload.ts`: `contextBridge` exposing `window.jcode` to the renderer (`contextIsolation: true`, `nodeIntegration: false`).
  - `electron/ptyManager.ts`: `node-pty` process management.
  - `electron/gitService.ts`, `electron/githubService.ts`, `electron/skillsService.ts`, `electron/usageService.ts`: Feature services.

## Key Behaviors & Conventions

- **IPC boundary**: Every renderer-to-main call goes through `window.jcode`. When adding or changing an IPC channel, update all three places in sync: `electron/main.ts`, `electron/preload.ts`, and `JCodeApi` in `src/types.ts`.
- **Workspace tabs & panes**:
  - Each workspace tab shows up to `MAX_VISIBLE_PANES = 4` panes at once; overflow panes are minimized to `MinimizedTray`.
  - Clicking a file in the sidebar reuses the existing editor pane in the active tab (changing the displayed file in place rather than opening a new editor pane/tab). If the current editor has unsaved changes (`dirty`), prompt before discarding them.
  - Replacing an editor pane with a new `id` in `panes` ensures `EditorPane` remounts cleanly with fresh CodeMirror state and language highlighting, while `handlePathRenamed` preserves the existing `id` so renaming a file does not discard unsaved edits.
- **Unsaved changes & running PTYs**: Guard destructive actions (closing dirty editors/tabs, replacing a dirty editor, quitting with running terminals or dirty editors) with confirmation prompts using `panesRef.current`.
- **State updates**: Keep `setPanes` / `setTabs` updater functions pure—avoid calling other state setters or `window.confirm` inside state updaters.

## Commands

- `npm run dev` — Run Vite dev server and Electron together.
- `npm run typecheck` — Typecheck both renderer (`tsconfig.json`) and main process (`tsconfig.electron.json`).
- `npm run build` — Production build (`vite build && tsc -p tsconfig.electron.json`).
- `npm start` — Build and launch Electron.
- `npm run rebuild` — Rebuild `node-pty` for Electron if native module loading fails.
- `npm run dist:mac` — Package macOS DMG/ZIP via `electron-builder`.

## Verification

Before finishing any code change, run:

```bash
npm run typecheck
npm run build
```
