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
    - `workspace/`: `useWorkspace.ts`, `WorkspaceTopbar.tsx`, `WorkspaceGrid.tsx`, `MinimizedTray.tsx`, `SidePanelDock.tsx` (the open right-hand panels, stacked; it draws their headers), and `moveTab.ts` (pure).
    - `terminal/`: `TerminalPane.tsx`, `imageLinks.ts` (clickable image paths; prefers a missing link to a wrong one), `CustomCmdModal.tsx`, `NewFolderModal.tsx`, `launchPlan.ts` (pure: which session or tab a launch goes to), and terminal module registration.
    - `chat/`: Chat mode. `ChatPane.tsx`, `ChatComposer.tsx`, `ChatMessageView.tsx`, `ChatWorkingRow.tsx` (what the agent is doing now), `ChatImages.tsx` (thumbnails), and `ImageOverlay.tsx` (a clicked image, over the window). `slashMenu.ts`, `imagePaths.ts`, `usageLabel.ts` and `rolePrompt.ts` are pure.
    - `editor/`: `EditorPane.tsx` (CodeMirror 6) and editor pane/file-opener registration.
    - `diff/`: `DiffPane.tsx` (unified Git diff viewer) and diff pane registration.
    - `sidebar/`: `Sidebar.tsx` (pinned folders, file tree, file CRUD, Git status, CLI launchers) and `UsageBar.tsx`.
    - `graph/`: Repo Graph pane. `graphViewModel.ts` (pure: filters, focus, folding, search, inspector, badges), `graphLayout.ts` (dagre), `graphCrossing.ts` (fewer crossings, card stretching, connection points), `useRepoGraph.ts` (build, cache, staleness), and the React Flow UI.
    - `agents/`: Agents side panel. Shows each running claude, agy, and codex pane as a state diagram: idle, working, or feedback (a question is open), with its task, current step, and kind of work (Implementing, Testing, ...). Running subagents are capsules under Working. `agentStates.ts` (pure) derives them from `chatState` (terminals, reported by `AgentChats`) or `chatTurn` (chat mode). Codex terminals report nothing.
    - `images/`: Image pane (`image:open`, and the file opener for png, jpg, gif and webp). `imageList.ts` is pure. `useImage.ts` loads a file as a blob URL.
    - `screenshots/`: Screenshots side panel. Lists the images claude opens in a terminal, which `AgentChats` reports from the `Read` tool's `PreToolUse` hook. `screenshotStore.ts` is pure and lasts until the app quits. Chat mode, agy and codex report nothing.
    - `overseer/`: The Overseer chat, its role settings (`AgentRolesMenu.tsx`), and `module.ts`, which opens, prompts and closes the agents it asks for.
    - `overlord/`: Overlord mode (started/ended and spawn/close handlers, child-agent strip).
    - `github/`, `plugins/`, `settings/`: Toggleable right-hand panels registered via `api.panels`.
  - `src/components/`: Shared UI primitives (`CliIcons.tsx`, `ConfirmModal.tsx`).
