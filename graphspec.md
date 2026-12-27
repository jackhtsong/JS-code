# Repo Graph Workspace View Specification

## Problem Statement

Developers working in JS Code often navigate unfamiliar repositories, review multi-file changes from coding agents, or trace how frontend code, backend routes, and IPC handlers connect across a codebase. Today, understanding how files relate to one another requires jumping back and forth between the sidebar file tree, individual editor panes, and manual text searches. It is hard to see the overall architecture of a directory at a glance, spot circular dependencies or unused files, or understand the blast radius of uncommitted Git changes before shipping or handing off work to an agent.

## Solution

Add a **Repo Graph** workspace pane to JS Code that visualizes any pinned folder as an interactive dependency and call graph. Users open the graph by right-clicking a pinned folder in the sidebar and selecting **"Open graph from this directory"**. The graph runs static analysis in the background—with deep support for TypeScript, JavaScript, and Python, plus lightweight fallback support for other languages—and renders files as interactive cards on a zoomable canvas connected by function calls, API/IPC boundaries, and imports. Because the graph is a regular workspace pane, users can maximize it to fill the workspace or keep it side-by-side with the code editor so clicking any file, function, or call-site jumps directly to that line of code.

## User Stories

1. As a JS Code user, I want to right-click any pinned folder in the sidebar and select "Open graph from this directory", so that I can visualize that folder's codebase without leaving my workspace.
2. As a JS Code user, I want the Repo Graph to open as a regular workspace pane, so that I can arrange it side-by-side with my code editor or terminal panes, maximize it to full screen, minimize it to the tray, or drag it between workspace tabs.
3. As a JS Code user, I want reopening the graph for a directory that already has a graph pane to focus the existing pane instead of creating a duplicate, so that my workspace stays uncluttered.
4. As a JS Code user, I want to open separate graph panes for different pinned folders at the same time, so that I can compare or work across multiple repositories simultaneously.
5. As a JS Code user, I want repository analysis to run in the background with live progress feedback, so that the UI, editors, and running agent terminals never freeze while a graph is being built.
6. As a JS Code user, I want to be able to cancel an in-progress graph scan, so that I am not stuck waiting if I accidentally open a massive directory.
7. As a JS Code user, I want the analyzer to respect `.gitignore` rules and automatically skip generated or dependency folders (such as `node_modules`, `dist`, `dist-electron`, `.venv`, `__pycache__`, and `.git`), so that the graph only reflects my actual source code.
8. As a JS Code user, I want the graph result for a directory to be cached in memory, so that switching back or reopening the view is instant when nothing has changed.
9. As a JS Code user, I want the graph pane to show a stale indicator when Git changes or file saves occur in the analyzed directory and offer a one-click refresh button, so that I know when the visualization is out of date and can update it on demand.
10. As a TypeScript or JavaScript developer, I want the analyzer to resolve imports, exported functions, classes, methods, React components, hooks, and cross-file function calls accurately (including `tsconfig` path aliases and barrel re-exports), so that the graph reflects real call relationships rather than brittle text guesses.
11. As a full-stack or Electron developer, I want the graph to visually connect Electron IPC channels (main handlers to renderer invokers/senders) and HTTP API routes (Express, Fastify, Next.js route handlers to `fetch` or HTTP client calls), so that I can trace end-to-end API boundaries across processes and tiers.
12. As a Python developer, I want the analyzer to parse Python files using Python's AST (resolving absolute imports, relative imports, functions, async functions, classes, methods, and cross-file calls), so that Python repositories have first-class call-graph accuracy.
13. As a Python web developer, I want the graph to detect FastAPI, Flask, and Django route decorators and connect them to matching HTTP client calls, so that Python API endpoints are visually connected to their callers.
14. As a Python developer on a machine without `python3` on `PATH`, I want the analyzer to gracefully fall back to a built-in lightweight parser, so that Python projects still produce a usable graph instead of failing.
15. As a developer working in other languages (such as Go or Rust), I want a lightweight fallback scan for imports and function calls, so that polyglot or non-TS/Python repositories still render meaningfully.
16. As a JS Code user, I want each file in the repository to be displayed as a clear card showing its file name, language indicator, line count, and symbol count, so that I can spot large or overly complex "hotspot" files at a glance.
17. As a JS Code user, I want to expand any file card on the canvas to see its exported functions, classes, and API endpoints with individual connection handles, so that I can inspect symbol-level wiring without leaving the graph.
18. As a JS Code user, I want connections between files to be visually color-coded—solid lines for direct function calls, dashed lines for API/IPC boundaries, red lines for circular dependency cycles, and toggleable muted lines for plain static imports—so that I can tell the difference between call flow, API traffic, and architecture problems immediately.
19. As a JS Code user, I want edge thickness to scale with the number of calls crossing between two files and show the call count on hover or selection, so that high-coupling pathways stand out visually.
20. As a JS Code user, I want files from the same directory to be grouped inside subtle, labeled folder boxes that I can collapse into a single summary node and re-expand, so that large repositories stay readable and navigable.
21. As a JS Code user, I want modified, added, and untracked files to display their Git status color dot directly on their graph card (matching the sidebar), so that I can immediately see where active work is happening in the architecture.
22. As a JS Code user, I want a one-click "Impact" (blast radius) toggle that highlights all Git-changed files along with every upstream file that calls or depends on them while dimming unrelated files, so that I can assess what my current changes might affect.
23. As a JS Code user, I want circular dependency loops to be automatically detected and highlighted in red (with a quick filter to isolate cycles), so that I can find and untangle architectural cycles.
24. As a JS Code user, I want entry-point files (such as application entry files, main/index files, and API route handlers) and isolated/unused files (files with zero incoming references) to be badged on the graph, with a filter to highlight unused files, so that I can orient myself quickly and spot dead code.
25. As a JS Code user, I want files currently open in an editor pane and folders with a running agent terminal (`claude`, `codex`, `agy`) to display live workspace badges on the graph, so that I can connect my mental map of the repo to my active coding sessions.
26. As a JS Code user, I want to search for files or function names in the graph toolbar and jump/center the canvas on matching nodes, so that I can locate any piece of code quickly in a large graph.
27. As a JS Code user, I want to filter the graph by folder scope and by edge type (Calls, APIs/IPC, Imports, Cycles, Unused), so that I can strip away noise and focus on the relationships I care about.
28. As a JS Code user, I want clicking any file or function to activate focus mode—highlighting its incoming callers and outgoing callees (1-hop or 2-hop) and dimming unrelated nodes—so that I can trace execution flow without visual clutter.
29. As a JS Code user, I want a compact inspector drawer inside the graph pane that lists the selected file or function's exports, incoming callers, outgoing callees, and exact call-site locations, so that I can inspect details without zooming in and out repeatedly.
30. As a JS Code user, I want double-clicking a file node or clicking any symbol or call-site in the inspector to open that file in the active tab's editor pane at the exact line and column (respecting unsaved-edit prompts), so that exploring the graph seamlessly leads into editing code.
31. As a JS Code user, I want to right-click a node on the graph to open the file in the editor, focus its neighborhood, or launch a CLI/terminal in its folder, so that I can act on what I discover directly from the graph.
32. As a JS Code user, I want controls to switch between left-to-right and top-to-bottom layout directions, fit the graph to the pane, and use a corner minimap, so that I can navigate repositories of any shape comfortably.

