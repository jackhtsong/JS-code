---
name: verify-chat-lifecycle
description: "Formally verify shared conversation mutual exclusion and Terminal/Chat process lifecycle with TLA+ / TLC. Use when editing electron/ipc/pty.ts, electron/ptyManager.ts, electron/agentChats.ts, electron/chat/chatManager.ts, src/modules/terminal/index.tsx, or src/modules/chat/ChatPane.tsx."
---

# Verify Chat & Terminal Conversation Lifecycle

Checks that a single JS Code pane sharing one `claude` or `agy` conversation between Terminal mode and Chat mode cannot leak orphaned terminal processes, run stale restarts, spawn cancelled chat turns, or let two CLI processes open the same conversation at once.

## Properties and harm

- **`NoOrphanedPty`**: If the main process tracks a live terminal session for the pane, the pane is still in Terminal mode. *Harm:* switching to Chat mode or closing the pane can leave a hidden terminal process running in the background.
- **`NoConcurrentConversationProcesses`**: At most one live CLI process (terminal or chat) has the shared conversation open at any instant. *Harm:* two processes writing to the same saved session can corrupt or lose conversation history.
- **`NoStaleRunActive`**: If the main process tracks a live terminal session, its restart count matches the pane's current restart count. *Harm:* output, access confirmations, or exits from a superseded start overwrite the current session.
- **`NoStaleSendSpawns`**: An active, un-aborted chat turn that has not finished must belong to Chat mode and match the turn currently displayed in the composer. *Harm:* a stopped or pre-switch message still launches a CLI process and acts on the repo behind the user's back.
- **`TypeOK`**: Every model variable stays within its expected domain.

## Coverage record

- **Sync commit**: `1d792b7aeee4c7d8f65288d0d71607a5ba6e63e2`
- **Model**: `verification/chat-lifecycle/ChatLifecycle.tla`
- **Config**: `verification/chat-lifecycle/ChatLifecycle.cfg`
- **View**: `verification/chat-lifecycle/ChatLifecycle.view.mjs`
- **Covered files and functions**:
  - `electron/ipc/pty.ts` — `registerPtyIpc` (`pty:create`, `pty:kill`, `runs`, `creating`)
  - `electron/ptyManager.ts` — `PtyManager` (`create`, `kill`, `onExit`, `waitForExit`, `extraEnv`)
  - `electron/agentChats.ts` — `AgentChats` (`launch`, `suspend`, `forget`, `resumeForChat`, `waitForChatExit`)
  - `electron/chat/chatManager.ts` — `ChatManager` (`endPrevious`, `resumeId`, `send`, `abort`, `kill`)
  - `src/modules/terminal/index.tsx` — `switchViewMode`, `restartTerminal`, `onClose`, `onExit`
  - `src/modules/chat/ChatPane.tsx` — `handleSend`, `handleAbort`, `turn_done`/`exit` handling

Before trusting a result after editing code, check whether covered files changed since the sync commit:

```bash
git diff 1d792b7aeee4c7d8f65288d0d71607a5ba6e63e2 -- electron/ipc/pty.ts electron/ptyManager.ts electron/agentChats.ts electron/chat/chatManager.ts src/modules/terminal/index.tsx src/modules/chat/ChatPane.tsx
```

If that diff shows behavior changes not yet reflected in `ChatLifecycle.tla`, update the model from the code first before judging the check result.

## Run the check

```bash
npm run verify:chat-lifecycle
```

The runner uses Node.js and Java 11+ (auto-detecting `/Library/Java/JavaVirtualMachines/*/Contents/Home/bin/java` on macOS if `java` on `PATH` is the macOS stub, or honoring `JAVA`), and caches pinned `tla2tools.jar` v1.7.4 (SHA-256 `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`) in `.verification-cache/` (honoring `TLA2TOOLS` if set).

