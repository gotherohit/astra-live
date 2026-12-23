import koffi from 'koffi';

const GW_HWNDNEXT = 2;
const SW_RESTORE = 9;
const SW_SHOW = 5;

export interface DesktopWindowInfo {
  hwnd: number;
  title: string;
  rect?: WindowRect;
}

export interface WindowRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Win32WindowBindings {
  GetForegroundWindow: () => number;
  GetTopWindow: (hWnd: number) => number;
  GetWindow: (hWnd: number, uCmd: number) => number;
  GetWindowTextW: (hWnd: number, buf: Uint16Array, maxCount: number) => number;
  GetClassNameW: (hWnd: number, buf: Uint16Array, maxCount: number) => number;
  GetWindowRect: (hWnd: number, rect: WindowRect) => boolean;
  IsWindowVisible: (hWnd: number) => boolean;
  IsIconic: (hWnd: number) => boolean;
  ShowWindow: (hWnd: number, nCmdShow: number) => boolean;
  SetForegroundWindow: (hWnd: number) => boolean;
  BringWindowToTop: (hWnd: number) => boolean;
  AllowSetForegroundWindow: (dwProcessId: number) => boolean;
  GetWindowThreadProcessId: (hWnd: number, lpdwProcessId: number | null) => number;
  AttachThreadInput: (idAttach: number, idAttachTo: number, fAttach: boolean) => boolean;
  GetCurrentThreadId: () => number;
  GetWindowLongPtrW: (hWnd: number, nIndex: number) => bigint | number;
  SetWindowLongPtrW: (hWnd: number, nIndex: number, dwNewLong: bigint | number) => bigint | number;
  DwmGetWindowAttribute: (hWnd: number, attr: number, value: number[], size: number) => number;
  SetWindowPos: (
    hWnd: number,
    hWndInsertAfter: number,
    X: number,
    Y: number,
    cx: number,
    cy: number,
    uFlags: number
  ) => boolean;
}

let cachedWindowBindings: Win32WindowBindings | null = null;

function loadWindowBindings(): Win32WindowBindings {
  if (cachedWindowBindings) return cachedWindowBindings;
  if (process.platform !== 'win32') {
    throw new Error('Win32 window inspection is only supported on Windows.');
  }

  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const dwmapi = koffi.load('dwmapi.dll');
  const RECT = koffi.struct('ASTRA_RECT', {
    left: 'long',
    top: 'long',
    right: 'long',
    bottom: 'long'
  });
  void RECT;

  cachedWindowBindings = {
    GetForegroundWindow: user32.func('uintptr_t __stdcall GetForegroundWindow()'),
    GetTopWindow: user32.func('uintptr_t __stdcall GetTopWindow(uintptr_t hWnd)'),
    GetWindow: user32.func('uintptr_t __stdcall GetWindow(uintptr_t hWnd, uint32 uCmd)'),
    GetWindowTextW: user32.func('int __stdcall GetWindowTextW(uintptr_t hWnd, _Out_ uint16 *lpString, int nMaxCount)'),
    GetClassNameW: user32.func('int __stdcall GetClassNameW(uintptr_t hWnd, _Out_ uint16 *lpClassName, int nMaxCount)'),
    GetWindowRect: user32.func('bool __stdcall GetWindowRect(uintptr_t hWnd, _Out_ ASTRA_RECT *lpRect)'),
    IsWindowVisible: user32.func('bool __stdcall IsWindowVisible(uintptr_t hWnd)'),
    IsIconic: user32.func('bool __stdcall IsIconic(uintptr_t hWnd)'),
    ShowWindow: user32.func('bool __stdcall ShowWindow(uintptr_t hWnd, int nCmdShow)'),
    SetForegroundWindow: user32.func('bool __stdcall SetForegroundWindow(uintptr_t hWnd)'),
    BringWindowToTop: user32.func('bool __stdcall BringWindowToTop(uintptr_t hWnd)'),
    AllowSetForegroundWindow: user32.func('bool __stdcall AllowSetForegroundWindow(int dwProcessId)'),
    GetWindowThreadProcessId: user32.func('uint32 __stdcall GetWindowThreadProcessId(uintptr_t hWnd, void *lpdwProcessId)'),
    AttachThreadInput: user32.func('bool __stdcall AttachThreadInput(uint32 idAttach, uint32 idAttachTo, bool fAttach)'),
    GetCurrentThreadId: kernel32.func('uint32 __stdcall GetCurrentThreadId()'),
    GetWindowLongPtrW: user32.func('int64 __stdcall GetWindowLongPtrW(uintptr_t hWnd, int nIndex)'),
    SetWindowLongPtrW: user32.func('int64 __stdcall SetWindowLongPtrW(uintptr_t hWnd, int nIndex, int64 dwNewLong)'),
    DwmGetWindowAttribute: dwmapi.func(
      'int32 __stdcall DwmGetWindowAttribute(uintptr_t hWnd, uint32 attr, _Out_ int32 *value, uint32 size)'
    ),
    SetWindowPos: user32.func(
      'bool __stdcall SetWindowPos(uintptr_t hWnd, uintptr_t hWndInsertAfter, int X, int Y, int cx, int cy, uint32 uFlags)'
    )
  };
  return cachedWindowBindings;
}