## Implementation Decisions

- **Workspace Pane Architecture**: Register the Repo Graph as a first-class workspace pane kind (`graph`) backed by a `GraphSession` pane type in the shared workspace pane union. It integrates with the existing pane registry (render, tray chip, working directory getter) and command registry (`graph:open`), following the same pattern as the editor and diff panes. No top-bar button is added; the sole primary entry point is the sidebar context menu on pinned folders ("Open graph from this directory").
- **IPC Boundary**: Add a dedicated `graph` IPC domain wired consistently across all four IPC boundary layers (main IPC handler, preload bridge, shared renderer API types, and `HostClient`). Channels cover building a graph (`graph:build`), canceling an active build (`graph:cancel`), retrieving a cached graph (`graph:getCached`), and streaming progress updates (`graph:progress`). Active builds are canceled during session teardown.
- **Background Analysis Execution**: Run repository indexing in a Node worker thread inside the main process so heavy AST parsing never blocks Electron's main event loop or PTY I/O. Support per-root cancellation and in-memory caching keyed by normalized root path. Listen to existing Git change notifications and file-write events to mark cached graphs stale without forcing disruptive automatic rebuilds.
- **TypeScript / JavaScript Analyzer**: Use the TypeScript Compiler API (promoted to a runtime dependency so packaged Electron builds include it) to load project configuration, resolve module paths and barrel re-exports, extract top-level/exported symbols with line and column positions, and resolve cross-file `CallExpression`, `NewExpression`, and JSX references via the `TypeChecker`. Layer an API/boundary pass on top to pair Electron IPC channels (`ipcMain.handle`/`on` ↔ `ipcRenderer.invoke`/`send`) and HTTP routes (Express/Fastify/Next.js) with client calls (`fetch`/HTTP clients).
- **Python Analyzer**: Execute a single batched Python `ast` helper via `python3` over discovered `.py` files to extract imports (absolute and relative, including aliases), functions, async functions, classes, methods, route decorators (FastAPI/Flask/Django), and resolved cross-file call sites with exact line/column numbers. Provide a built-in lightweight JS/TS fallback parser when `python3` is unavailable.
- **Fallback Multi-Language Analyzer**: Provide a lightweight regex/token pass for other common source extensions (e.g., Go, Rust) to extract imports, top-level definitions, and identifier call sites so non-TS/Python files still appear connected.
- **Graph Diagnostics & Metadata**: Compute derived graph properties in the main process before returning the payload:
  - Strongly connected components / cycle detection to flag circular dependency edges and participating nodes.
  - Entry-point heuristics (e.g., manifest/main entry files, top-level app files, route handlers) and zero-in-degree unused/isolated file detection.
  - Per-file line count, symbol count, and cross-file call weight (aggregated call-site count).
  - Live Git status enrichment by reusing the existing Git service for the target root.
