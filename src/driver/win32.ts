import koffi from 'koffi';
import type { DisplayMetrics, NormalizedPoint } from '../shared/types';
import { normalizedToPhysical } from './coordinates';
import { parseHotkey, VK_ESCAPE, VK_RETURN, VK_TAB } from './keymap';

const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;

const MOUSEEVENTF_MOVE_ABSOLUTE = 0x0001 | 0x4000 | 0x8000; // move, whole desktop, absolute
const MOUSEEVENTF_LEFTDOWN = 0x0002;
const MOUSEEVENTF_LEFTUP = 0x0004;
const MOUSEEVENTF_RIGHTDOWN = 0x0008;
const MOUSEEVENTF_RIGHTUP = 0x0010;
const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
const MOUSEEVENTF_MIDDLEUP = 0x0040;
const MOUSEEVENTF_WHEEL = 0x0800;
const MOUSEEVENTF_HWHEEL = 0x1000;

const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;
const KEYEVENTF_UNICODE = 0x0004;

const SM_CXSCREEN = 0;
const SM_CYSCREEN = 1;
const SM_XVIRTUALSCREEN = 76;
const SM_YVIRTUALSCREEN = 77;
const SM_CXVIRTUALSCREEN = 78;
const SM_CYVIRTUALSCREEN = 79;

const WHEEL_DELTA = 120;

export type MouseButton = 'left' | 'right' | 'middle';

export interface PhysicalPoint {
  x: number;
  y: number;
}

export interface ScreenMetrics {
  width: number;
  height: number;
  virtualX: number;
  virtualY: number;
  virtualWidth: number;
  virtualHeight: number;
}

interface Win32Bindings {
  INPUT_SIZE: number;
  SetCursorPos: (x: number, y: number) => boolean;
  GetCursorPos: (pt: PhysicalPoint) => boolean;
  SendInput: (cInputs: number, pInputs: unknown[], cbSize: number) => number;
  GetLastInputInfo: (info: { cbSize: number; dwTime: number }) => boolean;
  GetAsyncKeyState: (vKey: number) => number;
  GetSystemMetrics: (nIndex: number) => number;
  GetTickCount: () => number;
}

let cachedBindings: Win32Bindings | null = null;

function loadBindings(): Win32Bindings {
  if (cachedBindings) return cachedBindings;
  if (process.platform !== 'win32') {
    throw new Error('Win32Driver is only supported on Windows.');
  }

  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');

  const POINT = koffi.struct('ASTRA_POINT', {
    x: 'long',
    y: 'long'
  });

  const LASTINPUTINFO = koffi.struct('ASTRA_LASTINPUTINFO', {
    cbSize: 'uint32',
    dwTime: 'uint32'
  });

  const MOUSEINPUT = koffi.struct('ASTRA_MOUSEINPUT', {
    dx: 'long',
    dy: 'long',
    mouseData: 'uint32',
    dwFlags: 'uint32',
    time: 'uint32',
    dwExtraInfo: 'uintptr_t'
  });

  const KEYBDINPUT = koffi.struct('ASTRA_KEYBDINPUT', {
    wVk: 'uint16',
    wScan: 'uint16',
    dwFlags: 'uint32',
    time: 'uint32',
    dwExtraInfo: 'uintptr_t'
  });

  const HARDWAREINPUT = koffi.struct('ASTRA_HARDWAREINPUT', {
    uMsg: 'uint32',
    wParamL: 'uint16',
    wParamH: 'uint16'
  });

  const INPUT_UNION = koffi.union('ASTRA_INPUT_UNION', {
    mi: MOUSEINPUT,
    ki: KEYBDINPUT,
    hi: HARDWAREINPUT
  });

  const INPUT = koffi.struct('ASTRA_INPUT', {
    type: 'uint32',
    u: INPUT_UNION
  });

  const INPUT_SIZE = koffi.sizeof(INPUT);

  const SetCursorPos = user32.func('bool __stdcall SetCursorPos(int X, int Y)');
  const GetCursorPos = user32.func('bool __stdcall GetCursorPos(_Out_ ASTRA_POINT *lpPoint)');
  const SendInput = user32.func('uint32 __stdcall SendInput(uint32 cInputs, ASTRA_INPUT *pInputs, int cbSize)');
  const GetLastInputInfo = user32.func('bool __stdcall GetLastInputInfo(_Inout_ ASTRA_LASTINPUTINFO *plii)');
  const GetAsyncKeyState = user32.func('int16 __stdcall GetAsyncKeyState(int vKey)');
  const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int nIndex)');
  const GetTickCount = kernel32.func('uint32 __stdcall GetTickCount()');

  cachedBindings = {
    INPUT_SIZE,
    SetCursorPos,
    GetCursorPos,
    SendInput,
    GetLastInputInfo,
    GetAsyncKeyState,
    GetSystemMetrics,
    GetTickCount
  };
  return cachedBindings;
}

