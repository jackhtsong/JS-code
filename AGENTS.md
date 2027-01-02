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
    - `terminal/`: `TerminalPane.tsx`, `imageLinks.ts` (clickable image paths; prefers a missing link to a wrong one), `CustomCmdModal.tsx`, `NewFolderModal.tsx`, `launchPlan.ts` (pure: which tab a launch goes to), and terminal module registration.
    - `chat/`: Chat mode. `ChatPane.tsx`, `ChatComposer.tsx`, `ChatMessageView.tsx`, `ChatWorkingRow.tsx` (what the agent is doing now), `ChatImages.tsx` (thumbnails), and `ImageOverlay.tsx` (a clicked image, over the window). `ContextBar.tsx` is above the input. `slashMenu.ts`, `imagePaths.ts`, `rolePrompt.ts`, `contextLabel.ts` and `subagents.ts` are pure. `PermissionCard.tsx` asks the user to allow something.
    - `editor/`: `EditorPane.tsx` (CodeMirror 6) and editor pane/file-opener registration.
    - `diff/`: `DiffPane.tsx` (unified Git diff viewer) and diff pane registration.
    - `sidebar/`: `Sidebar.tsx` (pinned folders, file tree, file CRUD, Git status, CLI launchers), `subagentDots.ts` (pure: where running subagents show) and `UsageBar.tsx`.
    - `graph/`: Repo Graph pane. `graphViewModel.ts` (pure: filters, focus, folding, search, inspector, badges), `graphLayout.ts` (dagre), `graphCrossing.ts` (fewer crossings, card stretching, connection points), `useRepoGraph.ts` (build, cache, staleness), and the React Flow UI.
    - `agents/`: Agents side panel. Shows each running claude, agy, and codex pane as a state diagram: idle, working, or feedback (a question is open), with its task, current step, and kind of work (Implementing, Testing, ...). Running subagents are capsules under Working. `agentStates.ts` (pure) derives them from `chatState` (terminals, reported by `AgentChats`) or `chatTurn` (chat mode). `useSteadyActivity.ts` holds each step briefly, so quick tool calls don't flicker. The sidebar and the chat's working row use it too; so should anything else that shows a live step. Codex terminals report nothing.
    - `images/`: Image pane (`image:open`, and the file opener for png, jpg, gif and webp). `imageList.ts` is pure. `useImage.ts` loads a file as a blob URL.
    - `screenshots/`: Screenshots side panel. Lists the images claude opens in a terminal, which `AgentChats` reports from the `Read` tool's `PreToolUse` hook. `screenshotStore.ts` is pure and lasts until the app quits. Chat mode, agy and codex report nothing.
    - `overseer/`: The Overseer chat, its role settings (`AgentRolesMenu.tsx`), and `module.ts`, which opens, prompts and closes the agents it asks for.
    - `team/`: `PlanCard.tsx` (an agent's plan, above its chat input) and the module that puts plans on panes.
    - `github/`, `plugins/`, `settings/`: Toggleable right-hand panels registered via `api.panels`.
  - `src/components/`: Shared UI primitives (`CliIcons.tsx`, `ConfirmModal.tsx`).
- **Main process (`electron/`)** — Electron 35 + Node.js + CommonJS TypeScript (`tsconfig.electron.json`, compiled to `dist-electron/`)
  - `electron/main.ts`: Window and app lifecycle; calls `registerAllIpc(...)`.
  - `electron/ipc/`: Per-domain IPC handlers (`settings.ts`, `fs.ts`, `pty.ts`, `git.ts`, `github.ts`, `plugins.ts`, `usage.ts`, `clipboard.ts`, `images.ts`, `agentMcp.ts`, `graph.ts`, `index.ts`).
  - `electron/preload.ts`: `contextBridge` exposing `window.jscode` to the renderer (`contextIsolation: true`, `nodeIntegration: false`).
  - `electron/ptyManager.ts`: `node-pty` process management, plus a per-session output ring buffer.
  - `electron/mcp/`: Localhost MCP layer for the Overseer and teams.
    - `team.ts`: the `delegate` and `list_team` tools, plans, open tasks and reports.
    - `server.ts`: HTTP server and MCP JSON-RPC, no SDK.
    - `tools.ts`: shared agent CLI type, folder check and terminal output formatting.
    - `overseerTools.ts`: the Overseer's tools and instructions. `agentRoles.ts`: the roles it can give an agent.
    - `agentMcp.ts`: MCP configuration and terminal hook routes.
  - `electron/chat/`: Chat mode.
    - `chatManager.ts` runs the turns. `agents/` has one adapter per CLI.
    - `agents/codexCompact.ts`: runs `/compact` through the local Codex App Server with ChatGPT login. Modes that ask use the App Server too (`codexLive.ts`), the others `codex exec`.
    - `agents/claudeLive.ts`, `agyLive.ts`, `codexLive.ts`: turns that can ask for permission. `rpc.ts` is the JSON-RPC client of the last two.
    - `slashCommands.ts`: the commands each CLI takes. `context.ts`: how full each CLI's context window is.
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
  - New agents open in chat mode unless the user chose the terminal.
- **Permissions in chat mode**: In an adapter's `askModes`, `ChatManager` runs the turn as a `LiveTurn`, which keeps the CLI's input open, and `PermissionCard` shows what it asks.
  - claude uses `--permission-prompt-tool stdio`, codex its App Server, and agy its ACP server (`agy acp`). `codex exec` and `agy -p` can't ask, so they run only the other modes and the Overseer's own chat.
  - Nothing is allowed without an answer: Stop, closing the pane and a lost connection all deny. Never pass a flag that skips permissions.
  - "Allow in this chat" covers only the identical action (`rememberKey`) and ends with the pane's conversation. The main process keeps it, as each message starts a new process.
  - Codex's "Accept Edits" asks before every edit in folders without Git, where edits can't be undone.
- **Launching agents**: Use the `agent:launch` command, not `terminal:launch`. It always starts a new session, even if the same CLI is already open on that folder. It stays in the active tab unless another workspace uses that tab; then it joins its own workspace's agents, or opens a new tab named after the workspace. An agent launched from a workspace stores `workspaceId` on its pane. Normal agents start only in folders attached to a workspace, never in the workspace folder itself.
- **Workspaces**: Managed directories in `~/.js-code/workspaces/<id>/` holding `workspace.json`, `instructions.md`, `memory/`, `overseer/`, `handoffs/`, `attachments/`, and `clones/`. Resources are folder/file references on disk (top-most folders only within a workspace). Deleting a workspace moves it to `~/.js-code/archived-workspaces/`. Each workspace can have user-added Robots (`Robot 1`, `Robot 2`, …, renamable and removable) that start in the workspace folder and behave like the Overseer. Agents of the Overseer may only start inside attached folders of pinned workspaces.
- **Overseer**: A chat with a fixed id (`overseer`) that hands work to agents in their own chat panes. It can't edit files itself.
  - Each CLI must be told to allow the `jscode` tools without asking, as nobody can answer: claude needs `--allowedTools mcp__jscode` and a mode other than `plan` (which refuses MCP tools), codex needs `default_tools_approval_mode`, and agy gets its settings file and no mode.
  - `spawn_agent` takes a role. `agentRoles` in the settings maps roles to a CLI and model. Planner, reviewer and security agents are read-only.
  - An idle agent that the Overseer started for the same folder, CLI, role and model gets the next task, unless `fresh` is set. It can only prompt or close agents it started.
- **Team**: A chat agent can hand work to agents of the folders below its own, each in its own chat pane. They can do the same in turn. Who is above whom follows from the folders; never store a hierarchy.
  - `delegate` only records a plan. The app starts the agents (`TeamService.answer`) after the user approves it on the `PlanCard`, so never leave that to the model. Work for agents the user already approved goes out at once.
  - A folder keeps its agent. Reports go back in one message, once every task the agent gave out is done. A task ends with the CLI's `exit`, not `turn_done`, after which Claude can go on.
  - Each pane has its own MCP address, which identifies the caller. agy can get tasks but not give them, as it has no per-session way to load the tools. Read-only and plan modes don't get them either.
  - `withoutRole` hides the `<task>` and `<report>` instructions in the chat.
- **Subagents in the sidebar**: Each running subagent is a blinking dot in its agent's `color`, on the deepest visible folder it last touched a file in. Without a known place, it is on its agent's folder.
- **Context bar**: Above the chat's input. Claude reports its use with each reply but the window size only at the end of a turn, so `ContextWindows` remembers it per model. Codex's comes from its session file. agy reports its window only over ACP, so it has no percentage in Plan mode or as the Overseer.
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
