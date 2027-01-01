# Audit

A side panel runs the linters and tests a repo is set up for and lists the changed files with their problems and coverage. A user can open a file or its diff from the list.

## Sub-features

- `audit-open` toggles the panel for the current repo.
- `audit-run` runs the audit and shows the result.
- `audit-diff` opens a changed file's diff.

## How to get to it (user POV)

- `Audit` in the top bar. The same button closes it.

## Driving it with jsc

Preconditions: fresh launch, doctor passes.

- **Open.** `jsc click label=Audit --in '[aria-label="Side panels"]'` and `jsc wait css=.audit-panel --contains 'Linters: none detected'`.
- **Run.** `jsc click 'title=Run linters, tests, and diff coverage audit'` and `jsc wait css=.audit-summary --timeout 20000`. Both changed files are listed: `jsc wait css=.audit-panel --contains '2 files changed'`, `jsc wait css=.audit-panel --contains src/format.ts` and `jsc wait css=.audit-panel --contains notes.md`. Capture it: `jsc shot audit`.
- **Diff.** `jsc click 'title=View diff for src/format.ts'` and `jsc wait css=.diff-line.add --contains '!'`.
- **Close.** `jsc click label=Audit --in '[aria-label="Side panels"]'` and `jsc wait css=.audit-panel --gone`.

## Gotchas

- The fixture has no linter or test runner, so this proves the panel and the changed-file list, not lint, test or coverage results. `tests/audit-*.test.mjs` cover those.
- Not driven: `Send to Agent` (needs a real agent, and otherwise overwrites the user's clipboard), canceling a run, and the Lint and Coverage tabs.