function readWindowTitle(api: Win32WindowBindings, hwnd: number): string {
  if (!hwnd) return '';
  const buf = new Uint16Array(256);
  const len = api.GetWindowTextW(hwnd, buf, buf.length);
  if (len <= 0) return '';
  return Buffer.from(buf.buffer, 0, len * 2).toString('utf16le').trim();
}

/**
 * Returns the title of the currently focused Windows desktop window.
 */
export function getActiveWindowTitle(): string {
  if (process.platform !== 'win32') return '';
  try {
    const api = loadWindowBindings();
    const hwnd = api.GetForegroundWindow();
    return readWindowTitle(api, hwnd);
  } catch {
    return '';
  }
}

/** Physical bounds of the window the user is working in (never Astra Live itself). */
export function getActiveWindowRect(): WindowRect | null {
  return getWorkingWindow()?.rect ?? null;
}

export function getWindowRectByHwnd(hwnd: number): WindowRect | null {
  if (process.platform !== 'win32' || !hwnd) return null;
  try {
    const api = loadWindowBindings();
    const rect: WindowRect = { left: 0, top: 0, right: 0, bottom: 0 };
    if (!api.GetWindowRect(hwnd, rect)) return null;
    if (rect.right <= rect.left || rect.bottom <= rect.top) return null;
    return rect;
  } catch {
    return null;
  }
}

/** Notifications, the touch keyboard, Start and Search: on top of apps, but not apps. */
function isSystemPopup(api: Win32WindowBindings, hwnd: number): boolean {
  const buf = new Uint16Array(64);
  const len = api.GetClassNameW(hwnd, buf, buf.length);
  return Buffer.from(buf.buffer, 0, Math.max(0, len) * 2).toString('utf16le') === 'Windows.UI.Core.CoreWindow';
}

/**
 * Lists visible top-level desktop windows in Z-order (excluding Astra Live's own overlay/capsule).
 */
export function listOpenWindows(limit = 30): DesktopWindowInfo[] {
  if (process.platform !== 'win32') return [];
  try {
    const api = loadWindowBindings();
    const results: DesktopWindowInfo[] = [];
    let hwnd = api.GetTopWindow(0);
    let safety = 0;

    while (hwnd && safety < 500 && results.length < limit) {
      safety++;
      if (api.IsWindowVisible(hwnd)) {
        const title = readWindowTitle(api, hwnd);
        if (
          title.length > 0 &&
          title !== 'Astra Live' &&
          title !== 'Astra Live Overlay' &&
          title !== 'Program Manager' &&
          !isSystemPopup(api, hwnd)
        ) {
          const rect = getWindowRectByHwnd(hwnd) ?? undefined;
          results.push({ hwnd, title, rect });
        }
      }
      hwnd = api.GetWindow(hwnd, GW_HWNDNEXT);
    }

    return results;
  } catch {
    return [];
  }
}

const OWN_TITLES = new Set(['Astra Live', 'Astra Live Overlay']);
const DWMWA_CLOAKED = 14;

/** True while one of Astra Live's own windows has the keyboard. */
export function isAstraInFront(): boolean {
  return OWN_TITLES.has(getActiveWindowTitle());
}

/**
 * The window the user is working in: the focused one, or the one right behind
 * Astra Live when the user has just typed into the capsule.
 */
