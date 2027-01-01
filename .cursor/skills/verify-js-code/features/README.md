# JS Code verification map

This directory is the maintained source for verifying what a user can do in JS Code. Read this index first, then use the matching feature file as the recipe.

## Baseline preconditions

- Define `jsc` as shown in [`../SKILL.md`](../SKILL.md), then run `jsc launch` and `jsc doctor`. Every doctor line must say `ok`.
- Each feature file starts from a fresh launch, with the `fixture` folder pinned and collapsed and one empty tab.
- Never drive an instance that this verification run did not start.

## Driving conventions

- Run the commands in order and as written. Later steps rely on earlier ones.
- Stop at the first failure and run `jsc doctor`. Do not carry on: later clicks would land in the wrong state.
- Different feature files can run at the same time, each in its own run. One run takes one driver.
- Shortcuts are the macOS defaults. `Meta` is Command.

## Proof and skip reporting

- Name the feature, the sub-feature ID and the entry point with each piece of evidence.
- Report a path you could not reach with the command you tried and the precondition that was missing.
- Do not report an entry point as verified because a different one worked.

## Feature entry contract

Each file has a title, one paragraph on what the user sees, and four H2 sections in this order: `Sub-features`, `How to get to it (user POV)`, `Driving it with jsc`, `Gotchas`. Commands in the driving section are complete and run as written. Entry points listed but not driven are named in `Gotchas` with the reason.

## Features

- [Terminals](./terminals.md): open a shell or a command in a folder, exit, restart, minimize, launch an agent.
- [Tabs and panes](./tabs-and-panes.md): tabs, the Launch modal, the four-pane limit, closing with confirmation.
- [Files and editor](./files-and-editor.md): browse, open, edit, save, create, rename.
- [Git diff and Repo Graph](./diff-and-graph.md): view changes, map a folder's calls, find cycles and unused files.
- [Images and screenshots](./images.md): open an image, zoom, click a path in a terminal, the Screenshots panel.
- [Agents panel](./agents-panel.md): see each running agent's state diagram, jump to one.
- [Audit](./audit.md): run it, list changed files, open a diff.
- [Settings and shortcuts](./settings.md): change and persist settings, rebind keys.

## Not mapped yet

These exist in the app and have no recipe here. Say so instead of implying they were checked.

- **Chat mode replies, Overlord mode, Audit's `Send to Agent`, live agent states, context in a running agent**: need a real signed-in agent CLI, which this harness stubs.
- **GitHub panel**: needs `gh` signed in and a repo with a GitHub remote.
- **Plugins panel**: installing one needs network access, and removing one puts it in the user's real Trash. `Create & Sync` for a local skill has not been tried.
- **Usage bar**: needs signed-in CLIs. Here `agy` and `claude` read `unavailable` because of the stubs, and `codex` reads 0%.
