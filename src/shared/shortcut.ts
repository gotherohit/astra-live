/** Keys as Electron names them, e.g. "Ctrl+Shift+Space". Used by the settings page and the main process. */

export const DEFAULT_SHORTCUT = 'Ctrl+Shift+Space';

const NAMED: Record<string, string> = {
  Space: 'Space', Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Enter: 'Enter', Backspace: 'Backspace', Tab: 'Tab',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.',
  Slash: '/', Backslash: '\\', Backquote: '`'
};
const KEY = /^(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4]))$/;
const MODIFIERS = ['Ctrl', 'Alt', 'Shift'];

export interface PressedKeys {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/** Null while only Ctrl, Alt, Shift or an unknown key is down. */
export function shortcutFromKeys(e: PressedKeys): string | null {
  const key = NAMED[e.code] ?? e.code.replace(/^(?:Key|Digit)(?=.$)/, '');
  if (!NAMED[e.code] && !KEY.test(key)) return null;
  return [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', key].filter(Boolean).join('+');
}

/** Why these keys cannot be used; null when they can. */
export function shortcutProblem(shortcut: string): string | null {
  const parts = shortcut.split('+');
  const key = parts.pop() ?? '';
  const known = KEY.test(key) || Object.values(NAMED).includes(key);
  if (!known || parts.some((p) => !MODIFIERS.includes(p)) || new Set(parts).size !== parts.length) return 'These keys cannot be used';
  const isF = /^F\d+$/.test(key);
  const free = isF && Number(key.slice(1)) > 12; // no keyboard program uses F13 and up by itself
  // A global shortcut is taken away from every app, and Astra Live itself presses keys like Ctrl+S.
  if (!free && parts.length < (isF ? 1 : 2)) {
    return isF ? 'Add Ctrl, Alt or Shift: apps use this key themselves' : 'Use two of Ctrl, Alt and Shift plus a key: apps use the shorter ones themselves';
  }
  return null;
}