export function getWorkingWindow(): DesktopWindowInfo | null {
  if (process.platform !== 'win32') return null;
  try {
    const api = loadWindowBindings();
    const front = api.GetForegroundWindow();
    const title = readWindowTitle(api, front);
    if (front && !OWN_TITLES.has(title)) {
      return { hwnd: front, title, rect: getWindowRectByHwnd(front) ?? undefined };
    }
    return (
      listOpenWindows(50).find((w) => {
        if (!w.rect || api.IsIconic(w.hwnd)) return false;
        // Suspended store apps report themselves as visible.
        const cloaked = [0];
        return api.DwmGetWindowAttribute(w.hwnd, DWMWA_CLOAKED, cloaked, 4) !== 0 || cloaked[0] === 0;
      }) ?? null
    );
  } catch {
    return null;
  }
}

/**
 * Finds the first visible window whose title contains `query` (case-insensitive)
 * and brings it to the foreground.
 */
export function focusWindowByTitle(query: string): DesktopWindowInfo | null {
  if (process.platform !== 'win32') return null;
  const needle = query.trim().toLowerCase();
  if (!needle) return null;
  const match = listOpenWindows(50).find((w) => w.title.toLowerCase().includes(needle));
  if (!match) return null;
  focusWindow(match.hwnd);
  return match;
}

/** True when the window, or a dialog or panel of the same app thread, has the keyboard. */
export function isInFront(hwnd: number): boolean {
  if (process.platform !== 'win32') return true;
  try {
    const api = loadWindowBindings();
    const front = api.GetForegroundWindow();
    return (
      front === hwnd ||
      (!!front && api.GetWindowThreadProcessId(front, null) === api.GetWindowThreadProcessId(hwnd, null))
    );
  } catch {
    return true;
  }
}

/** Brings a window to the foreground. */
export function focusWindow(hwnd: number): void {
  if (process.platform !== 'win32' || !hwnd) return;
  const api = loadWindowBindings();
  const fgHwnd = api.GetForegroundWindow();
  const fgThread = fgHwnd ? api.GetWindowThreadProcessId(fgHwnd, null) : 0;
  const targetThread = api.GetWindowThreadProcessId(hwnd, null);
  const myThread = api.GetCurrentThreadId();

  let attachedFg = false;
  let attachedTarget = false;
  try {
    api.AllowSetForegroundWindow(-1);
    if (fgThread && fgThread !== myThread) {
      attachedFg = api.AttachThreadInput(myThread, fgThread, true);
    }
    if (targetThread && targetThread !== myThread && targetThread !== fgThread) {
      attachedTarget = api.AttachThreadInput(myThread, targetThread, true);
    }

    if (api.IsIconic(hwnd)) {
      api.ShowWindow(hwnd, SW_RESTORE);
    } else {
      api.ShowWindow(hwnd, SW_SHOW);
    }
    api.BringWindowToTop(hwnd);
    api.SetForegroundWindow(hwnd);
  } finally {
    if (attachedTarget) api.AttachThreadInput(myThread, targetThread, false);
    if (attachedFg) api.AttachThreadInput(myThread, fgThread, false);
  }
}

/**
 * Forces a Windows HWND into a pure borderless WS_POPUP style (stripping WS_CAPTION,
 * WS_THICKFRAME, WS_BORDER, WS_DLGFRAME) so Windows 11 DWM can never paint a white
 * titlebar strip behind a transparent Electron window after setBounds/focus changes.
 */
export function makeBorderlessPopup(nativeHandle: Buffer): void {
  if (process.platform !== 'win32' || nativeHandle.byteLength < 4) return;
  try {
    const hwnd =
      nativeHandle.byteLength >= 8
        ? Number(nativeHandle.readBigUInt64LE(0))
        : nativeHandle.readUInt32LE(0);
    if (!hwnd) return;
    const api = loadWindowBindings();
    const GWL_STYLE = -16;
    const WS_POPUP = 0x80000000n;
    const STRIP_MASK = 0x00cf0000n; // WS_CAPTION | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_SYSMENU
    const SWP_NOSIZE = 0x0001;
    const SWP_NOMOVE = 0x0002;
    const SWP_NOZORDER = 0x0004;
    const SWP_NOACTIVATE = 0x0010;
    const SWP_FRAMECHANGED = 0x0020;

    const current = BigInt(api.GetWindowLongPtrW(hwnd, GWL_STYLE)) & 0xffffffffn;
    const next = (current & ~STRIP_MASK) | WS_POPUP;
    if (next !== current) {
      api.SetWindowLongPtrW(hwnd, GWL_STYLE, BigInt.asIntN(64, next));
      api.SetWindowPos(
        hwnd,
        0,
        0,
        0,
        0,
        0,
        SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED
      );
    }
  } catch {
    // ignore style tweak errors
  }
}