Read every TLC result with the `/statechart` skill so invariant violations appear as shortest plain-English paths and passing checks draw a statechart. Pass `verification/chat-lifecycle/ChatLifecycle.tla` and `verification/chat-lifecycle/ChatLifecycle.view.mjs` to `/statechart`.

## Baseline findings at `1d792b7`

At commit `1d792b7aeee4c7d8f65288d0d71607a5ba6e63e2`, the real code passes `TypeOK` and `NoStaleSendSpawns`, and **fails** three invariants (all confirmed by replaying against compiled `dist-electron/`):

1. **`NoOrphanedPty`**: `PtyManager.create` (`electron/ptyManager.ts`) awaits `this.extraEnv` without re-checking `creatingToken` from `electron/ipc/pty.ts`. Calling `pty:kill` (switching to Chat mode or closing the pane) while `extraEnv` is pending lets the old `create` resume and spawn a live PTY after the kill.
2. **`NoStaleRunActive`**: In the same `await this.extraEnv` window, a restart (`pty:create` with `run = 1`) is overwritten when the earlier `run = 0` `create` resumes and installs its PTY into `PtyManager.sessions` while `runs.get(id)` is already `1`. (`pty:exit` still carries `options.run = 0` from the closure, so the renderer filters the exit event, but `ptyManager.write`, `pty:data`, `pty:access`, and `pty:chatState` talk to the stale process under `run = 1`.)
3. **`NoConcurrentConversationProcesses`**: Both `AgentChats.launch` (`waitForChatExit(id, 5000)`, `waitForExit(id, 3000)`) and `ChatManager.endPrevious` (`waitForChatExit(id, 1000)`, `waitForPtyExit(id, 3000)`) ignore `false` timeout returns and proceed to spawn a second process on the same conversation. The `await this.extraEnv` gap also lets a superseded terminal launch spawn alongside a new process.

Do not weaken those invariants to make the check pass. Report them as findings until the product code fixes them.

## Tell a real bug from a modeling error

When an invariant fails:

1. Build the main process (`npm run build`).
2. Replay every step of the shortest counterexample from `/statechart` against the real compiled handlers in `dist-electron/` (`ipc/pty.js`, `ptyManager.js`, `agentChats.js`, `chat/chatManager.js`) using minimal mocks for `electron`, `node-pty`, and `child_process`.
3. If every step happens in the real code and breaks the invariant, it is a **real bug** — report the counterexample as plain-English steps and do not weaken the invariant.
4. If a step cannot happen in the real code (for example, a missing guard or merged synchronous block), it is a **modeling error** — fix `ChatLifecycle.tla` to match the code and rerun.

## Updating the verification

When an intended code change alters one of the covered functions:

1. Update the matching action(s) in `verification/chat-lifecycle/ChatLifecycle.tla` so each indivisible step matches one synchronous block between `await` points, keeping file/line comments accurate.
2. Run `npm run verify:chat-lifecycle` and inspect the output with `/statechart`.
3. Confirm each passing invariant can still fail by temporarily removing its guard in the model and code (or checking on a scratch break), then reverting the scratch break.
4. Only after confirming the model accurately describes the new commit, update the **Sync commit** hash above to the new commit.

## Bounds and what is out of scope

- **Bounds**: One pane (`claude` or `agy`), fixed working directory, `MaxOps = 3` total launch/send operations, `MaxRestarts = 1`.
- **Assumptions**:
  - `AgentChats` transcript existence/cleaning checks are treated as passing for a resumable session (modeling `agy` directly and `claude` when a valid saved transcript exists).
  - Timer waits (`waitForChatExit`, `waitForExit`, `waitForPtyExit`) can either observe real exit or time out (`false`).
- **Out of scope**:
  - Codex sessions (separate `codexSessions` map, not shared with terminal PTYs).
  - Multiple panes or changing `cwd` / removing folders.
  - `/add-dir` permission confirmation and `AccessDetector` parsing races.
  - Renderer React effect ordering beyond one `pty:create` per mount/restart and single-flight `uiStreaming` in `ChatPane`.
