import { beforeEach, describe, expect, it, vi } from 'vitest';

const taken = new Set<string>();
const held = new Map<string, () => void>();
vi.mock('electron', () => ({
  globalShortcut: {
    register: (keys: string, run: () => void) => !taken.has(keys) && !held.has(keys) && Boolean(held.set(keys, run)),
    unregister: (keys: string) => held.delete(keys),
    isRegistered: (keys: string) => held.has(keys),
    unregisterAll: () => held.clear()
  }
}));

import { HotkeyManager } from '../src/main/hotkeys';
import { DEFAULT_SHORTCUT, shortcutFromKeys, shortcutProblem } from '../src/shared/shortcut';

const press = (code: string, mods = '') =>
  shortcutFromKeys({
    code,
    ctrlKey: mods.includes('c'),
    altKey: mods.includes('a'),
    shiftKey: mods.includes('s'),
    metaKey: false
  });

describe('choosing a shortcut', () => {
  it('names the pressed keys, and waits while only Ctrl, Alt or Shift is down', () => {
    expect(press('Space', 'cs')).toBe(DEFAULT_SHORTCUT);
    expect(press('KeyM', 'ca')).toBe('Ctrl+Alt+M');
    expect(press('Digit1', 'as')).toBe('Alt+Shift+1');
    expect(press('F9', 'c')).toBe('Ctrl+F9');
    expect(press('ControlLeft', 'c')).toBeNull();
    expect(press('Numpad1', 'cs')).toBeNull();
  });

  it('refuses keys that apps need themselves', () => {
    for (const bad of ['A', 'Ctrl+S', 'Alt+F', 'Shift+A', 'F5', 'Space', '', 'Ctrl+Ctrl+A', 'Ctrl+Shift+Nope']) {
      expect(shortcutProblem(bad), bad).not.toBeNull();
    }
    for (const good of [DEFAULT_SHORTCUT, 'Ctrl+Alt+M', 'Ctrl+F9', 'F13', 'Ctrl+Shift+/']) {
      expect(shortcutProblem(good), good).toBeNull();
    }
  });
});

describe('the global shortcut', () => {
  beforeEach(() => {
    taken.clear();
    held.clear();
  });

  it('takes the wanted keys, or others when a program has them', () => {
    const keys = new HotkeyManager();
    taken.add('Ctrl+Alt+M');
    expect(keys.register('Ctrl+Alt+M', () => {})).toBe(DEFAULT_SHORTCUT);
  });

  it('changes at once, and keeps the old keys when the new ones are taken', () => {
    const keys = new HotkeyManager();
    const pressed = vi.fn();
    keys.register(DEFAULT_SHORTCUT, pressed);
    expect(keys.change('Ctrl+Alt+M')).toBeNull();
    expect([...held.keys()]).toEqual(['Ctrl+Alt+M']);
    held.get('Ctrl+Alt+M')!();
    expect(pressed).toHaveBeenCalledOnce();
    taken.add('Ctrl+Alt+K');
    expect(keys.change('Ctrl+Alt+K')).toMatch(/Another program/);
    expect([keys.shortcut, ...held.keys()]).toEqual(['Ctrl+Alt+M', 'Ctrl+Alt+M']);
  });

  it('lets the same keys be pressed as the new ones', () => {
    const keys = new HotkeyManager();
    keys.register(DEFAULT_SHORTCUT, () => {});
    keys.pause(true);
    expect(held.size).toBe(0);
    expect(keys.change(DEFAULT_SHORTCUT)).toBeNull();
    keys.pause(false);
    expect([...held.keys()]).toEqual([DEFAULT_SHORTCUT]);
  });
});
