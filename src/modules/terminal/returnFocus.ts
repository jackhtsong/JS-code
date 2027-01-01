/**
 * Calls `focus` when a click or a closing dialog leaves the keyboard nowhere, or on a button that was
 * clicked with the mouse. Leaves text fields, open dialogs and menus, and selected text alone.
 */
export function returnFocusWhenLost(focus: () => void): () => void {
  let pressed = false;
  const check = (clicked: boolean) =>
    // Later, so that whatever the event opens or focuses comes first.
    window.setTimeout(() => {
      if (pressed || !document.hasFocus()) return;
      const active = document.activeElement;
      const lost = !active || active === document.body || (clicked && active.tagName === 'BUTTON');
      if (!lost || document.querySelector('.modal-backdrop, .context-menu')) return;
      if (document.getSelection()?.isCollapsed === false) return;
      focus();
    });

  const listeners: [string, (e: Event) => void][] = [
    ['pointerdown', () => (pressed = true)],
    ['pointerup', () => (pressed = false)],
    ['pointercancel', () => (pressed = false)],
    // Pressing a button with the keyboard also clicks it, with a detail of 0.
    ['click', (e) => check((e as MouseEvent).detail > 0)],
    ['focusout', () => check(false)],
    ['keyup', () => check(false)],
  ];
  for (const [type, listener] of listeners) window.addEventListener(type, listener, true);
  return () => {
    for (const [type, listener] of listeners) window.removeEventListener(type, listener, true);
  };
}
