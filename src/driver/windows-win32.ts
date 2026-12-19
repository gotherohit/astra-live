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

/**
 * Returns the physical screen bounding rect of the currently focused desktop window
 * (ignoring Astra Live's own capsule/overlay windows).
 */
export function getActiveWindowRect(): WindowRect | null {
  if (process.platform !== 'win32') return null;
  try {
    const api = loadWindowBindings();
    const hwnd = api.GetForegroundWindow();
    if (!hwnd) return null;
    const title = readWindowTitle(api, hwnd);
    if (title === 'Astra Live' || title === 'Astra Live Overlay') {
      return null;
    }
    const rect: WindowRect = { left: 0, top: 0, right: 0, bottom: 0 };
    if (!api.GetWindowRect(hwnd, rect)) return null;
    if (rect.right <= rect.left || rect.bottom <= rect.top) return null;
    return rect;
  } catch {
    return null;
  }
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
          title !== 'Program Manager'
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

/**
 * Finds the first visible window whose title contains `query` (case-insensitive)
 * and brings it to the foreground.
 */
export function focusWindowByTitle(query: string): DesktopWindowInfo | null {
  if (process.platform !== 'win32') return null;
  const needle = query.trim().toLowerCase();
  if (!needle) return null;

  const api = loadWindowBindings();
  const windows = listOpenWindows(50);
  const match = windows.find((w) => w.title.toLowerCase().includes(needle));
  if (!match) return null;

  const fgHwnd = api.GetForegroundWindow();
  const fgThread = fgHwnd ? api.GetWindowThreadProcessId(fgHwnd, null) : 0;
  const targetThread = api.GetWindowThreadProcessId(match.hwnd, null);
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

    if (api.IsIconic(match.hwnd)) {
      api.ShowWindow(match.hwnd, SW_RESTORE);
    } else {
      api.ShowWindow(match.hwnd, SW_SHOW);
    }
    api.BringWindowToTop(match.hwnd);
    api.SetForegroundWindow(match.hwnd);
  } finally {
    if (attachedTarget) api.AttachThreadInput(myThread, targetThread, false);
    if (attachedFg) api.AttachThreadInput(myThread, fgThread, false);
  }
  return match;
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
