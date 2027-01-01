# Agents panel

A side panel on the right shows every running `claude`, `agy` and `codex` pane, from all tabs, as a state diagram. A user can jump from a diagram to its agent.

## Sub-features

- `agents-open` toggles the panel.
- `agents-empty` says how to start an agent when none runs.
- `agents-diagram` shows an agent and its state, with its running subagents as capsules under Working.
- `agents-goto` focuses the agent's pane.

## How to get to it (user POV)

- The `Agents` icon in the top bar. There is no shortcut.

## Driving it with jsc

Preconditions: fresh launch, doctor passes.

- **Open.** `jsc click 'title=See what each agent is doing'` and `jsc wait css=.agents-empty --contains 'No agents open'`.
- **An exited agent is not listed.** `jsc click 'title=Launch claude' --in .root-row --hover '.root-row .tree-name'`, `jsc wait css=.pane-exit-bar --contains 'Exited (1)'` and `jsc wait css=.agents-empty`.
- **Diagram.** Chat mode needs no live process until a message is sent, so the pane counts as running: `jsc click 'title=Switch to Chat GUI'`. Its diagram appears: `jsc wait css=.agents-item --contains fixture` and `jsc attr 'css=.agent-diagram svg' aria-label | grep 'Current state: Idle'`. Capture it: `jsc shot agents`.
- **Go to it.** Open a second tab first: `jsc press Meta+t` and `jsc wait css=.chat-pane --gone`. Then `jsc click 'title=Go to agent'` and `jsc wait css=.chat-pane.focused`.
- **Close.** `jsc click 'title=Close agents'` and `jsc wait css=.agents-panel --gone`. The agent stays: `jsc count css=.chat-pane | grep -x 1`.

## Gotchas

- Not driven: `Working` and `Feedback`, the task and step text, the wait timer and subagents. They need reports from a real agent CLI. Codex terminals never report.
