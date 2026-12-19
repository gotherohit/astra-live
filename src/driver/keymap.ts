export interface VirtualKeySpec {
  vk: number;
  extended: boolean;
}

export const VK_ESCAPE = 0x1b;
export const VK_RETURN = 0x0d;
export const VK_TAB = 0x09;

const KEY_TABLE: Record<string, VirtualKeySpec> = {
  // Modifiers
  ctrl: { vk: 0x11, extended: false },
  control: { vk: 0x11, extended: false },
  lctrl: { vk: 0xa2, extended: false },
  rctrl: { vk: 0xa3, extended: true },
  shift: { vk: 0x10, extended: false },
  lshift: { vk: 0xa0, extended: false },
  rshift: { vk: 0xa1, extended: false },
  alt: { vk: 0x12, extended: false },
  menu: { vk: 0x12, extended: false },
  lalt: { vk: 0xa4, extended: false },
  ralt: { vk: 0xa5, extended: true },
  win: { vk: 0x5b, extended: true },
  meta: { vk: 0x5b, extended: true },
  super: { vk: 0x5b, extended: true },
  cmd: { vk: 0x5b, extended: true },
  lwin: { vk: 0x5b, extended: true },
  rwin: { vk: 0x5c, extended: true },

  // Navigation & editing
  enter: { vk: 0x0d, extended: false },
  return: { vk: 0x0d, extended: false },
  esc: { vk: 0x1b, extended: false },
  escape: { vk: 0x1b, extended: false },
  tab: { vk: 0x09, extended: false },
  space: { vk: 0x20, extended: false },
  ' ': { vk: 0x20, extended: false },
  backspace: { vk: 0x08, extended: false },
  bs: { vk: 0x08, extended: false },
  delete: { vk: 0x2e, extended: true },
  del: { vk: 0x2e, extended: true },
  insert: { vk: 0x2d, extended: true },
  ins: { vk: 0x2d, extended: true },
  home: { vk: 0x24, extended: true },
  end: { vk: 0x23, extended: true },
  pageup: { vk: 0x21, extended: true },
  pgup: { vk: 0x21, extended: true },
  pagedown: { vk: 0x22, extended: true },
  pgdn: { vk: 0x22, extended: true },

  // Arrow keys
  up: { vk: 0x26, extended: true },
  arrowup: { vk: 0x26, extended: true },
  down: { vk: 0x28, extended: true },
  arrowdown: { vk: 0x28, extended: true },
  left: { vk: 0x25, extended: true },
  arrowleft: { vk: 0x25, extended: true },
  right: { vk: 0x27, extended: true },
  arrowright: { vk: 0x27, extended: true },

  // Punctuation
  '-': { vk: 0xbd, extended: false },
  minus: { vk: 0xbd, extended: false },
  '=': { vk: 0xbb, extended: false },
  equal: { vk: 0xbb, extended: false },
  plus: { vk: 0xbb, extended: false },
  '[': { vk: 0xdb, extended: false },
  ']': { vk: 0xdd, extended: false },
  '\\': { vk: 0xdc, extended: false },
  ';': { vk: 0xba, extended: false },
  "'": { vk: 0xde, extended: false },
  ',': { vk: 0xbc, extended: false },
  comma: { vk: 0xbc, extended: false },
  '.': { vk: 0xbe, extended: false },
  period: { vk: 0xbe, extended: false },
  '/': { vk: 0xbf, extended: false },
  slash: { vk: 0xbf, extended: false },
  '`': { vk: 0xc0, extended: false },
  backtick: { vk: 0xc0, extended: false },

  // Lock & system keys
  capslock: { vk: 0x14, extended: false },
  numlock: { vk: 0x90, extended: true },
  scrolllock: { vk: 0x91, extended: false },
  printscreen: { vk: 0x2c, extended: true },
  prtsc: { vk: 0x2c, extended: true },
  pause: { vk: 0x13, extended: false },
  volumeup: { vk: 0xaf, extended: false },
  volumedown: { vk: 0xae, extended: false },
  volumemute: { vk: 0xad, extended: false }
};

export function resolveVirtualKey(rawKey: string): VirtualKeySpec {
  const key = rawKey.trim().toLowerCase();
  if (!key) {
    throw new Error('Empty key name');
  }

  if (KEY_TABLE[key]) {
    return KEY_TABLE[key];
  }

  // Single ASCII letter a-z -> VK 0x41..0x5A
  if (key.length === 1 && key >= 'a' && key <= 'z') {
    return { vk: key.toUpperCase().charCodeAt(0), extended: false };
  }

  // Single ASCII digit 0-9 -> VK 0x30..0x39
  if (key.length === 1 && key >= '0' && key <= '9') {
    return { vk: key.charCodeAt(0), extended: false };
  }

  // Function keys f1..f24 -> VK 0x70..0x87
  const fnMatch = /^f(\d{1,2})$/.exec(key);
  if (fnMatch) {
    const num = Number(fnMatch[1]);
    if (num >= 1 && num <= 24) {
      return { vk: 0x6f + num, extended: false };
    }
  }

  throw new Error(`Unsupported key name: "${rawKey}"`);
}

export function parseHotkey(spec: string | string[]): VirtualKeySpec[] {
  const tokens = Array.isArray(spec)
    ? spec
    : spec
        .split('+')
        .map((part) => part.trim())
        .filter(Boolean);

  if (tokens.length === 0) {
    throw new Error('Hotkey must specify at least one key');
  }

  return tokens.map(resolveVirtualKey);
}