function makeMouseInput(dwFlags: number, mouseData = 0, dx = 0, dy = 0) {
  return {
    type: INPUT_MOUSE,
    u: {
      mi: {
        dx,
        dy,
        mouseData: mouseData >>> 0,
        dwFlags,
        time: 0,
        dwExtraInfo: 0
      }
    }
  };
}

function makeKeyboardInput(wVk: number, wScan: number, dwFlags: number) {
  return {
    type: INPUT_KEYBOARD,
    u: {
      ki: {
        wVk,
        wScan,
        dwFlags,
        time: 0,
        dwExtraInfo: 0
      }
    }
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class Win32Driver {
  private readonly api: Win32Bindings;
  private lastProgrammaticPos: PhysicalPoint | null = null;
  private lastProgrammaticActionAt = 0;
  private lastProgrammaticMoveAt = 0;
  private lastProgrammaticEscAt = 0;

  constructor() {
    this.api = loadBindings();
  }

  /** Returns sizeof(INPUT) for ABI diagnostics (40 bytes on Win64). */
  getInputStructSize(): number {
    return this.api.INPUT_SIZE;
  }

  getLastProgrammaticPos(): PhysicalPoint | null {
    return this.lastProgrammaticPos ? { ...this.lastProgrammaticPos } : null;
  }

  getLastProgrammaticActionAt(): number {
    return this.lastProgrammaticActionAt;
  }

  getLastProgrammaticMoveAt(): number {
    return this.lastProgrammaticMoveAt;
  }

  getLastProgrammaticEscAt(): number {
    return this.lastProgrammaticEscAt;
  }

  getCursorPos(): PhysicalPoint {
    const pt: PhysicalPoint = { x: 0, y: 0 };
    const ok = this.api.GetCursorPos(pt);
    if (!ok) {
      throw new Error('GetCursorPos failed');
    }
    return pt;
  }

  getIdleTimeMs(): number {
    const info = { cbSize: 8, dwTime: 0 };
    const ok = this.api.GetLastInputInfo(info);
    if (!ok) {
      throw new Error('GetLastInputInfo failed');
    }
    const tick = this.api.GetTickCount();
    return (tick - info.dwTime) >>> 0;
  }

  isKeyDown(vk: number): boolean {
    const state = this.api.GetAsyncKeyState(vk);
    return (state & 0x8000) !== 0;
  }

  isEscapePressed(): boolean {
    return this.isKeyDown(VK_ESCAPE);
  }

  getScreenMetrics(): ScreenMetrics {
    return {
      width: this.api.GetSystemMetrics(SM_CXSCREEN),
      height: this.api.GetSystemMetrics(SM_CYSCREEN),
      virtualX: this.api.GetSystemMetrics(SM_XVIRTUALSCREEN),
      virtualY: this.api.GetSystemMetrics(SM_YVIRTUALSCREEN),
      virtualWidth: this.api.GetSystemMetrics(SM_CXVIRTUALSCREEN),
      virtualHeight: this.api.GetSystemMetrics(SM_CYVIRTUALSCREEN)
    };
  }

  private recordProgrammaticPosition(x: number, y: number): void {
    const now = Date.now();
    this.lastProgrammaticPos = { x: Math.round(x), y: Math.round(y) };
    this.lastProgrammaticActionAt = now;
    this.lastProgrammaticMoveAt = now;
  }

  private sendInputs(inputs: unknown[]): void {
    if (inputs.length === 0) return;
    this.lastProgrammaticActionAt = Date.now();
    const sent = this.api.SendInput(inputs.length, inputs, this.api.INPUT_SIZE);
    if (sent !== inputs.length) {
      throw new Error(`SendInput sent ${sent}/${inputs.length} events (blocked by UIPI or invalid input)`);
    }
  }

  movePhysical(x: number, y: number): void {
    const rx = Math.round(x);
    const ry = Math.round(y);
    this.recordProgrammaticPosition(rx, ry);
    const ok = this.api.SetCursorPos(rx, ry);
    if (!ok) {
      throw new Error(`SetCursorPos(${rx}, ${ry}) failed`);
    }
    // Windows mixed-DPI multi-monitor quirk: jumping across monitors with different
    // DPI scaling can land slightly off on the first SetCursorPos call. Re-apply once
    // if the cursor did not land within 2px of the requested physical coordinate.
    try {
      const actual = this.getCursorPos();
      if (Math.abs(actual.x - rx) > 2 || Math.abs(actual.y - ry) > 2) {
        this.api.SetCursorPos(rx, ry);
      }
      const landed = this.getCursorPos();
      this.recordProgrammaticPosition(landed.x, landed.y);
    } catch {
      // ignore verification error
    }
  }

  async clickPhysical(x: number, y: number, button: MouseButton = 'left'): Promise<void> {
    this.movePhysical(x, y);
    await sleep(16);

    const downFlag =
      button === 'right'
        ? MOUSEEVENTF_RIGHTDOWN
        : button === 'middle'
          ? MOUSEEVENTF_MIDDLEDOWN
          : MOUSEEVENTF_LEFTDOWN;
    const upFlag =
      button === 'right'
        ? MOUSEEVENTF_RIGHTUP
        : button === 'middle'
          ? MOUSEEVENTF_MIDDLEUP
          : MOUSEEVENTF_LEFTUP;

    this.sendInputs([makeMouseInput(downFlag)]);
    await sleep(24);
    this.sendInputs([makeMouseInput(upFlag)]);
    this.recordProgrammaticPosition(x, y);
  }

  async doubleClickPhysical(x: number, y: number): Promise<void> {
    await this.clickPhysical(x, y, 'left');
    await sleep(55);
    await this.clickPhysical(x, y, 'left');
  }

  async rightClickPhysical(x: number, y: number): Promise<void> {
    await this.clickPhysical(x, y, 'right');
  }

  async dragPhysical(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    steps = 12
  ): Promise<void> {
    const clampedSteps = Math.max(2, Math.min(60, Math.round(steps)));
    this.movePhysical(fromX, fromY);
    await sleep(20);
    this.sendInputs([makeMouseInput(MOUSEEVENTF_LEFTDOWN)]);
    await sleep(25);

    for (let i = 1; i <= clampedSteps; i++) {
      const t = i / clampedSteps;
      const cx = fromX + (toX - fromX) * t;
      const cy = fromY + (toY - fromY) * t;
      this.movePhysical(cx, cy);
      await sleep(12);
    }

    await sleep(20);
    this.sendInputs([makeMouseInput(MOUSEEVENTF_LEFTUP)]);
    this.recordProgrammaticPosition(toX, toY);
  }

  /**
   * Moves by sending a real mouse event. Drawing apps ignore positions that were
   * only set with SetCursorPos while the button is down.
   */
  private slidePhysical(x: number, y: number, area: ScreenMetrics): void {
    this.recordProgrammaticPosition(x, y);
    const at = (v: number, start: number, size: number) => Math.round(((v - start) * 65535) / Math.max(1, size - 1));
    this.sendInputs([
      makeMouseInput(
        MOUSEEVENTF_MOVE_ABSOLUTE,
        0,
        at(x, area.virtualX, area.virtualWidth),
        at(y, area.virtualY, area.virtualHeight)
      )
    ]);
  }

  /** One pen stroke. The button is always released, also when it is stopped halfway. */
  async strokePhysical(path: PhysicalPoint[], signal?: AbortSignal): Promise<void> {
    if (path.length === 0 || signal?.aborted) return;
    const area = this.getScreenMetrics();
    this.movePhysical(path[0].x, path[0].y);
    this.slidePhysical(path[0].x, path[0].y, area);
    await sleep(8);
    this.sendInputs([makeMouseInput(MOUSEEVENTF_LEFTDOWN)]);
    try {
      await sleep(8);
      for (const point of path.slice(1)) {
        if (signal?.aborted) return;
        this.slidePhysical(point.x, point.y, area);
        await sleep(6);
      }
      await sleep(8);
    } finally {
      this.sendInputs([makeMouseInput(MOUSEEVENTF_LEFTUP)]);
    }
  }

  async scrollPhysical(x: number, y: number, deltaY: number, deltaX = 0): Promise<void> {
    this.movePhysical(x, y);
    await sleep(16);
    const inputs: unknown[] = [];
    if (deltaY !== 0) {
      // Positive deltaY scrolls down in browser/web conventions; Win32 WHEEL_DELTA > 0 scrolls up.
      const wheelAmount = Math.round(-deltaY * WHEEL_DELTA);
      inputs.push(makeMouseInput(MOUSEEVENTF_WHEEL, wheelAmount));
    }
    if (deltaX !== 0) {
      const hWheelAmount = Math.round(deltaX * WHEEL_DELTA);
      inputs.push(makeMouseInput(MOUSEEVENTF_HWHEEL, hWheelAmount));
    }
    this.sendInputs(inputs);
  }

  async typeText(text: string, delayMs = 6, signal?: AbortSignal): Promise<void> {
    if (!text) return;
    for (let i = 0; i < text.length; i++) {
      if (signal?.aborted) return;
      const ch = text[i];
      if (ch === '\r') {
        continue;
      }
      if (ch === '\n') {
        this.sendInputs([
          makeKeyboardInput(VK_RETURN, 0, 0),
          makeKeyboardInput(VK_RETURN, 0, KEYEVENTF_KEYUP)
        ]);
      } else if (ch === '\t') {
        this.sendInputs([
          makeKeyboardInput(VK_TAB, 0, 0),
          makeKeyboardInput(VK_TAB, 0, KEYEVENTF_KEYUP)
        ]);
      } else {
        const codeUnit = text.charCodeAt(i);
        this.sendInputs([
          makeKeyboardInput(0, codeUnit, KEYEVENTF_UNICODE),
          makeKeyboardInput(0, codeUnit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)
        ]);
      }
      if (delayMs > 0) {
        await sleep(delayMs);
      }
    }
  }

  async hotkey(spec: string | string[]): Promise<void> {
    const keys = parseHotkey(spec);
    if (keys.some((k) => k.vk === VK_ESCAPE)) {
      this.lastProgrammaticEscAt = Date.now();
    }
    const downInputs = keys.map((k) =>
      makeKeyboardInput(k.vk, 0, k.extended ? KEYEVENTF_EXTENDEDKEY : 0)
    );
    const upInputs = [...keys]
      .reverse()
      .map((k) =>
        makeKeyboardInput(
          k.vk,
          0,
          (k.extended ? KEYEVENTF_EXTENDEDKEY : 0) | KEYEVENTF_KEYUP
        )
      );

    this.sendInputs(downInputs);
    await sleep(35);
    this.sendInputs(upInputs);
  }

  async tripleClickPhysical(x: number, y: number): Promise<void> {
    await this.doubleClickPhysical(x, y);
    await sleep(55);
    await this.clickPhysical(x, y, 'left');
  }

  /** Keeps keys down for a while, as in a game. Always lets go, also when stopped. */
  async holdKeys(spec: string[], ms: number, keepOn: () => boolean): Promise<void> {
    const keys = parseHotkey(spec);
    const flag = (k: { extended?: boolean }) => (k.extended ? KEYEVENTF_EXTENDEDKEY : 0);
    this.sendInputs(keys.map((k) => makeKeyboardInput(k.vk, 0, flag(k))));
    try {
      const until = Date.now() + ms;
      while (Date.now() < until && keepOn()) await sleep(Math.min(25, Math.max(1, until - Date.now())));
    } finally {
      this.sendInputs([...keys].reverse().map((k) => makeKeyboardInput(k.vk, 0, flag(k) | KEYEVENTF_KEYUP)));
    }
  }

  /** Holds Ctrl, Shift or Alt during a mouse action, and always lets go again. */
  async whileHolding(names: string[], run: () => Promise<void>): Promise<void> {
    const keys = names.length > 0 ? parseHotkey(names) : [];
    if (keys.length === 0) return run();
    this.sendInputs(keys.map((k) => makeKeyboardInput(k.vk, 0, 0)));
    try {
      await sleep(20);
      await run();
      await sleep(20);
    } finally {
      this.sendInputs([...keys].reverse().map((k) => makeKeyboardInput(k.vk, 0, KEYEVENTF_KEYUP)));
    }
  }

  // Normalized 1000x1000 convenience methods
  move(point: NormalizedPoint, display: DisplayMetrics): void {
    const p = normalizedToPhysical(point, display);
    this.movePhysical(p.x, p.y);
  }

  async click(point: NormalizedPoint, display: DisplayMetrics, button: MouseButton = 'left'): Promise<void> {
    const p = normalizedToPhysical(point, display);
    await this.clickPhysical(p.x, p.y, button);
  }

  async doubleClick(point: NormalizedPoint, display: DisplayMetrics): Promise<void> {
    const p = normalizedToPhysical(point, display);
    await this.doubleClickPhysical(p.x, p.y);
  }

  async rightClick(point: NormalizedPoint, display: DisplayMetrics): Promise<void> {
    const p = normalizedToPhysical(point, display);
    await this.rightClickPhysical(p.x, p.y);
  }

  async drag(
    from: NormalizedPoint,
    to: NormalizedPoint,
    display: DisplayMetrics,
    steps = 12
  ): Promise<void> {
    const p1 = normalizedToPhysical(from, display);
    const p2 = normalizedToPhysical(to, display);
    await this.dragPhysical(p1.x, p1.y, p2.x, p2.y, steps);
  }

  async scroll(
    point: NormalizedPoint,
    display: DisplayMetrics,
    deltaY: number,
    deltaX = 0
  ): Promise<void> {
    const p = normalizedToPhysical(point, display);
    await this.scrollPhysical(p.x, p.y, deltaY, deltaX);
  }
}
