import { describe, expect, it } from 'vitest';
import { parseHotkey, resolveVirtualKey } from '../src/driver/keymap';

describe('Win32 virtual keymap', () => {
  it('resolves letters, digits, modifiers, and function keys', () => {
    expect(resolveVirtualKey('a')).toEqual({ vk: 0x41, extended: false });
    expect(resolveVirtualKey('Z')).toEqual({ vk: 0x5a, extended: false });
    expect(resolveVirtualKey('5')).toEqual({ vk: 0x35, extended: false });
    expect(resolveVirtualKey('ctrl')).toEqual({ vk: 0x11, extended: false });
    expect(resolveVirtualKey('F12')).toEqual({ vk: 0x7b, extended: false });
    expect(resolveVirtualKey('delete')).toEqual({ vk: 0x2e, extended: true });
    expect(resolveVirtualKey('arrowUp')).toEqual({ vk: 0x26, extended: true });
  });

  it('parses chord strings and arrays', () => {
    expect(parseHotkey('Ctrl+Shift+Space')).toEqual([
      { vk: 0x11, extended: false },
      { vk: 0x10, extended: false },
      { vk: 0x20, extended: false }
    ]);
    expect(parseHotkey(['win', 'r'])).toEqual([
      { vk: 0x5b, extended: true },
      { vk: 0x52, extended: false }
    ]);
  });

  it('throws on empty or unknown keys', () => {
    expect(() => resolveVirtualKey('')).toThrow();
    expect(() => resolveVirtualKey('not_a_real_key')).toThrow();
    expect(() => parseHotkey('')).toThrow();
  });
});