- **Core Graph Data Shape**:
  - `RepoGraph`: `{ rootDir, builtAt, durationMs, truncated, files: GraphFileNode[], edges: GraphEdge[], cycles: string[][], stats }`
  - `GraphFileNode`: `{ id, absPath, relPath, dir, name, ext, language, loc, gitStatus?, isEntryPoint, isUnused, symbols: GraphSymbol[] }`
  - `GraphSymbol`: `{ id, fileId, name, kind, exported, line, column, signature? }`
  - `GraphEdge`: `{ id, sourceFileId, targetFileId, sourceSymbolId?, targetSymbolId?, kind: 'call' | 'ipc' | 'http' | 'import', label?, isCycle, weight, callSites: Array<{ line, column, snippet? }> }`
- **Renderer Canvas & Layout**: Use React Flow for the interactive zoom/pan canvas, custom file/group nodes, custom weighted edges, and corner minimap, paired with Dagre for deterministic hierarchical layouts (left-to-right and top-to-bottom). Keep filtering, neighborhood focus (1-hop / 2-hop), Git Impact blast-radius traversal (reverse reachability from changed files), folder collapse aggregation, and inspector list derivation inside a pure view-model module so UI state transformations remain deterministic and testable without a DOM.
- **Live Workspace Integration**: Derive open-editor file highlights and active-agent folder indicators from the existing workspace panes state (without duplicating pane lists, consistent with workspace state conventions). Opening a file or jumping to a call-site dispatches the existing `editor:open` command with `{ filePath, line, column }`, preserving editor reuse and dirty-file confirmation behavior.
- **Large Repository Guardrails**: Apply a configurable file cap with clear truncation notice and directory-scope filtering, and default plain `import` edges to off or muted while keeping `call` and `ipc`/`http` edges visible so graphs remain readable out of the box.
- **Visual Styling**: Style the graph canvas, file cards, badges, edges, toolbar, minimap, and inspector using JS Code's existing CSS custom properties (`--ui-bg-color`, `--ui-frost-opacity`, etc.) so it blends naturally with the app's dark frosted aesthetic.

