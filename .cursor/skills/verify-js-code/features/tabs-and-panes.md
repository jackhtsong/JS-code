# Tabs and panes

A user groups panes into tabs, creates a folder and launches into it, and sees up to four panes at once. Extra panes wait in a tray, and closing a tab that has panes asks first.

## Sub-features

- `launch-modal` creates a folder and opens a CLI in it.
- `launch-clone` clones a repo into the parent folder and opens a CLI in it.
- `tab-new`, `tab-switch` and `tab-rename` manage tabs.
- `pane-limit` minimizes panes beyond the fourth.
- `tab-close` confirms before closing a tab with panes.

## How to get to it (user POV)

- Launch modal: the `Launch` rocket icon in the top bar, `Launch` on the empty workspace, Command+Shift+N, or `Launch...` in a folder's right-click menu.
- New tab: `+` beside the tabs, or Command+T.
- Switch tabs: click one, or Command+1 to Command+9.
- Rename a tab: double-click or right-click it.
- Close a tab: the `x` on it, shown when there is more than one tab.

## Driving it with jsc

Preconditions: fresh launch, doctor passes.

- **Launch into a new folder.** `jsc press Meta+Shift+n` and `jsc wait 'text=Create & Launch'`. The folder name field has focus: `jsc type made-here`. Pick zsh: `jsc click text=zsh --in .cli-choice-grid`. Submit: `jsc click 'text=Create & Launch'`. A pane named after the folder opens: `jsc wait css=.pane-label --contains made-here` and `jsc term --contains 'verify$'`. The folder exists: `ls -d "$(jsc info project)/made-here"`.
- **Clone a repo.** Serve one locally, so that no network is needed: `git clone -q --bare "$(jsc info project)" "$(jsc info home)/remotes/demo"` and `HOME="$(jsc info home)" git config --global "url.file://$(jsc info home)/remotes/.insteadOf" https://github.com/acme/`. Open the modal: `jsc press Meta+Shift+n`. `jsc click 'placeholder=owner/repo or git URL'` and `jsc type acme/demo`. The button changes: `jsc wait 'text=Clone & Launch'`. `jsc click text=zsh --in .cli-choice-grid` and `jsc click 'text=Clone & Launch'`. A pane named after the repo opens: `jsc wait css=.pane-label --contains demo`. The clone exists: `git -C "$(jsc info project)/demo" log --oneline`.
- **New tab.** `jsc press Meta+t`. An empty second tab is active: `jsc wait css=.workspace-tab.active --contains 'Tab 2'`.
- **Switch.** `jsc press Meta+1` and `jsc wait css=.workspace-tab.active --contains 'Tab 1'`.
- **Rename.** `jsc click 'text=Tab 1' --in .workspace-tab --double`, `jsc press Meta+a`, `jsc type Renamed`, `jsc press Enter`, `jsc wait text=Renamed --in .workspace-tab`.
- **Fill the tab.** Open four more terminals. First: `jsc click 'title=Open terminal (zsh)' --in .root-row --hover '.root-row .tree-name'`. Second: `jsc click 'title=Open terminal (zsh)' --in .root-row --hover '.root-row .tree-name'`. Third: `jsc click 'title=Open terminal (zsh)' --in .root-row --hover '.root-row .tree-name'`. Fourth: `jsc click 'title=Open terminal (zsh)' --in .root-row --hover '.root-row .tree-name'`.
- **Limit.** Five panes exist, four are visible and one is in the tray: `jsc wait css=.tray-chip`, `jsc count css=.terminal-pane | grep -x 4` and `jsc count css=.tray-chip | grep -x 1`. Capture it: `jsc shot workspace`.
- **Cancel a close.** `jsc click 'title=Close tab' --in .workspace-tab.active`. The prompt names the tab and its panes: `jsc wait css=.confirm-modal --contains 'closes the 5 panes'`. Decline: `jsc click text=Cancel --in .confirm-modal`. Nothing closed: `jsc count css=.workspace-tab | grep -x 2`.
- **Close.** `jsc click 'title=Close tab' --in .workspace-tab.active` and `jsc click 'text=Close tab' --in .confirm-modal`. One tab is left: `jsc count css=.workspace-tab | grep -x 1`. Capture it: `jsc shot tab-closed`.

## Gotchas

- Escape does not close the Launch or Custom command modal. Use `jsc click text=Cancel`. Escape does close the tab confirmation.
- `Cancel` during a clone stops the clone and keeps the modal open. A second `Cancel` closes it.
- The Launch modal starts on the CLI used last, `claude` in a fresh run. Pick zsh first.
- Locators match visible elements only, so panes in other tabs and in the tray are not counted.
- Not driven: moving, swapping and splitting panes by dragging, dropping a pane on a tab (HTML drag and drop), and the launchers beside `+` (native folder dialog).
