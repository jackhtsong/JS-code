# Agents pane

One pane lists every running `claude`, `agy` and `codex` pane, from all tabs, with what each is doing. A user can jump from a row to its agent.

## Sub-features

- `agents-open` opens the pane, or focuses the one already open.
- `agents-empty` says how to start an agent when none runs.
- `agents-row` shows an agent and its state.
- `agents-diagram` expands a row to that agent's state diagram.
- `agents-goto` focuses the agent's pane.
- `agents-tray` minimizes, restores and closes the pane.

## How to get to it (user POV)

- `Agents` in the top bar. There is no shortcut.

## Driving it with jsc

Preconditions: fresh launch, doctor passes.

- **Open.** `jsc click 'title=See what each agent is doing'` and `jsc wait css=.agents-empty --contains 'No agents open'`. A second click does not open another: `jsc click 'title=See what each agent is doing'` and `jsc count css=.agents-pane | grep -x 1`.
- **An exited agent is not listed.** `jsc click 'title=Launch claude' --in .root-row --hover '.root-row .tree-name'`, `jsc wait css=.pane-exit-bar --contains 'Exited (1)'` and `jsc wait css=.agents-empty`.
- **Row.** Chat mode needs no live process until a message is sent, so the pane counts as running: `jsc click 'title=Switch to Chat GUI'`. The row appears: `jsc wait css=.agent-row --contains fixture` and `jsc wait css=.agent-row --contains Idle`. Capture it: `jsc shot agents`.
- **Diagram.** Rows start collapsed: `jsc wait css=.agent-diagram --gone`. Expand it: `jsc click css=.agent-row-toggle` and `jsc attr css=.agent-diagram aria-label | grep 'Current state: Idle'`. Capture it: `jsc shot agents-diagram`. Collapse it: `jsc click css=.agent-row-toggle` and `jsc wait css=.agent-diagram --gone`.
- **Go to it.** Focus the Agents pane first: `jsc click css=.pane-label --in .agents-pane` and `jsc wait css=.agents-pane.focused`. Then `jsc click 'title=Go to agent'` and `jsc wait css=.chat-pane.focused`.
- **Tray.** `jsc click 'title=Minimize to tray' --in .agents-pane` and `jsc wait css=.agents-pane --gone`. Restore it: `jsc click 'title=Restore agents'` and `jsc wait css=.agents-pane`.
- **Close.** `jsc click 'title=Close agents'` and `jsc wait css=.agents-pane --gone`. The agent stays: `jsc count css=.chat-pane | grep -x 1`.

## Gotchas

- The Agents pane also has the class `terminal-pane`, so it is counted by `css=.terminal-pane`.
- Not driven: `Working` and `Feedback`, the task and step text, the wait timer and subagents. They need reports from a real agent CLI. Codex terminals never report.
