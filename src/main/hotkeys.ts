import { globalShortcut } from 'electron';
import { DEFAULT_SHORTCUT, shortcutProblem } from '../shared/shortcut';

/** Used when another program has the wanted one. */
const OTHERS = [DEFAULT_SHORTCUT, 'Alt+Shift+Space', 'Ctrl+Shift+F9'];

export class HotkeyManager {
  /** What the user can press; null when every choice is taken. */
  shortcut: string | null = null;
  private onPress: () => void = () => {};

  /** Takes the wanted keys, or else the first ones that no other program has. */
  register(wanted: string, onPress: () => void): string | null {
    this.onPress = onPress;
    this.shortcut = [...new Set([wanted, ...OTHERS])].find((keys) => this.take(keys)) ?? null;
    return this.shortcut;
  }

  /** Returns why it did not work; then the old keys still do. */
  change(keys: string): string | null {
    const problem = shortcutProblem(keys);
    if (problem) return problem;
    const old = this.shortcut;
    if (old) globalShortcut.unregister(old);
    if (this.take(keys)) {
      this.shortcut = keys;
      return null;
    }
    if (old && !this.take(old)) this.shortcut = null;
    return `Another program uses ${keys}`;
  }

  /** While the user presses new keys, the current ones must reach the settings page. */
  pause(paused: boolean): void {
    if (!this.shortcut) return;
    if (paused) globalShortcut.unregister(this.shortcut);
    else if (!globalShortcut.isRegistered(this.shortcut)) this.take(this.shortcut);
  }

  unregisterAll(): void {
    globalShortcut.unregisterAll();
    this.shortcut = null;
  }

  private take(keys: string): boolean {
    try {
      return globalShortcut.register(keys, () => this.onPress());
    } catch {
      return false; // not a key on this system
    }
  }
}
