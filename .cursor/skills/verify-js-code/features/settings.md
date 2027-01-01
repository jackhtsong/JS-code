# Settings and shortcuts

A user changes how the app looks and behaves in a side panel, rebinds keyboard shortcuts, and finds the choices kept the next time the app opens.

## Sub-features

- `settings-open` toggles the panel.
- `settings-mode` picks Terminal or Chat GUI for new agents.
- `settings-color` changes the background.
- `settings-rebind` records a new shortcut, which works at once.
- `settings-reset` restores the default shortcuts.

## How to get to it (user POV)

- `Settings` in the top bar, or Command+comma. The same button and key close it.

## Driving it with jsc

Preconditions: fresh launch, doctor passes.

- **Keyboard entry.** `jsc press Meta+,` and `jsc wait css=.settings-panel`. Close it the same way: `jsc press Meta+,` and `jsc wait css=.settings-panel --gone`.
- **Button entry.** `jsc click label=Settings --in '[aria-label="Side panels"]'` and `jsc wait css=.settings-panel`.
- **View mode.** `jsc click 'text=Chat GUI' --in .settings-panel` and `jsc wait css=.settings-seg-btn.active --contains 'Chat GUI'`. It is saved: `grep '"cliViewMode": "chat"' "$(jsc info userData)/js-code-settings.json"`.
- **Background.** `jsc click label=Midnight --in '[aria-label="Background presets"]'` and `jsc wait css=.settings-color-hex --contains '#0f1628'`. It is saved: `grep '"uiBgColor": "#0f1628"' "$(jsc info userData)/js-code-settings.json"`. Capture it: `jsc shot settings`.
- **Rebind.** The third shortcut button is `Toggle sidebar`: `jsc click css=.keybind-btn --nth 2`, `jsc wait 'text=Press keys...'`, `jsc press Meta+Shift+x`. It is saved: `grep '"toggleSidebar": "Mod+Shift+X"' "$(jsc info userData)/js-code-settings.json"`.
- **Use it.** `jsc press Meta+Shift+x` and `jsc wait css=.sidebar --gone`. Capture it: `jsc shot sidebar-hidden`. Bring it back: `jsc click 'title^=Show sidebar'` and `jsc wait css=.sidebar`.
- **Reset.** `jsc click 'title=Reset all keybindings to defaults'`. It is saved: `grep '"toggleSidebar": "Mod+B"' "$(jsc info userData)/js-code-settings.json"`. The default works again: `jsc press Meta+b` and `jsc wait css=.sidebar --gone`.

## Gotchas

- While a shortcut button says `Press keys...`, it swallows every key. Press Escape to cancel.
- Changing the view mode affects agents launched later, not panes already open.
- The color sliders save when the mouse is released. The presets save at once.
- Not driven: the sliders, the workspace image (native file dialog), and settings surviving a relaunch. The harness gives every launch a fresh profile, so persistence is proven only as far as the saved file.
