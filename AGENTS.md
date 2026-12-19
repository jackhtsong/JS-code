# AGENTS.md

Guidance for coding agents working in this repository (**JS Code**).

## Overview

JS Code is a lightweight macOS Electron + React + TypeScript desktop app for managing multiple coding-agent CLIs (`agy`, `claude`, `codex`), shells (`zsh`), custom commands, a CodeMirror file editor, Git diffs, GitHub info (`gh`), and plugins (git-installed skill packs like pstack in `~/.js-code/plugins`, plus your own skills in `~/.js-code/skills`) linked into every agent.

## Architecture

- **Renderer (`src/`)** — React 19 + Vite + TypeScript (`tsconfig.json`, `strict: true`)
  - `src/main.tsx`: App entry; creates `ModuleApi` from `window.jscode` and wraps `<App />` in `ModuleApiProvider`.
  - `src/App.tsx`: Top-level shell; wires settings, global shortcuts, modals, and registers feature modules via `registerModules(...)`.
  - `src/types.ts`: Shared renderer types and the `Window['jscode']` (`JsCodeApi`) IPC contract.
  - `src/keybindings.ts`: Default keyboard shortcuts and shortcut matching/formatting helpers.
  - `src/index.css`: All application styles.
  - `src/core/`: Shared module wiring (`HostClient` wrapper over `window.jscode`, `EventBus`, and registries for panes, file openers, side panels, and commands).
  - `src/modules/`: Feature modules:
    - `workspace/`: `useWorkspace.ts`, `WorkspaceTopbar.tsx`, `WorkspaceGrid.tsx`, `MinimizedTray.tsx`.
    - `terminal/`: `TerminalPane.tsx`, `CustomCmdModal.tsx`, `NewFolderModal.tsx`, and terminal module registration.
    - `editor/`: `EditorPane.tsx` (CodeMirror 6) and editor pane/file-opener registration.
    - `diff/`: `DiffPane.tsx` (unified Git diff viewer) and diff pane registration.
    - `sidebar/`: `Sidebar.tsx` (pinned folders, file tree, file CRUD, Git status, CLI launchers) and `UsageBar.tsx`.
    - `github/`, `plugins/`, `settings/`: Toggleable right-hand panels registered via `api.panels`.
  - `src/components/`: Shared UI primitives (`CliIcons.tsx`, `PanelCloseButton.tsx`).
- **Main process (`electron/`)** — Electron 35 + Node.js + CommonJS TypeScript (`tsconfig.electron.json`, compiled to `dist-electron/`)
  - `electron/main.ts`: Window and app lifecycle; calls `registerAllIpc(...)`.
  - `electron/ipc/`: Per-domain IPC handlers (`settings.ts`, `fs.ts`, `pty.ts`, `git.ts`, `github.ts`, `plugins.ts`, `usage.ts`, `clipboard.ts`, `index.ts`).
  - `electron/preload.ts`: `contextBridge` exposing `window.jscode` to the renderer (`contextIsolation: true`, `nodeIntegration: false`).
  - `electron/ptyManager.ts`: `node-pty` process management.
  - `electron/gitService.ts`, `electron/githubService.ts`, `electron/pluginsService.ts`, `electron/usageService.ts`: Feature services.

## Key Behaviors & Conventions

- **IPC boundary**: Every renderer-to-main call goes through `window.jscode` (accessed in feature modules via `useModuleApi().host`). When adding or changing an IPC channel, update all four places in sync: `electron/ipc/<domain>.ts`, `electron/preload.ts`, `JsCodeApi` in `src/types.ts`, and `src/core/hostClient.ts`.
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
