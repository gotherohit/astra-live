import { globalShortcut } from 'electron';

/** The first one that no other program has taken is used. */
const LISTEN_SHORTCUTS = ['Ctrl+Shift+Space', 'Alt+Shift+Space', 'Ctrl+Shift+F9'];
export const PREFERRED_SHORTCUT = LISTEN_SHORTCUTS[0];

export class HotkeyManager {
  /** What the user can press; null when every choice is taken. */
  shortcut: string | null = null;

  register(onToggleListen: () => void): string | null {
    this.shortcut ??= LISTEN_SHORTCUTS.find((keys) => globalShortcut.register(keys, onToggleListen)) ?? null;
    return this.shortcut;
  }

  unregisterAll(): void {
    globalShortcut.unregisterAll();
    this.shortcut = null;
  }
}
