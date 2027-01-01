# Images and screenshots

A user opens an image in a pane, from the sidebar, a path in a terminal, or the Screenshots side panel, which lists the images claude opens.

## Sub-features

- `image-open` shows an image, reusing the tab's image pane.
- `image-zoom` switches between fitting the pane and actual size.
- `image-link` opens an image path clicked in a terminal.
- `screenshots-panel` lists the images claude opened, newest first, with a dot on the icon for new ones.

## How to get to it (user POV)

- Click an image in the sidebar, or an image path in a terminal.
- The `Screenshots` icon in the top bar. There is no shortcut.

## Driving it with jsc

Preconditions: fresh launch, doctor passes. Add an image: `cp src/assets/logos/codex.png "$(jsc info project)/shot.png"`.

- **Open.** `jsc click text=fixture --in .sidebar-tree`, `jsc click text=shot.png --in .sidebar-tree` and `jsc wait css=.image-pane --contains shot.png`. It is drawn: `jsc eval "document.querySelector('.image-body img').naturalWidth > 0"` gives `true`. Capture it: `jsc shot image`.
- **Zoom.** `jsc click 'title=Actual size'` and `jsc wait css=.image-body.actual-size`. Back: `jsc click 'title=Fit to pane'`.
- **Close.** `jsc click 'title=Close image'` and `jsc wait css=.image-pane --gone`.
- **Link.** Open a terminal: `jsc click 'title=Open terminal (zsh)' --in .root-row --hover '.root-row .tree-name'`. Fill it with the path, so that it lies under the center: `jsc type 'clear; for i in {1..60}; do printf "shot.png %.0s" {1..12}; echo; done'` and `jsc press Enter`. Then `jsc hover css=.xterm-screen`, `jsc click css=.xterm-screen` and `jsc wait css=.image-pane --contains shot.png`.
- **Panel.** `jsc click label=Screenshots --in '[aria-label="Side panels"]'` and `jsc wait css=.screenshots-empty`. Close it: `jsc click 'title=Close screenshots'` and `jsc wait css=.screenshots-panel --gone`.

## Gotchas

- The center of the terminal can fall on the space between two paths. Hover first and check that a link is underlined.
- Not driven: a filled Screenshots panel. It needs hook reports from a claude terminal, which the stub does not send.
- Never click an `https` link in a terminal: it opens the user's browser.