## Testing Decisions

- **What makes a good test**: Tests should verify external behavior at the highest practical module seams—feeding real fixture files or realistic graph payloads in and asserting on observable outputs (resolved edges, detected cycles, blast-radius sets, visible nodes/edges, inspector entries, IPC client behavior)—rather than asserting on private helper internals, AST visitor implementation details, or DOM/React Flow internals.
- **Primary Testing Seams (two high-level seams)**:
  1. **Main-Process Graph Analysis Seam (`GraphService`)**: Test against temporary Git repositories created on disk covering:
     - TypeScript/JavaScript cross-file function calls, re-exports, and path resolution.
     - Electron IPC handler ↔ caller pairing and HTTP route ↔ `fetch` pairing.
     - Python AST resolution of absolute/relative imports, class/method calls, FastAPI/Flask routes, and fallback parser behavior when `python3` is unavailable.
     - `.gitignore` and ignored-folder filtering (`node_modules`, `dist`, `.venv`, `__pycache__`).
     - Circular dependency detection, entry-point & unused-file flagging, Git status enrichment, caching, and cancellation.
  2. **Renderer Graph View-Model & Host Client Seam (`graphViewModel` + `createHostClient`)**: Test pure graph-to-UI transformations covering:
     - Search, folder-scope filtering, and edge-kind toggles (`call`, `ipc`, `http`, `import`, `cycles`, `unused`).
     - Focus mode (1-hop and 2-hop incoming/outgoing neighborhood selection).
     - Git Impact (blast radius) reverse-caller traversal from modified/added files.
     - Collapsible folder group aggregation and edge re-routing to collapsed group nodes.
     - Live workspace badge derivation (open editors and running agent folders) and `HostClient` graceful fallback behavior.
- **Prior Art in the Codebase**: Mirrors the existing `node:test` + `assert/strict` test architecture used for the Audit feature: an engine integration test suite running against temporary Git repos on disk (analogous to the Audit engine suite) and a pure view-model + `HostClient` unit test suite (analogous to the Audit panel suite), executed via `npm test`, followed by `npm run typecheck` and `npm run build`.

## Out of Scope

- Editing code, renaming symbols, or refactoring directly inside graph nodes (all edits happen in the linked Editor pane).
- Runtime profiling, live execution tracing, or dynamic call-stack capture (analysis is purely static).
- Persisting custom manual node positions across app restarts.
- Adding a top-bar button or global keyboard shortcut to open the graph (opened via right-clicking a pinned folder in the sidebar).
- Deep compiler/LSP-grade AST resolution for languages beyond TypeScript, JavaScript, and Python (other languages receive lightweight fallback scanning only).
- Automatic full-repo re-indexing on every keystroke (instead, the pane marks the graph stale and lets the user refresh on demand).

## Further Notes

- Because no Terminal/Chat conversation lifecycle modules are modified, the TLA+ / TLC chat-lifecycle verification suite does not need model updates.
- Packaging note: Moving `typescript` to runtime `dependencies` ensures the TypeScript Compiler API is available inside packaged macOS/Windows Electron builds (`asar`), not only in `npm run dev`.
- If a repository has more files than the default render threshold, opening the graph with top-level folder groups collapsed by default keeps initial render fast and prevents an unreadable initial layout.
