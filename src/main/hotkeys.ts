import { globalShortcut } from 'electron';

export const TOGGLE_LISTEN_ACCELERATOR = 'CommandOrControl+Shift+Space';

export class HotkeyManager {
  private registered = false;

  register(onToggleListen: () => void): boolean {
    if (this.registered) return true;
    const ok = globalShortcut.register(TOGGLE_LISTEN_ACCELERATOR, () => {
      onToggleListen();
    });
    this.registered = ok;
    if (!ok) {
      console.warn(`[HotkeyManager] Failed to register ${TOGGLE_LISTEN_ACCELERATOR}`);
    }
    return ok;
  }

  unregisterAll(): void {
    globalShortcut.unregisterAll();
    this.registered = false;
  }
}
