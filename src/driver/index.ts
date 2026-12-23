export {
  NORMALIZED_MAX,
  clampNormalized,
  normalizedToLogical,
  normalizedToPhysical,
  physicalToNormalized,
  normalizedRectToLogical,
  distancePx
} from './coordinates';
export { resolveVirtualKey, parseHotkey, VK_ESCAPE, VK_RETURN, VK_TAB } from './keymap';
export type { VirtualKeySpec } from './keymap';
export { Win32Driver } from './win32';
export type { MouseButton, PhysicalPoint, ScreenMetrics } from './win32';
export { TakeoverMonitor } from './takeover';
export type { TakeoverProbe, TakeoverReason, TakeoverOptions } from './takeover';
export {
  getActiveWindowTitle,
  getActiveWindowRect,
  getWindowRectByHwnd,
  listOpenWindows,
  getWorkingWindow,
  isAstraInFront,
  focusWindow,
  focusWindowByTitle
} from './windows-win32';
export type { DesktopWindowInfo, WindowRect } from './windows-win32';
export {
  UiaSession,
  formatControlMapHints,
  sanitizeControlName
} from './uia-win32';
export type { UiControl, ControlRole, PhysicalDisplayBounds } from './uia-win32';
export { UiMap, UiaProcessBackend } from './ui-map';
export type { UiaBackend } from './ui-map';