- **Main process (`electron/`)** — Electron 35 + Node.js + CommonJS TypeScript (`tsconfig.electron.json`, compiled to `dist-electron/`)
  - `electron/main.ts`: Window and app lifecycle; calls `registerAllIpc(...)`.
  - `electron/ipc/`: Per-domain IPC handlers (`settings.ts`, `fs.ts`, `pty.ts`, `git.ts`, `github.ts`, `plugins.ts`, `usage.ts`, `clipboard.ts`, `images.ts`, `overlord.ts`, `graph.ts`, `index.ts`).
  - `electron/preload.ts`: `contextBridge` exposing `window.jscode` to the renderer (`contextIsolation: true`, `nodeIntegration: false`).
  - `electron/ptyManager.ts`: `node-pty` process management, plus a per-session output ring buffer.
  - `electron/mcp/`: Localhost MCP layer for overlords.
    - `server.ts`: HTTP server and MCP JSON-RPC, no SDK.
    - `tools.ts`: the overlord's agent tools and the folder check.
    - `overseerTools.ts`: the Overseer's tools and instructions. `agentRoles.ts`: the roles it can give an agent.
    - `overlord.ts`: overlord sessions, the `overlord` script, and its start/stop routes.
  - `electron/chat/`: Chat mode.
    - `chatManager.ts` runs the turns. `agents/` has one adapter per CLI.
    - `usage.ts`: what each CLI's token counts mean. `slashCommands.ts`: the commands each CLI takes.
  - `electron/graph/`: Repo Graph engine. Runs in one worker thread per scan.
    - `graphService.ts`: starts, joins, cancels, and caches scans.
    - `graphWorker.ts`: discovers files, runs the analyzers, and assembles the graph.
    - `typescriptAnalyzer.ts`, `pythonAnalyzer.ts` (with `pythonHelper.ts`, run by the user's `python3`), `lightAnalyzer.ts`: report facts into one `Analysis`.
    - `assemble.ts`: pairs IPC and HTTP ends, and finds cycles, entry points, and unused files.
  - `electron/gitService.ts`, `electron/githubService.ts`, `electron/pluginsService.ts`, `electron/usageService.ts`: Feature services.

## Key Behaviors & Conventions

- **IPC boundary**: Every renderer-to-main call goes through `window.jscode` (accessed in feature modules via `useModuleApi().host`). When adding or changing an IPC channel, update all four places in sync: `electron/ipc/<domain>.ts`, `electron/preload.ts`, `JsCodeApi` in `src/types.ts`, and `src/core/hostClient.ts`.
- **Workspace tabs & panes**:
  - Each workspace tab shows up to `MAX_VISIBLE_PANES = 4` panes at once; overflow panes are minimized to `MinimizedTray`.
  - Clicking a file in the sidebar reuses the existing editor pane in the active tab (changing the displayed file in place rather than opening a new editor pane/tab). If the current editor has unsaved changes (`dirty`), prompt before discarding them.
  - Replacing an editor pane with a new `id` in `panes` ensures `EditorPane` remounts cleanly with fresh CodeMirror state and language highlighting, while `handlePathRenamed` preserves the existing `id` so renaming a file does not discard unsaved edits.
- **Unsaved changes & running PTYs**: Guard destructive actions (closing dirty editors/tabs, replacing a dirty editor, quitting with running terminals or dirty editors) with confirmation prompts using `panesRef.current`.
- **Claude's permission mode**: JS Code starts and restarts Claude with `--permission-mode acceptEdits`. Don't default to auto mode: there, shell commands can read folders outside the terminal's permitted ones.
- **Chat mode**: A pane's `viewMode` is `terminal` or `chat`. Chat mode runs one CLI process per message.
  - The main process owns the conversation: `AgentChats` for claude and agy (shared with the terminal), `ChatManager` for codex. The renderer never holds a session ID.
  - Only one process may have a conversation open, so `ChatManager.send` and `AgentChats.launch` wait for the previous one to exit.
  - Every chat event carries its `turn`, and `ChatPane` drops events of any other turn.
  - New agents open in chat mode unless the user chose the terminal. Overlord children always open in a terminal, because the overlord's tools read and write it.
- **Token counts**: The CLIs count differently, so read them only through `electron/chat/usage.ts`.
  - Input includes cached tokens. Claude and agy leave those out of `input_tokens`; codex counts them in.
  - Claude reports one turn. Codex reports the whole thread, so a turn is the difference to the last total. agy's steps are added up.
  - A count that can't be told apart from an earlier, stopped turn is marked `estimated` and shown with `~`. One that was not reported shows as unavailable, never as 0.
- **Launching agents**: Use the `agent:launch` command, not `terminal:launch`. It goes to the session already open on that folder and CLI unless `fresh` is set, and keeps all agents of a project (pinned root or attached folder) in one tab, named after the project. Subfolders don't get their own.
- **Projects**: `attachedFolders` holds the extra folders of a pinned root, and `inactiveRoots` the ones the sidebar tucks away. Agents of the Overseer may only start inside pinned roots and attached folders.
- **Overseer**: A chat with a fixed id (`overseer`) that hands work to agents in their own chat panes. It can't edit files itself.
  - Each CLI must be told to allow the `jscode` tools without asking, as nobody can answer: claude needs `--allowedTools mcp__jscode` and a mode other than `plan` (which refuses MCP tools), codex needs `default_tools_approval_mode`, and agy gets its settings file and no mode.
  - `spawn_agent` takes a role. `agentRoles` in the settings maps roles to a CLI and model. Planner, reviewer and security agents are read-only.
  - An idle agent that the Overseer started for the same folder, CLI, role and model gets the next task, unless `fresh` is set. It can only prompt or close agents it started.
- **Overlord mode**: An overlord is a `claude` terminal that orchestrates by spawning real terminal panes, not in-process subagents.
  - Each terminal's `lineage` is `solo`, `overlord`, or `spawned` (with its `overlordId`). Derive an overlord's children from `panes`. Never store a second list.
  - Typing `overlord` in a JS Code terminal turns it into an overlord rooted at the shell's current folder. There is no button for it.
  - At startup the main process writes `~/.js-code/bin/overlord`. Every pty gets that folder on `PATH`, plus `JSCODE_PTY_ID`, `JSCODE_OVERLORD_URL`, and `JSCODE_OVERLORD_SECRET`.
  - The script POSTs to `/overlord/start`, which returns a private MCP config and the instructions. It runs `claude --permission-mode acceptEdits --mcp-config <config> --append-system-prompt <instructions>`, so the tools exist only in that session. When claude quits, the script POSTs `/overlord/stop` and the terminal is back at zsh.
  - Main owns the overlord's lifetime. It sends `overlord:started` and `overlord:ended`. The overlord ends on stop, or when its pty is killed, exits, or restarts. While a pane is an overlord it shows the crown and the claude icon. Its `cliKind` does not change.
  - Tools: `spawn_agent`, `list_agents`, `read_agent_output`, `send_to_agent`, `close_agent`. The main process rejects any `cwd` outside the overlord's root (resolved with `realpath`) and any `agentId` that the calling overlord did not spawn.
  - Spawned panes never steal focus or switch the active tab. Closing an overlord leaves its children running.
  - Only `claude` can be an overlord for now, because it is the only CLI with per-session MCP config and system-prompt flags. Children can be `claude`, `codex`, or `agy`, never a plain shell, so every child still asks the user before risky commands or edits outside its folder. The root check covers only where a child starts. To add `agy` or `codex` as overlords later, find a per-session way to load the MCP server (agy's `--settings`, codex's `-c mcp_servers.<name>.url=...`). Don't use a global `agy mcp add`, because every agy session would then see the overlord tools.
- **Repo Graph**: Right-click any folder, in the sidebar or in a graph, to open its graph. One pane per root folder.
  - A graph of a folder inside a larger repo (`isInsideRepo`) never calls a file unused, because the rest of the repo was not scanned.
  - Static analysis only: never run or import the scanned repo's code. `python3` runs isolated (`-I`), and only parses.
  - Analyzers prefer a missing connection to a wrong one, and one bad file must never fail a scan.
  - The cache is never rebuilt on its own. `getCached` returns fresh Git status and whether files changed, and the pane offers a refresh.
  - `graphViewModel.ts` stays free of React and value imports so `node --test` can load it.
  - `typescript` is a runtime dependency because the scanner uses the compiler.
- **State updates**: Keep `setPanes` / `setTabs` updater functions pure—avoid calling other state setters or `window.confirm` inside state updaters.

## Commands

- `npm run dev` — Run Vite dev server and Electron together.
- `npm run typecheck` — Typecheck both renderer (`tsconfig.json`) and main process (`tsconfig.electron.json`).
- `npm run verify:chat-lifecycle` — Run the TLA+ / TLC model check for Terminal/Chat conversation lifecycle (`verification/chat-lifecycle/`).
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

When editing Terminal/Chat process or conversation lifecycle code (`electron/ipc/pty.ts`, `electron/ptyManager.ts`, `electron/agentChats.ts`, `electron/chat/chatManager.ts`, `src/modules/terminal/index.tsx`, `src/modules/chat/ChatPane.tsx`), follow `.agents/skills/verify-chat-lifecycle/SKILL.md` and run `npm run verify:chat-lifecycle` to check the TLA+ model and keep it in sync.
