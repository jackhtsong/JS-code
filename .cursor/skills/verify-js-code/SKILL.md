---
name: verify-js-code
description: "Launch an isolated copy of JS Code (the macOS Electron desktop app in this repo), drive its real interface over the DevTools protocol, and capture screenshots and text as proof. Use to prove a change works in the running app, to reproduce a UI bug, or to check the sidebar, editor, terminals, tabs, Git diff, Repo Graph, Agents panel, Audit or settings."
---

# Verify JS Code

The surface is a macOS Electron window. `scripts/jsc.mjs` builds the app, starts a private copy of it, clicks and types with real input events, and saves evidence. It adds no dependencies: it needs Node 22+, git, and an installed `node_modules`.

Run everything from the repo root. The examples and the feature map write `jsc` for the script, so define it in each new shell:

```bash
jsc() { .cursor/skills/verify-js-code/scripts/jsc.mjs "$@"; }
```

`jsc` with no arguments prints every command and the locator syntax. Any failed step exits non-zero and says why.

This skill does not cover the TLA+ model of the Terminal/Chat process lifecycle. For that, use `.agents/skills/verify-chat-lifecycle/SKILL.md`.

## Launch

```bash
jsc launch
```

This runs `npm run build`, seeds a scratch home folder, starts Electron, and returns only once the fixture project and its Git status are drawn in the sidebar. It prints the run's details as JSON. If launch fails, it cleans up after itself and names the log to read.

- `--no-build` skips the build. Use it only if nothing in `src/` or `electron/` changed since the last one; doctor checks this.
- `--run <id>` names the run. With several runs active, pass `--run <id>` to every command, or set `JSC_RUN=<id>` for the ones after `launch`, which ignores it.
- A window opens on the user's screen and may take focus once. After that the run does not need focus, and it keeps working behind other windows.
- If the terminal fails to start with a `node-pty` error, run `npm run rebuild`.

**Isolation.** Each run has its own `HOME`, `TMPDIR`, Electron profile and DevTools port, so runs can go side by side and next to the user's own JS Code. Drive one run from one shell at a time: two scripts on the same run steal each other's pointer and focus. To go faster, build once, then launch several runs with `--no-build`.

**Scaffolding.** The run stubs three things that would otherwise reach the user's accounts. The app reads the Claude token through `security` at startup, so that is stubbed to find nothing. `claude`, `codex` and `agy` are stubbed to print `<name> is stubbed in verification runs` and exit 1. Chromium uses a mock keychain. API keys and tokens from the calling shell are not passed on.

**Fixture.** A Git repo named `fixture`, already pinned, in the scratch home:

| File | Why it is there |
| --- | --- |
| `src/index.ts` → `src/greet.ts` → `src/format.ts` | a chain of calls |
| `src/cycleA.ts`, `src/cycleB.ts` | import each other |
| `src/orphan.ts` | nothing uses it |
| `src/format.ts` | modified since the commit |
| `notes.md` | untracked |

## Doctor

```bash
jsc doctor
```

Read-only. It checks that the process is the one this run started, the build is newer than the source, the app started after the build, the page is this checkout's, the home folder is the scratch one, and no modal is open. Run it before the first drive and again after anything surprising. If it fails and the message does not say how to recover, run `jsc stop` and `jsc launch`.

## Drive

Pick the feature in [`features/README.md`](features/README.md) and follow its file. The pattern is act, wait for the result, then check it a second way:

```bash
jsc click text=fixture --in .sidebar-tree
jsc wait text=src --in .sidebar-tree
```

- **Locators**: prefer `title=`, `label=`, `placeholder=` and `text=` over `css=`. Scope with `--in <css>`. An ambiguous click fails instead of guessing; narrow it, or add `--nth`.
- **Sidebar rows**: click the name (`text=fixture --in .sidebar-tree`), not the row. Hovering a row puts launch buttons under its center. To use those buttons, add `--hover '.root-row .tree-name'` to the click.
- **Terminals** draw to a canvas. Read them with `jsc term`, which prints the same output stream the terminal receives. It includes the echo of what you typed, so wait for something only the command's result contains, such as `$((6*7))` giving `42`.
- **Browser dialogs** (`window.confirm`, `alert`) need `--dialog accept` or `--dialog dismiss` on the command that opens them. An unexpected one is dismissed and fails the command.
- **Waiting**: use `jsc wait`, not `sleep`.

Never drive these. They leave the sandbox or open native windows that the harness cannot see or close:

- `Pin folder`, `Browse`, wallpaper `Upload`, and the launchers beside the new-tab button: native file dialogs.
- `Move to Trash`: puts files in the user's real Trash.
- `Copy path` and clicking a pane's path: overwrite the user's clipboard.
- `Open in default app` and `Reveal in Finder`: open other apps.

## Evidence

```bash
jsc shot <name>
```

This writes `<name>.png` and `<name>.txt` (the accessibility text) to `.verification-cache/verify-js-code/<run>/evidence/`, next to `app.log`. The folder is gitignored and survives `stop`. `jsc info evidence` prints its path.

A proof needs all of these:

- The real user path: clicks and keys through `jsc`. `jsc eval` is for looking only. Never call `window.jscode` to change something and count it as proof.
- The action and the state it produced, not only the final screen.
- The side effect as well as the screen: the file on disk under `jsc info project`, or the saved setting in `js-code-settings.json` under `jsc info userData`.
- No claim about real agents. The stubs prove that JS Code starts a CLI and handles its exit, nothing more.

Screenshots show a flat gray sidebar because the window's blur effect is not captured. That is not a bug.

## Cleanup

```bash
jsc stop
```

This kills the app this run started and its child processes, deletes the scratch home and profile, keeps the evidence, and lists it. Run it after every attempt, including failed ones. Do not quit the app another way: with a terminal running it opens a native "Quit JS Code?" prompt. Never kill Electron or JS Code by name, because the user may have their own copy open.
