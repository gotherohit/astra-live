import { toMousePaths } from './strokes';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { app, clipboard, ClipboardItem, nativeImage, screen, shell } from 'electron';
import { changedArea, hasVisibleChange } from '../capture/diff';
import type { Capture, ScreenCaptureService } from '../capture/screen';
import { normalizedToLogical } from '../driver/coordinates';
import { everydayName, installedApps, isWindowOf, type InstalledApp, type InstalledApps } from '../driver/installed-apps';
import type { UiMap } from '../driver/ui-map';
import {
  formatControlMapHints,
  type PhysicalDisplayBounds,
  type UiControl
} from '../driver/uia-win32';
import {
  focusWindow,
  focusWindowByTitle,
  getActiveWindowTitle,
  getWindowRectByHwnd,
  getWorkingWindow,
  isAstraInFront,
  isInFront,
  listOpenWindows,
  type DesktopWindowInfo
} from '../driver/windows-win32';
import type { MouseButton, Win32Driver } from '../driver/win32';
import type { OverlayBridge } from '../main/overlay-bridge';
import { SIGNATURE_WIDTH, type SettleOptions } from '../shared/eye-protocol';
import type {
  DisplayMetrics,
  NormalizedPoint,
  NormalizedRect,
  OrbState,
  ScreenFrame,
  WhiteboardAction
} from '../shared/types';
import { AskPolicy, type RiskKind } from './ask-policy';
import type { ImageService } from './create-image';
import type { VisualGrounder } from './grounder';
import { SafetyGuard } from './guard';
import { placeOf, type Place } from './place';
import { matchScore, resolveClick, smallestControlAt, type ClickTarget } from './targeting';
import type { ToolCallRequest, ToolExecutionResult } from './types';

/** How long each kind of action may take to show its effect. */
const SETTLE = {
  click: { graceMs: 300, quietMs: 180, maxMs: 900 },
  typing: { graceMs: 180, quietMs: 120, maxMs: 600 },
  scroll: { graceMs: 200, quietMs: 140, maxMs: 700 },
  /** Tooltips and hover menus come late. */
  hover: { graceMs: 900, quietMs: 700, maxMs: 1600 },
  focus: { graceMs: 250, quietMs: 150, maxMs: 700 },
  launch: { graceMs: 400, quietMs: 250, maxMs: 1500 },
  page: { graceMs: 900, quietMs: 350, maxMs: 2500 }
} satisfies Record<string, SettleOptions>;

/** An app with one of these edits documents and can take a change back. */
const UNDO = /^undo\b/i;
const CARD_TITLES: Record<RiskKind, string> = {
  money: 'This is about money. Go ahead?',
  secret: 'This is about a password or key. Go ahead?',
  system: 'This can change your system. Go ahead?',
  send: 'Send or post this?',
  delete: 'Delete this?',
  smallEdit: 'Make this edit?',
  close: 'Close this?',
  other: 'Go ahead with this?'
};
const MAX_BATCH = 8;
/** Painting changes the colour or brush between groups of strokes. */
const MAX_DRAWING_BATCH = 30;
const MOVES_SCREEN = new Set([
  'click', 'type_text', 'press_hotkey', 'scroll', 'drag', 'set_value', 'draw_strokes', 'open_app', 'open_url',
  'focus_window', 'switch_monitor'
]);
const MAX_REPEAT = 50;
const MAX_HOLD_MS = 5000;
const MAX_TICKS = 30;
/** How long a step may wait for the window or control that the step before it brings up. */
const STEP_WAIT_MS = 2500;
/** Big programs need this long to show a window after a cold start. */
const APP_WAIT_MS = 9000;
/** How long a new tab or document may take to show up in the window title. */
const NEW_PLACE_WAIT_MS = 1500;
const NEW_PLACE_BUTTON = /^(?:open |create |add )?(?:a )?(?:new|blank|add)\b.*\b(?:tab|document|note|file|window|workbook)\b/i;
/** Titles that name one document, so they must change when a new one opens. */
const NAMED_DOCUMENT = /\.[a-z][a-z0-9]{1,4}\b.* [-–—] | [-–—] Notepad$/i;
const BLANK_DOCUMENT = /^\*?(?:untitled|new\b|blank|document ?\d|book ?\d|presentation ?\d)/i;
const BATCH_TOOLS = new Set([
  'open_app', 'open_url', 'focus_window', 'click', 'hover', 'type_text',
  'press_hotkey', 'set_value', 'scroll', 'drag', 'draw_strokes', 'wait', 'switch_monitor', 'show_caption', 'draw_on_overlay'
]);
/** A name this different from the one the model chose means another control. */
const SAME_NAME = 0.35;

const APP_WINDOWS: Record<string, RegExp> = {
  chrome: /Google Chrome$/i,
  'google chrome': /Google Chrome$/i,
  edge: /Microsoft\W*Edge$/i,
  'microsoft edge': /Microsoft\W*Edge$/i,
  firefox: /Mozilla Firefox$/i,
  notepad: /\bNotepad$/i,
  paint: /\bPaint$/i,
  mspaint: /\bPaint$/i,
  calculator: /^Calculator$/i,
  calc: /^Calculator$/i,
  explorer: /\bFile Explorer$/i,
  vscode: /Visual Studio Code/i,
  settings: /^Settings$/i
};
const BROWSER_NAME = /\b(?:chrome|edge|firefox|brave|opera|vivaldi)\b/i;
const BROWSER_WINDOW = /(?:Google Chrome|Microsoft\W*Edge|Mozilla Firefox|Brave|Opera|Vivaldi)$/i;

function opensNewPlace(tool: string, args: Record<string, unknown>): boolean {
  if (tool === 'click') return NEW_PLACE_BUTTON.test(asString(args.label).trim());
  if (tool !== 'press_hotkey' || !Array.isArray(args.keys)) return false;
  return /^(?:ctrl|control)\+[tn]$/i.test(args.keys.map(String).join('+'));
}

function heldKeys(call: ToolCallRequest): string[] {
  const keys = Array.isArray(call.args.hold_keys) ? call.args.hold_keys.map((k) => String(k).toLowerCase()) : [];
  return ['ctrl', 'shift', 'alt'].filter((k) => keys.includes(k));
}

const DRAWING_APP =
  /\b(?:paint(?:\.net)?|photoshop|photopea|gimp|krita|inkscape|illustrator|whiteboard|excalidraw|figma|canva|tldraw|sketchbook)\b/i;

function programPaths(...parts: string[]): string[] {
  return [process.env['ProgramFiles'], process.env['ProgramFiles(x86)'], process.env['LOCALAPPDATA']]
    .filter((root): root is string => Boolean(root))
    .map((root) => path.join(root, ...parts));
}
const BROWSER_EXES: Record<string, () => string[]> = {
  chrome: () => programPaths('Google', 'Chrome', 'Application', 'chrome.exe'),
  edge: () => programPaths('Microsoft', 'Edge', 'Application', 'msedge.exe')
};

const TASKBAR_APP =
  /\b(chrome|edge|notepad|paint|mspaint|calculator|explorer|vscode|visual studio code|spotify|terminal|powershell|outlook)\b/i;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Models sometimes send pixels where wheel ticks are meant. */
function toTicks(amount: number): number {
  const ticks = Math.abs(amount) > 50 ? Math.round(amount / 100) : amount;
  return Math.max(-MAX_TICKS, Math.min(MAX_TICKS, ticks));
}

function asNumber(val: unknown, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function asString(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

function cropFrame(frame: ScreenFrame, area: NormalizedRect): ScreenFrame | undefined {
  const image = nativeImage.createFromBuffer(Buffer.from(frame.jpegBase64, 'base64'));
  if (image.isEmpty()) return undefined;
  const { width, height } = image.getSize();
  const jpeg = image
    .crop({
      x: Math.round((area.x / 1000) * width),
      y: Math.round((area.y / 1000) * height),
      width: Math.max(1, Math.round((area.width / 1000) * width)),
      height: Math.max(1, Math.round((area.height / 1000) * height))
    })
    .resize({ width: 1000, quality: 'best' })
    .toJPEG(85);
  return { ...frame, jpegBase64: jpeg.toString('base64'), jpegBytes: jpeg.length };
}

function keyNames(call: ToolCallRequest): string[] {
  return Array.isArray(call.args.keys) ? call.args.keys.map((k) => String(k).trim().toLowerCase()) : [];
}

function asPoint(x: unknown, y: unknown): NormalizedPoint | null {
  const inside = (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000;
  return inside(x) && inside(y) ? { x, y } : null;
}

export interface ActionExecutorDeps {
  driver: Win32Driver;
  capture: ScreenCaptureService;
  overlay: OverlayBridge;
  guard: SafetyGuard;
  /** The user's choice of how often to be asked. */
  policy?: AskPolicy;
  uiMap: UiMap;
  getGrounder?: () => VisualGrounder | null;
  /** What the Start menu lists. */
  apps?: Pick<InstalledApps, 'find' | 'isKnown'>;
  /** Makes pictures, if the user has added a key for it. */
  getImageService?: () => ImageService | null;
  /** True when the user has said something the model has not read yet. */
  hasNewWords?: () => boolean;
  onStateChange: (state: OrbState, statusText: string) => void;
}

/** What a step did, before the model gets to see the new screen. */
type Outcome = Omit<ToolExecutionResult, 'callId' | 'name'> & {
  /** Set when the model needs a fresh look at the screen. */
  look?: boolean;
  /** Window to read controls from, when it is not simply the active one. */
  hwnd?: number;
};

interface Aim {
  /** Physical pixel to press. */
  physical: { x: number; y: number };
  rect: NormalizedRect;
  /** What the screen calls the target; empty when it has no name. */
  name: string;
}

export class ActionExecutor {
  private readonly deps: ActionExecutorDeps;
  private readonly recentUrls = new Map<string, number>();
  /** The picture the model is reasoning about. */
  private seen: { bitmap: Uint8Array; display: DisplayMetrics; live: boolean } | null = null;
  private closeup: NormalizedRect | null = null;
  /** The last whole picture the model got, to show what an action changed. */
  private lastFrame: ScreenFrame | null = null;
  /** The screen right after our own last step in a batch, and the window the plan was made for. */
  private ownStep: { bitmap: Uint8Array; hwnd: number | null } | null = null;
  /** Letters Astra Live has typed just now and nothing has happened to since. */
  private freshLetters = 0;
  /** Where the pointer last did something. */
  private pointedAt: NormalizedPoint | null = null;
  /** The window that was in front when the model last looked, or after its last batch step. */
  private readonly ownPolicy = new AskPolicy();
  private frontHwnd: number | null = null;
  private spare: { shot: Capture; at: number } | null = null;
  /** The drawing on the overlay, for a model that did not make it. */
  private drawn: string[] = [];
  private drawingIsOld = false;

  constructor(deps: ActionExecutorDeps) {
    this.deps = deps;
  }

  /** Forget what the last model saw. */
  reset(): void {
    this.seen = null;
    this.closeup = null;
    this.lastFrame = null;
    this.freshLetters = 0;
    this.pointedAt = null;
    this.frontHwnd = null;
  }

  /** Records a picture that was sent to the model some other way. */
  setSeen(bitmap: Uint8Array, display: DisplayMetrics, live: boolean): void {
    this.seen = { bitmap, display, live };
    this.closeup = null;
    this.ownStep = null;
    this.frontHwnd = getWorkingWindow()?.hwnd ?? null;
  }

  /** Reads the controls once without using them; the first read of an app is slow or empty. */
  async warmControls(): Promise<void> {
    const { capture, uiMap } = this.deps;
    await uiMap.refresh(this.toPhysicalBounds(capture.getDisplayMetrics()), getWorkingWindow()?.hwnd);
  }

  /** A fresh picture and control list. The model is assumed to see both. */
  async observe(hwnd?: number): Promise<{ frame: ScreenFrame; hints: string }> {
    const { capture, overlay, uiMap } = this.deps;
    const bounds = this.toPhysicalBounds(capture.getDisplayMetrics());
    const spare = this.spare && Date.now() - this.spare.at < 150 ? this.spare.shot : null;
    this.spare = null;
    const [shot, controls] = await Promise.all([
      spare ?? capture.captureNow(),
      uiMap.refresh(bounds, hwnd ?? getWorkingWindow()?.hwnd)
    ]);
    this.setSeen(shot.bitmap, shot.frame.display, shot.live);
    overlay.syncToDisplay(shot.frame.display);
    const { width, height } = shot.frame;
    // Quick models sometimes answer in pixels of the picture, which hits the wrong place.
    const grid = `Every x and y is on a 0..1000 grid (1000 = right or bottom edge), NOT in pixels: the middle is 500,500. This picture is ${width}x${height} pixels, so x = pixel / ${(width / 1000).toFixed(2)} and y = pixel / ${(height / 1000).toFixed(2)}.`;
    this.lastFrame = shot.frame;
    return { frame: shot.frame, hints: `${grid} ${formatControlMapHints(controls, 45)}`.trim() };
  }

  async execute(call: ToolCallRequest, signal: AbortSignal): Promise<ToolExecutionResult> {
    const base = { callId: call.callId, name: call.name };
    try {
      if (signal.aborted) return this.abortedResult(call);
      const { look, hwnd, ...outcome } =
        call.name === 'run_steps'
          ? await this.runSteps(call, signal)
          : await this.step(call, signal);
      if (signal.aborted) return this.abortedResult(call);
      const result: ToolExecutionResult = { ...base, ...outcome };
      if (!look || outcome.aborted) return result;
      const before = this.seen;
      const beforeFrame = this.lastFrame;
      const seen = await this.observe(hwnd);
      result.postFrame = seen.frame;
      if (outcome.ok && !outcome.finished) result.detail = await this.detailOf(before, beforeFrame);
      result.message = [
        outcome.message,
        `Active window: "${getActiveWindowTitle()}".`,
        seen.hints
      ]
        .filter(Boolean)
        .join(' ');
      return result;
    } catch (err) {
      if (signal.aborted) return this.abortedResult(call);
      const msg = err instanceof Error ? err.message : String(err);
      return { ...base, ok: false, message: `Action error: ${msg}` };
    }
  }

  /** An enlarged picture of what changed, so the model can check it without another round. */
  private async detailOf(before: ActionExecutor['seen'], beforeFrame: ScreenFrame | null): Promise<ToolExecutionResult['detail']> {
    const now = this.seen;
    if (!before || !now || before.live !== now.live || JSON.stringify(before.display) !== JSON.stringify(now.display)) return undefined;
    const area = changedArea(before.bitmap, now.bitmap, SIGNATURE_WIDTH, this.pointedAt);
    if (!area) return undefined;
    const frame = await this.deps.capture.captureArea(area);
    this.closeup = area;
    return {
      frame,
      before: beforeFrame ? cropFrame(beforeFrame, area) : undefined,
      note: `Close-ups of the part that changed (x ${area.x} to ${area.x + area.width}, y ${area.y} to ${area.y + area.height} of the screen), BEFORE and AFTER your action. Compare them: was every difference asked for, at the right place, and only there? If not, undo it and do it another way. To click inside the AFTER picture, use in_closeup=true.`
    };
  }

  private async runSteps(call: ToolCallRequest, signal: AbortSignal): Promise<Outcome> {
    const steps: Array<{ tool: string; window: string; args: Record<string, unknown> }> = [];
    const planned = Array.isArray(call.args.steps) ? call.args.steps.length : 0;
    const most = /draw_strokes/.test(JSON.stringify(call.args.steps ?? [])) ? MAX_DRAWING_BATCH : MAX_BATCH;
    for (const raw of Array.isArray(call.args.steps) ? call.args.steps.slice(0, most) : []) {
      let value: unknown = raw;
      if (typeof raw === 'string') {
        try {
          value = JSON.parse(raw);
        } catch {
          value = null;
        }
      }
      const step = value as ({ tool?: unknown; args?: unknown } & Record<string, unknown>) | null;
      if (typeof step?.tool !== 'string') {
        // Skipping one step would run the next ones in the wrong situation.
        return { ok: false, message: `Nothing was done: step ${steps.length + 1} is not valid JSON.` };
      }
      const { tool, args: nested, ...flat } = step;
      const args = nested && typeof nested === 'object' ? { ...flat, ...nested } : flat;
      steps.push({ tool: step.tool, window: asString(args.window).trim(), args });
    }
    if (steps.length === 0) return { ok: false, message: 'No steps provided.' };

    const plannedFor = getWorkingWindow()?.hwnd ?? null;
    this.ownStep = null;
    const done: string[] = [];
    let last: Outcome = { ok: true, message: '' };
    let opening: { front: { hwnd: number; title: string } | null; screenChanged: boolean } | null = null;
    for (const [i, step] of steps.entries()) {
      if (signal.aborted) return { ok: false, aborted: true, message: 'Aborted' };
      if (i > 0 && this.deps.hasNewWords?.()) {
        return {
          ...last,
          look: true,
          message: `Paused after step ${i} of ${steps.length} because the user said something new. Done: ${done.join(' | ')}`
        };
      }
      if (step.window && !(await this.waitForWindow(step.window, signal))) {
        const front = getWorkingWindow()?.title ?? 'none';
        return this.refuse(
          `Stopped before step ${i + 1}: expected a window titled "${step.window}" in front, but it is "${front}". Done: ${done.join(' | ') || 'nothing'}`
        );
      }
      if (step.tool === 'type_text' && opening) {
        if (!(await this.newPlaceOpened(opening.front, opening.screenChanged, signal))) {
          return this.refuse(
            `Paused before step ${i + 1}: nothing was typed, because "${getWorkingWindow()?.title ?? 'none'}" looks like it was there before, not like a new tab or document. Look at the picture. If this is the right place, just type; otherwise open the new one first. Done: ${done.join(' | ')}`
          );
        }
        opening = null;
      }
      const before = opensNewPlace(step.tool, step.args) ? getWorkingWindow() : undefined;
      // A control named by its text may only appear once the step before it has taken effect.
      if (i > 0 && step.tool === 'click') await this.waitForControl(step.args, signal);
      last = !BATCH_TOOLS.has(step.tool)
          ? { ok: false, message: `${step.tool} cannot be part of run_steps.` }
          : await this.step(
              { callId: `${call.callId}-s${i}`, name: step.tool, args: step.args },
              signal
            );
      done.push(`${step.tool}: ${last.message}`);
      if (before !== undefined) opening = { front: before, screenChanged: last.screenChanged === true };
      this.frontHwnd = getWorkingWindow()?.hwnd ?? null;
      if (!last.ok || last.aborted) {
        return { ...last, look: true, message: `Stopped at step ${i + 1}. ${done.join(' | ')}` };
      }
      if (i < steps.length - 1) {
        this.ownStep = { bitmap: (await this.deps.capture.captureNow()).bitmap, hwnd: plannedFor };
      }
    }
    const left = planned - steps.length;
    const finished = asString(call.args.done_message).trim();
    return {
      ...last,
      look: true,
      message: `Completed ${done.length} steps${left > 0 ? `; the last ${left} were not run, send them again` : ''}. ${done.join(' | ')}`,
      // Not when the last step seemed to do nothing: the model should have a look then.
      ...(finished && left <= 0 && last.screenChanged !== false && !this.deps.hasNewWords?.() ? { finished } : {})
    };
  }

  /**
   * Did "new tab" or "new document" really open something? Without this, the text
   * could land in a document the user already had open.
   */
  private async newPlaceOpened(
    before: { hwnd: number; title: string } | null,
    screenChanged: boolean,
    signal: AbortSignal
  ): Promise<boolean> {
    if (!before) return true;
    const isNew = () => {
      const now = getWorkingWindow();
      if (!now) return null;
      if (now.hwnd !== before.hwnd || now.title !== before.title) return true;
      // Many apps keep one title, and one blank document looks like the next.
      const mustChange = NAMED_DOCUMENT.test(now.title) && !BLANK_DOCUMENT.test(now.title);
      return (screenChanged && !mustChange) || null;
    };
    return (await this.waitFor(isNew, NEW_PLACE_WAIT_MS, signal)) === true;
  }

  private async waitForWindow(title: string, signal: AbortSignal): Promise<boolean> {
    const wanted = title.toLowerCase();
    const inFront = () => getWorkingWindow()?.title.toLowerCase().includes(wanted) || null;
    if (!(await this.waitFor(inFront, STEP_WAIT_MS, signal))) return false;
    this.frontHwnd = getWorkingWindow()?.hwnd ?? null;
    return true;
  }

  private async waitForControl(args: Record<string, unknown>, signal: AbortSignal): Promise<void> {
    const label = asString(args.label).trim();
    if (!label || args.element_id !== undefined || args.x !== undefined) return;
    const until = Date.now() + STEP_WAIT_MS;
    for (;;) {
      const controls = await this.refreshControls();
      const found = resolveClick({ elementId: null, point: null, label }, (id) => this.deps.uiMap.get(id), controls);
      if (found.kind !== 'refuse' || Date.now() >= until) return;
      await sleep(120, signal);
    }
  }

  /** Runs one tool and waits for the screen to settle, without looking at it. */
  private async step(call: ToolCallRequest, signal: AbortSignal): Promise<Outcome> {
    // Arrows would point at the wrong things once the screen moves on.
    if (MOVES_SCREEN.has(call.name)) this.deps.overlay.clearDrawing();
    switch (call.name) {
      case 'show_caption': {
        const text = asString(call.args.text).slice(0, 120);
        if (text) this.deps.overlay.showCaption({ text, tone: 'info', ttlMs: 2800 });
        return { ok: true, message: 'Caption displayed.' };
      }
      case 'draw_on_overlay':
        return this.draw(call);
      case 'stop_session':
        this.deps.overlay.showCaption({ text: 'Astra Live stopped', tone: 'info', ttlMs: 2000 });
        return {
          ok: true,
          message: asString(call.args.reason, 'Session ended by user'),
          stopSession: true
        };
      case 'list_windows':
        return {
          ok: true,
          message: `Active window: "${getActiveWindowTitle() || 'none'}". Open windows: ${this.describeWindows(20) || 'none'}.`
        };
      case 'list_controls': {
        const hints = formatControlMapHints(await this.refreshControls());
        return {
          ok: true,
          message:
            hints ||
            `The active window "${getActiveWindowTitle()}" lists no controls. Click by position; use look_closer for small targets.`
        };
      }
      case 'look_closer':
        return this.lookCloser(call);
      case 'switch_monitor':
        return this.switchMonitor(call);
      case 'focus_window':
        return this.focusWindowTool(call);
      case 'open_url':
        return this.openUrl(call, signal);
      case 'open_app':
        return this.openApp(asString(call.args.app_name).trim(), signal);
      case 'wait': {
        const forChange = call.args.until_change === true;
        const ms = Math.max(100, Math.min(forChange ? 60000 : 5000, asNumber(call.args.ms, forChange ? 30000 : 500)));
        // It may have happened while the model was thinking: then there is nothing to wait for.
        const known = this.ownStep?.bitmap ?? this.seen?.bitmap;
        if (forChange && known) {
          const now = await this.deps.capture.captureNow();
          if (hasVisibleChange(known, now.bitmap, SIGNATURE_WIDTH)) {
            return { ok: true, look: true, message: 'The screen had already changed since your last picture.' };
          }
        }
        await this.deps.capture.mark();
        const changed = await this.raceWithAbort(
          this.deps.capture.settle({ graceMs: ms, quietMs: 500, maxMs: forChange ? ms + 3000 : ms }),
          signal
        );
        if (signal.aborted) return { ok: false, aborted: true, message: 'Aborted' };
        // Without the live picture nobody watched the screen.
        if (!forChange || (!changed && !this.deps.capture.isLive())) return { ok: true, look: true, message: 'Waited.' };
        return { ok: true, look: true, message: changed ? 'The screen changed.' : `Nothing changed for ${Math.round(ms / 1000)} seconds.` };
      }
      case 'ask_user':
        return this.askUser(call, signal);
      case 'click':
        return this.click(call, signal);
      case 'hover':
        return this.hover(call, signal);
      case 'drag':
        return this.drag(call, signal);
      case 'set_value':
        return this.setValue(call, signal);
      case 'create_image':
        return this.createImage(call, signal);
      case 'draw_strokes':
        return this.drawStrokes(call, signal);
      case 'type_text':
      case 'press_hotkey':
      case 'scroll':
        return this.input(call, signal);
      default:
        return { ok: false, message: `Unknown tool: ${call.name}` };
    }
  }

  // ---- Pointer actions -------------------------------------------------------

  private async click(call: ToolCallRequest, signal: AbortSignal): Promise<Outcome> {
    const { overlay, uiMap, driver } = this.deps;
    const label = asString(call.args.label).trim();
    const elementId = Number.isInteger(call.args.element_id) ? (call.args.element_id as number) : null;
    let point = asPoint(call.args.x, call.args.y);
    if (point && call.args.in_closeup === true) {
      if (!this.closeup) {
        return this.refuse('Not clicked: there is no current close-up. Call look_closer again.');
      }
      point = {
        x: this.closeup.x + (point.x / 1000) * this.closeup.width,
        y: this.closeup.y + (point.y / 1000) * this.closeup.height
      };
    }

    const request = { elementId, point, label };
    let target = resolveClick(request, (id) => uiMap.get(id), uiMap.current());
    if (target.kind === 'refuse') {
      // An earlier step may have opened what the model is asking for.
      const controls = await this.refreshControls();
      target = resolveClick(request, (id) => uiMap.get(id), controls);
    }
    if (target.kind === 'refuse') return this.refuse(target.message);

    if (target.kind === 'point') {
      const app = target.point.y >= 935 || /taskbar|pinned/i.test(label) ? TASKBAR_APP.exec(label) : null;
      if (app) return this.openApp(app[1].toLowerCase(), signal);
      const grounder = this.deps.getGrounder?.() ?? null;
      if (grounder && label) {
        const { frame } = await this.deps.capture.captureNow();
        const found = await grounder.locateElement(frame, label, target.point, signal);
        if (found) target = { kind: 'point', point: found.point };
      }
    }

    let approvedName: string | null = null;
    for (;;) {
      if (signal.aborted) return { ok: false, aborted: true, message: 'Aborted' };
      const aim = await this.aim(target, label);
      if ('refused' in aim) return this.refuse(aim.refused);
      if (approvedName !== null && aim.name !== approvedName) {
        return this.refuse(`Not clicked: the target changed to "${aim.name}" after the user approved.`);
      }
      if (approvedName === null) {
        const review = await this.review(call, signal, aim);
        if (typeof review === 'object') return review;
        if (review === 'approved') {
          // Time has passed while the card was open: check the target again.
          approvedName = aim.name;
          continue;
        }
      }
      if (signal.aborted) return { ok: false, aborted: true, message: 'Aborted' };

      const triple = call.args.triple_click === true;
      const double = call.args.double_click === true;
      const shown = label || aim.name || 'target';
      this.deps.onStateChange('acting', `Click "${shown}"`);
      this.showClick(call.callId, aim, triple ? `3× ${shown}` : double ? `2× ${shown}` : shown);
      const changed = await this.act(SETTLE.click, () =>
        overlay.withCapsuleClickThrough(async () => {
          const { x, y } = aim.physical;
          await driver.whileHolding(heldKeys(call), () =>
            triple
              ? driver.tripleClickPhysical(x, y)
              : double
              ? driver.doubleClickPhysical(x, y)
              : driver.clickPhysical(x, y, asString(call.args.button, 'left') as MouseButton)
          );
        })
      );
      setTimeout(() => overlay.setAiCursor({ visible: false }), 900);
      const where =
        target.kind === 'control'
          ? `click:#${target.control.id}`
          : `click:${Math.round(target.point.x / 15)}:${Math.round(target.point.y / 15)}`;
      return this.finish(where, changed, `Clicked "${aim.name || shown}"`);
    }
  }

  /** Finds out where the target is right now, or why it must not be clicked. */
  private async aim(target: Exclude<ClickTarget, { kind: 'refuse' }>, label = ''): Promise<Aim | { refused: string }> {
    const { overlay, uiMap } = this.deps;
    if (target.kind === 'point') return this.aimAtPoint(target.point, undefined, label);

    let control = target.control;
    this.pointedAt = { x: control.x, y: control.y };
    for (let attempt = 0; ; attempt++) {
      const { id } = control;
      const at = await overlay.withCapsuleClickThrough(() => uiMap.locate(id));
      const what = `"${control.name}"`;
      if (at === null) return this.aimAtPoint({ x: control.x, y: control.y }, control);
      switch (at.status) {
        case 'ok':
          if (at.name && at.name !== control.name && matchScore(control.name, { name: at.name, role: control.role }) < SAME_NAME) {
            return { refused: `Not clicked: ${what} now says "${at.name}".` };
          }
          return {
            physical: at.point,
            rect: this.toNormalizedRect(at.rect),
            name: at.name || control.name
          };
        case 'covered':
          return { refused: `Not clicked: "${at.by}" is on top of ${what}. Close or move it first.` };
        case 'disabled':
          return { refused: `Not clicked: ${what} is disabled right now.` };
        case 'hidden':
          return { refused: `Not clicked: ${what} is out of view. Scroll to it first.` };
        case 'gone': {
          // Pages often rebuild a list: the same role and name, if there is only one, is it.
          const twins = (await this.refreshControls()).filter(
            (c) => c.role === control.role && c.name === control.name
          );
          if (attempt > 0 || twins.length !== 1) {
            return { refused: `Not clicked: ${what} is no longer on the screen.` };
          }
          control = twins[0];
        }
      }
    }
  }

  /**
   * True when only our own earlier steps of this batch changed the spot, which the
   * plan expected. Not when another window came up, something else moved, or a
   * control with a different name is there now.
   */
  private async changedByPlan(now: Capture, point: NormalizedPoint, label: string): Promise<boolean> {
    const own = this.ownStep;
    if (!own || (getWorkingWindow()?.hwnd ?? null) !== own.hwnd) return false;
    if (this.deps.guard.checkPointChanged(own.bitmap, now.bitmap, SIGNATURE_WIDTH, point)) return false;
    const under = smallestControlAt(await this.refreshControls(), point);
    return !under || !label || matchScore(label, under) >= SAME_NAME;
  }

  private async aimAtPoint(point: NormalizedPoint, control?: UiControl, label = ''): Promise<Aim | { refused: string }> {
    this.pointedAt = point;
    const { guard, uiMap } = this.deps;
    const now = await this.deps.capture.captureNow();
    if (this.seen) {
      const changed =
        this.seen.live === now.live
          ? guard.checkPointChanged(this.seen.bitmap, now.bitmap, SIGNATURE_WIDTH, point)
          : guard.checkTargetShifted(this.seen.bitmap, now.bitmap).shifted;
      if (changed && !(await this.changedByPlan(now, point, label))) {
        return { refused: 'Not clicked: the screen changed at that spot since the last screenshot. Look at the new one.' };
      }
    }
    const under = control ?? smallestControlAt(uiMap.current(), point);
    return {
      physical: this.toPhysicalPoint(point),
      rect: under?.rect ?? {
        x: Math.max(0, point.x - 24),
        y: Math.max(0, point.y - 24),
        width: 48,
        height: 48
      },
      name: under?.name ?? ''
    };
  }

  /** Rests the pointer on something, for tooltips and menus that open that way. */
  private async hover(call: ToolCallRequest, signal: AbortSignal): Promise<Outcome> {
    const { uiMap, overlay, driver, onStateChange } = this.deps;
    const label = asString(call.args.label).trim();
    const elementId = Number.isInteger(call.args.element_id) ? (call.args.element_id as number) : null;
    const request = { elementId, point: asPoint(call.args.x, call.args.y), label };
    let target = resolveClick(request, (id) => uiMap.get(id), uiMap.current());
    if (target.kind === 'refuse') {
      target = resolveClick(request, (id) => uiMap.get(id), await this.refreshControls());
    }
    if (target.kind === 'refuse') return this.refuse(target.message.replace('Not clicked', 'Not hovered'));
    const aim = await this.aim(target);
    if ('refused' in aim) return this.refuse(aim.refused.replace('Not clicked', 'Not hovered'));
    if (signal.aborted) return { ok: false, aborted: true, message: 'Aborted' };
    const shown = aim.name || label || 'target';
    onStateChange('acting', `Point at "${shown}"`);
    const { x, y } = aim.physical;
    const changed = await this.act(SETTLE.hover, () =>
      overlay.withCapsuleClickThrough(async () => {
        // A second small move, because some apps ignore a pointer that simply appears.
        driver.movePhysical(x - 3, y);
        await sleep(20, signal);
        driver.movePhysical(x, y);
      })
    );
    return this.finish(`hover:${x}:${y}`, changed, `Pointing at "${shown}"`);
  }

  private async drag(call: ToolCallRequest, signal: AbortSignal): Promise<Outcome> {
    const from = asPoint(call.args.from_x, call.args.from_y);
    const to = asPoint(call.args.to_x, call.args.to_y);
    if (!from || !to) return this.refuse('Not dragged: give from_x, from_y, to_x and to_y (0..1000).');
    const review = await this.review(call, signal);
    if (typeof review === 'object') return review;
    const start = await this.aimAtPoint(from);
    if ('refused' in start) return this.refuse(start.refused.replace('Not clicked', 'Not dragged'));
    if (signal.aborted) return { ok: false, aborted: true, message: 'Aborted' };
    this.deps.onStateChange('acting', 'Dragging');
    const end = this.toPhysicalPoint(to);
    const changed = await this.act(SETTLE.click, () =>
      this.deps.overlay.withCapsuleClickThrough(() =>
        this.deps.driver.whileHolding(heldKeys(call), () =>
          this.deps.driver.dragPhysical(start.physical.x, start.physical.y, end.x, end.y)
        )
      )
    );
    this.pointedAt = to;
    return this.finish(`drag:${JSON.stringify([from, to])}`, changed, 'Dragged');
  }

  /** Sets a slider or number control to an exact value instead of aiming at a pixel. */
  private async setValue(call: ToolCallRequest, signal: AbortSignal): Promise<Outcome> {
    const { uiMap, onStateChange } = this.deps;
    const label = asString(call.args.label).trim();
    const value = asNumber(call.args.value, NaN);
    if (!Number.isFinite(value)) return { ok: false, message: 'Nothing set: give a number in "value".' };
    const elementId = Number.isInteger(call.args.element_id) ? (call.args.element_id as number) : null;
    const request = { elementId, point: null, label };
    let target = resolveClick(request, (id) => uiMap.get(id), uiMap.current());
    if (target.kind !== 'control') {
      target = resolveClick(request, (id) => uiMap.get(id), await this.refreshControls());
    }
    if (target.kind === 'refuse') return this.refuse(target.message.replace('Not clicked', 'Nothing set'));
    if (target.kind !== 'control') return this.refuse('Nothing set: name a slider from the controls list.');
    const aim = await this.aim(target);
    if ('refused' in aim) return this.refuse(aim.refused);
    const review = await this.review(call, signal, aim);
    if (typeof review === 'object') return review;
    if (signal.aborted) return { ok: false, aborted: true, message: 'Aborted' };
    const { id } = target.control;
    onStateChange('acting', `Set "${aim.name}" to ${value}`);
    let result: Awaited<ReturnType<UiMap['setValue']>> = null;
    const changed = await this.act(SETTLE.typing, async () => {
      result = await uiMap.setValue(id, value);
    });
    const done = result as Awaited<ReturnType<UiMap['setValue']>>;
    if (done?.status !== 'ok') {
      return this.refuse(
        `Nothing set: "${aim.name}" does not take a value directly. Click it and use press_hotkey with repeat, or type the number.`
      );
    }
    const limits = done.value === value ? '' : ` It only goes from ${done.min} to ${done.max}.`;
    return { ok: true, look: true, screenChanged: changed || undefined, message: `Set "${aim.name}" to ${done.value}.${limits}` };
  }

  /**
   * Makes a picture with an image model. It always asks first, whatever the model
   * says: it costs money and sends the description to another service.
   */
  private async createImage(call: ToolCallRequest, signal: AbortSignal): Promise<Outcome> {
    const { overlay, driver, capture, onStateChange } = this.deps;
    const prompt = asString(call.args.prompt).trim().slice(0, 2000);
    if (!prompt) return { ok: false, message: 'No picture made: describe it in "prompt".' };
    const service = this.deps.getImageService?.() ?? null;
    if (!service) {
      return { ok: false, message: 'No picture made: the user has no Gemini or OpenAI key in Settings. Tell them, or do it another way.' };
    }
    const target = call.args.paste === true ? getWorkingWindow() : null;
    const where = target ? `, then paste it into "${target.title}"` : '';
    onStateChange('waiting_approval', 'Create a picture?');
    overlay.syncToDisplay(this.seen?.display ?? capture.getDisplayMetrics());
    const answer = await this.raceWithAbort(
      overlay.requestApproval({
        id: call.callId,
        title: 'Create an AI picture?',
        description: `${service.label}, ${service.cost}${where}. Replaces what is in your clipboard.`,
        actionSummary: prompt
      }),
      signal
    );
    if (!answer) {
      overlay.cancelCard(call.callId);
      return { ok: false, aborted: true, message: 'Aborted' };
    }
    if (!answer.approved) {
      return {
        ok: false,
        look: true,
        needsReviewDenied: true,
        message: 'The user does not want an AI-made picture. Do not ask again. Do it without one if that makes sense, or finish.'
      };
    }

    onStateChange('acting', 'Creating the picture…');
    overlay.showCaption({ text: 'Creating the picture…', tone: 'acting', ttlMs: 20000 });
    let bytes: Buffer;
    try {
      bytes = await service.create(prompt, call.args.wide === true, signal);
    } catch (err) {
      if (signal.aborted) return { ok: false, aborted: true, message: 'Aborted' };
      return { ok: false, message: `No picture made: ${err instanceof Error ? err.message : String(err)}. Tell the user; do not try again unless they ask.` };
    }
    if (signal.aborted) return { ok: false, aborted: true, message: 'Aborted' };
    const image = nativeImage.createFromBuffer(bytes);
    if (image.isEmpty()) return { ok: false, message: 'No picture made: the file could not be read.' };
    const folder = path.join(app.getPath('pictures'), 'Astra Live');
    const file = path.join(folder, `picture-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.jpg`);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, image.toJPEG(95));
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' }) })]);
    const saved = `The picture is in the clipboard and saved as ${file}.`;
    if (!target) return { ok: true, message: saved };
    if (isAstraInFront()) {
      focusWindow(target.hwnd);
      await sleep(120, signal);
    }
    if (getWorkingWindow()?.hwnd !== target.hwnd) {
      return this.refuse(`${saved} Not pasted: another window came to the front.`);
    }
    const changed = await this.act(SETTLE.page, () => driver.hotkey(['ctrl', 'v']));
    return { ok: true, look: true, screenChanged: changed, message: `${saved} ${changed ? 'Pasted.' : 'Pasting changed nothing visible.'}` };
  }

  private async drawStrokes(call: ToolCallRequest, signal: AbortSignal): Promise<Outcome> {
    const { overlay, driver, onStateChange } = this.deps;
    const from = asPoint(call.args.left, call.args.top);
    const to = asPoint(call.args.right, call.args.bottom);
    if (!from || !to || to.x - from.x < 20 || to.y - from.y < 20) {
      return this.refuse('Nothing drawn: give left, top, right and bottom of the empty canvas (0..1000).');
    }
    const [a, b] = [this.toPhysicalPoint(from), this.toPhysicalPoint(to)];
    const paths = toMousePaths(call.args.strokes, { left: a.x, top: a.y, width: b.x - a.x, height: b.y - a.y });
    if (paths.length === 0) return this.refuse('Nothing drawn: no valid strokes.');

    const front = getWorkingWindow();
    if (!front || this.frontChanged()) {
      return this.refuse('Nothing drawn: another window came to the front since the last screenshot.');
    }
    // A stroke across a button would press it.
    const button = (await this.refreshControls()).find(
      (c) =>
        c.rect.width * c.rect.height < 20000 &&
        c.x > from.x && c.x < to.x && c.y > from.y && c.y < to.y
    );
    if (button) {
      return this.refuse(`Nothing drawn: "${button.name}" is inside that area. Give only the empty part of the canvas.`);
    }
    // Outside a drawing app, dragging can move files or select text.
    const review = await this.review(
      DRAWING_APP.test(front.title)
        ? call
        : { ...call, args: { ...call.args, needs_review: true, reason: `Draw with the mouse in "${front.title}"` } },
      signal
    );
    if (typeof review === 'object') return review;
    if (isAstraInFront()) {
      focusWindow(front.hwnd);
      await sleep(80, signal);
    }
    onStateChange('acting', `Drawing ${paths.length} strokes`);
    let drawn = 0;
    const changed = await this.act(SETTLE.click, () =>
      overlay.withCapsuleClickThrough(async () => {
        for (const path of paths) {
          if (signal.aborted || getWorkingWindow()?.hwnd !== front.hwnd) return;
          await driver.strokePhysical(path, signal);
          drawn++;
        }
      })
    );
    if (signal.aborted) return { ok: false, aborted: true, message: 'Aborted' };
    if (drawn < paths.length) {
      return this.refuse(`Stopped after ${drawn} of ${paths.length} strokes: another window came to the front.`);
    }
    return this.finish('draw_strokes', changed, `Drew ${drawn} strokes`);
  }

  // ---- Keyboard and wheel ----------------------------------------------------

  /** Where the keys will land. The capsule may have the keyboard if the user has just typed there. */
  private async keyboardPlace(signal: AbortSignal): Promise<Place> {
    if (isAstraInFront()) {
      const working = getWorkingWindow();
      if (!working) return 'unknown';
      focusWindow(working.hwnd);
      await sleep(80, signal);
      if (isAstraInFront()) return 'unknown';
    }
    return placeOf(
      await this.deps.uiMap.focus(),
      this.deps.uiMap.current().some((c) => UNDO.test(c.name) || (c.role === 'menuitem' && c.name.trim() === 'Edit'))
    );
  }

  private async input(call: ToolCallRequest, signal: AbortSignal): Promise<Outcome> {
    const { driver, overlay, onStateChange } = this.deps;
    const place = call.name === 'scroll' ? undefined : await this.keyboardPlace(signal);
    const review = await this.review(call, signal, undefined, place);
    if (typeof review === 'object') return review;
    if (signal.aborted) return { ok: false, aborted: true, message: 'Aborted' };

    if (call.name === 'scroll') {
      const at = asPoint(call.args.x, call.args.y);
      const physical = at ? this.toPhysicalPoint(at) : this.workingWindowCentre();
      const dy = toTicks(asNumber(call.args.delta_y, 3));
      onStateChange('acting', dy < 0 ? 'Scrolling up' : 'Scrolling down');
      const changed = await this.act(SETTLE.scroll, () =>
        overlay.withCapsuleClickThrough(() =>
          driver.whileHolding(heldKeys(call), () =>
            driver.scrollPhysical(physical.x, physical.y, dy, toTicks(asNumber(call.args.delta_x, 0)))
          )
        )
      );
      return this.finish(`scroll:${Math.sign(dy)}`, changed, `Scrolled ${dy} ticks`);
    }

    // Someone clicked elsewhere, or a window popped up: the keys would land there.
    if (this.frontChanged()) {
      return this.refuse('Nothing typed: another window came to the front since the last screenshot.');
    }

    // Keys go to the focused window. After typing in the capsule that is Astra Live itself.
    if (isAstraInFront()) {
      const working = getWorkingWindow();
      if (!working) return this.refuse('Nothing typed: no other window is open.');
      focusWindow(working.hwnd);
      await sleep(80, signal);
    }

    if (call.name === 'press_hotkey') {
      const keys = Array.isArray(call.args.keys) ? call.args.keys.map(String) : [];
      const shown = asString(call.args.label, keys.join('+'));
      const times = Math.max(1, Math.min(MAX_REPEAT, Math.round(asNumber(call.args.repeat, 1))));
      onStateChange('acting', `Press ${keys.join('+')}`);
      overlay.showCaption({ text: `Hotkey: ${shown}`, tone: 'acting', ttlMs: 1500 });
      const holdMs = Math.min(MAX_HOLD_MS, asNumber(call.args.hold_ms, 0));
      if (holdMs > 0) {
        const held = await this.act(SETTLE.click, () =>
          driver.holdKeys(keys, holdMs, () => !signal.aborted && !this.frontChanged())
        );
        return this.finish(`hold:${keys.join('+')}`, held, `Held ${keys.join('+')} for ${holdMs} ms`);
      }
      const changed = await this.act(SETTLE.click, async () => {
        for (let i = 0; i < times && !signal.aborted; i++) {
          if (i > 0) {
            await sleep(20, signal);
            if (this.frontChanged()) return;
          }
          await driver.hotkey(keys);
        }
      });
      return this.finish(`hotkey:${keys.join('+')}`, changed, `Pressed ${keys.join('+')}${times > 1 ? ` ${times} times` : ''}`);
    }

    const text = asString(call.args.text);
    const submit = call.args.submit === true;
    let interrupted = false;
    onStateChange('acting', `Type "${text.slice(0, 40)}"`);
    overlay.showCaption({ text: asString(call.args.label, 'Typing text'), tone: 'acting', ttlMs: 1600 });
    const changed = await this.act(submit ? SETTLE.click : SETTLE.typing, async () => {
      await driver.typeText(text, undefined, signal);
      if (submit && !signal.aborted) {
        if (this.frontChanged()) interrupted = true;
        else await driver.hotkey(['enter']);
      }
    });
    this.freshLetters = submit ? 0 : text.length;
    if (interrupted) {
      return this.refuse('Typed, but did not press Enter: another window came to the front.');
    }
    return this.finish(`type:${text}`, changed, submit ? 'Typed and pressed Enter' : 'Typed');
  }

  private frontChanged(): boolean {
    return this.frontHwnd !== null && getWorkingWindow()?.hwnd !== this.frontHwnd;
  }

  // ---- Windows, apps and pages -----------------------------------------------

  private async switchMonitor(call: ToolCallRequest): Promise<Outcome> {
    const { capture, overlay } = this.deps;
    const requested = typeof call.args.monitor === 'number' ? call.args.monitor : undefined;
    const { index, total } = capture.switchMonitor(requested);
    overlay.showCaption({ text: `Viewing Monitor ${index} of ${total}`, tone: 'info', ttlMs: 1800 });
    const here = listOpenWindows(20).filter((w) => capture.getMonitorNumberForRect(w.rect) === index);
    return {
      ok: true,
      look: true,
      hwnd: here[0]?.hwnd,
      message: `Switched to Monitor ${index} of ${total}. Windows there: ${here.map((w) => `"${w.title}"`).join(', ') || 'none'}.`
    };
  }

  private async focusWindowTool(call: ToolCallRequest): Promise<Outcome> {
    const query = asString(call.args.query).trim();
    await this.deps.capture.mark();
    const focused = focusWindowByTitle(query);
    if (!focused) {
      return {
        ok: false,
        message: `No open window matched "${query}". Open windows: ${this.describeWindows(15) || 'none'}. Try open_app instead.`
      };
    }
    return this.arriveAt(focused, SETTLE.focus, `Focused window "${focused.title}".`);
  }

  private async openUrl(call: ToolCallRequest, signal: AbortSignal): Promise<Outcome> {
    let url = asString(call.args.url).trim();
    if (!url) return { ok: false, message: 'URL cannot be empty.' };
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;

    // Prevent duplicate-tab loops when the same URL was just opened
    const key = url.replace(/\/+$/, '').toLowerCase();
    if (Date.now() - (this.recentUrls.get(key) ?? 0) < 15000) {
      return this.refuse(
        `${url} was already opened just now. Do NOT call open_url again; use the page that is open.`
      );
    }
    this.recentUrls.set(key, Date.now());

    this.deps.onStateChange('acting', `Opening ${url}`);
    this.deps.overlay.showCaption({ text: `Opening ${url}`, tone: 'acting', ttlMs: 2200 });
    await this.deps.capture.mark();
    if (!(await this.openInBrowser(asString(call.args.browser), url))) await shell.openExternal(url);
    const inFront = () => {
      const w = getWorkingWindow();
      return w && BROWSER_WINDOW.test(w.title) ? w : null;
    };
    // Windows may open the tab in a browser on another monitor without focusing it.
    const browser =
      (await this.waitFor(inFront, 1200, signal)) ??
      listOpenWindows(50).find((w) => BROWSER_WINDOW.test(w.title)) ??
      null;
    if (!browser) return { ok: true, look: true, message: `Opened ${url}.` };
    focusWindow(browser.hwnd);
    return this.arriveAt(
      browser,
      SETTLE.page,
      `Opened ${url}. Do not call open_url again for this site; use the open page.`
    );
  }

  /** Opens the page in the browser the user named. False when it has to be the default one. */
  private async openInBrowser(browser: string, url: string): Promise<boolean> {
    const exe = BROWSER_EXES[browser]?.().find((p) => fs.existsSync(p));
    return exe ? this.spawnDetachedSafe(exe, [url]) : false;
  }

  private async openApp(appName: string, signal: AbortSignal): Promise<Outcome> {
    if (!appName) return { ok: false, message: 'app_name cannot be empty.' };
    this.deps.onStateChange('acting', `Opening ${appName}`);
    const known = APP_WINDOWS[appName.toLowerCase()];
    const apps = this.deps.apps ?? installedApps;
    const match = known ? null : await apps.find(appName);
    const installed = match?.app ?? null;
    const names = [appName, ...(installed ? [installed.name, everydayName(installed.name)] : [])];
    const isBrowser = names.some((n) => BROWSER_NAME.test(n));
    // A web page about Excel is not Excel.
    const isIt = (title: string) =>
      known ? known.test(title) : isWindowOf(title, names) && (isBrowser || !BROWSER_WINDOW.test(title));
    const find = () => listOpenWindows(50).find((w) => isIt(w.title)) ?? null;

    await this.deps.capture.mark();
    const existing = find();
    if (existing) {
      focusWindow(existing.hwnd);
      return this.arriveAt(existing, SETTLE.focus, `Focused "${existing.title}", which was already open.`);
    }

    const before = new Set(listOpenWindows(200).map((w) => w.hwnd));
    const front = getWorkingWindow()?.hwnd ?? null;
    const launched = installed ? await this.launchInstalled(installed, match!.sure) : await this.launchWindowsApp(appName);
    if (!launched.ok) {
      const similar = match?.similar ?? [];
      if (similar.length > 0) {
        return { ok: false, message: `No installed app is called exactly "${appName}". Similar ones: ${similar.join(', ')}. Call open_app with the one that is meant, or ask the user.` };
      }
      if (!known && apps.isKnown()) {
        return { ok: false, message: `"${appName}" is not among the apps in the Start menu. Tell the user; do not use a website instead unless they agree.` };
      }
      return launched;
    }
    const opened = await this.waitFor(
      () => {
        const fresh = find() ?? listOpenWindows(200).find((w) => !before.has(w.hwnd));
        if (fresh) return fresh;
        // It was open already, under a title that does not name it (a song, a chat).
        const now = getWorkingWindow();
        return now && now.hwnd !== front ? now : null;
      },
      APP_WAIT_MS,
      signal
    );
    if (!opened) {
      return { ok: true, look: true, message: `${launched.message} Its window has not appeared yet; wait and look again.` };
    }
    focusWindow(opened.hwnd);
    return this.arriveAt(opened, SETTLE.launch, launched.message);
  }

  private async arriveAt(window: DesktopWindowInfo, settle: SettleOptions, message: string): Promise<Outcome> {
    const { capture, overlay } = this.deps;
    capture.lockToWindowRect(getWindowRectByHwnd(window.hwnd));
    overlay.showCaption({ text: `Switched to ${window.title}`, tone: 'acting', ttlMs: 1800 });
    await capture.settle(settle);
    // Windows sometimes keeps another window in front.
    for (let attempt = 0; !isInFront(window.hwnd); attempt++) {
      if (attempt === 3) {
        return this.refuse(`Windows did not let "${window.title}" come to the front. Click on it, or try focus_window again.`);
      }
      focusWindow(window.hwnd);
      await sleep(150);
    }
    return { ok: true, look: true, hwnd: window.hwnd, message };
  }

  private async waitFor<T>(probe: () => T | null, maxMs: number, signal: AbortSignal): Promise<T | null> {
    const until = Date.now() + maxMs;
    for (;;) {
      const found = probe();
      if (found || Date.now() >= until) return found;
      await sleep(80, signal);
    }
  }

  // ---- Looking, drawing, asking ----------------------------------------------

  private async lookCloser(call: ToolCallRequest): Promise<Outcome> {
    const centre = asPoint(call.args.x, call.args.y);
    if (!centre) return this.refuse('Give x and y (0..1000) for the area to look at.');
    const size = Math.max(100, Math.min(500, asNumber(call.args.size, 250)));
    const area = {
      x: Math.max(0, Math.min(1000 - size, centre.x - size / 2)),
      y: Math.max(0, Math.min(1000 - size, centre.y - size / 2)),
      width: size,
      height: size
    };
    const { capture } = this.deps;
    const [now, frame] = await Promise.all([capture.captureNow(), capture.captureArea(area)]);
    this.setSeen(now.bitmap, now.frame.display, now.live);
    this.closeup = area;
    return {
      ok: true,
      postFrame: frame,
      message:
        'Close-up attached. To click in it, call click with in_closeup=true and x, y as positions inside this picture (0..1000).'
    };
  }

  /** A new request: its first drawing replaces the one from before. */
  newRequest(): void {
    this.drawingIsOld = true;
  }

  /** What the user sees drawn on the screen. The model's own pictures do not show it. */
  describeDrawing(): string {
    if (this.drawn.length === 0 || !this.deps.overlay.hasDrawing()) return '';
    return `Already drawn on the overlay (only the user sees it; your next drawing replaces it, so to change or extend it draw all of it again): ${this.drawn.join('; ').slice(0, 1500)}`;
  }

  private async draw(call: ToolCallRequest): Promise<Outcome> {
    const { args } = call;
    const { overlay, capture } = this.deps;
    const action = asString(args.action, 'note') as WhiteboardAction;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined);
    if (action === 'clear') {
      overlay.clearDrawing();
      this.drawn = [];
      return { ok: true, message: 'The drawing is gone.' };
    }

    let rect: NormalizedRect | undefined;
    const target = str(args.target);
    if (target && action !== 'diagram') {
      const point = asPoint(args.to_x ?? args.x, args.to_y ?? args.y);
      const found = resolveClick({ elementId: null, point, label: target }, (id) => this.deps.uiMap.get(id), await this.refreshControls());
      if (found.kind === 'control') rect = found.control.rect;
      else if (!point) {
        return { ok: false, look: true, message: `Not drawn: no single control says "${target}". Give x and y from the picture.` };
      }
    }
    const nodes = list(args.nodes);
    if (action === 'diagram' && !nodes?.length && !list(args.edges)?.length) {
      return { ok: false, message: 'Not drawn: a diagram needs nodes, and edges such as "Client -> Server: request".' };
    }

    if (this.drawingIsOld && args.keep !== true) {
      overlay.clearDrawing();
      this.drawn = [];
    }
    this.drawingIsOld = false;
    overlay.syncToDisplay(capture.getDisplayMetrics());
    overlay.drawWhiteboard({
      id: `wb-${call.callId}`,
      action,
      x: num(args.x),
      y: num(args.y),
      toX: num(args.to_x),
      toY: num(args.to_y),
      width: num(args.width),
      height: num(args.height),
      title: str(args.title),
      text: str(args.text),
      nodes,
      edges: list(args.edges),
      rect,
      color: str(args.color)
    });
    if (action === 'diagram') this.drawn = [];
    const { action: _, color: __, ...what } = args;
    this.drawn.push(`${action} ${JSON.stringify(what)}`);
    return { ok: true, message: `Drew the ${action}. It stays until the user closes it.` };
  }

  private async askUser(call: ToolCallRequest, signal: AbortSignal): Promise<Outcome> {
    const { overlay, capture, onStateChange } = this.deps;
    onStateChange('waiting_approval', 'Waiting for your input…');
    overlay.syncToDisplay(capture.getDisplayMetrics());
    const reply = await this.raceWithAbort(
      overlay.requestClarification({
        id: call.callId,
        title: asString(call.args.title, 'Astra Live'),
        message: asString(call.args.message, 'Please clarify how to proceed.')
      }),
      signal
    );
    if (!reply) {
      overlay.cancelCard(call.callId);
      return { ok: false, aborted: true, message: 'Aborted' };
    }
    return {
      ok: true,
      message: reply.text ? `User replied: ${reply.text}` : 'User dismissed the prompt.'
    };
  }

  // ---- Shared pieces ---------------------------------------------------------

  /** Asks the user first when the action is sensitive. */
  private async review(
    call: ToolCallRequest,
    signal: AbortSignal,
    aim?: Aim,
    place?: Place
  ): Promise<'clear' | 'approved' | Outcome> {
    const { guard, overlay, capture, onStateChange } = this.deps;
    const policy = this.deps.policy ?? this.ownPolicy;
    const letters = this.freshLetters;
    this.freshLetters = 0;
    const assessment = guard.assessAction(call, aim?.name, place);
    if (!assessment.needsReview || !assessment.kind) return 'clear';
    const { kind } = assessment;
    const backspaces = keyNames(call).length === 1 && /^(backspace|bksp|back)$/.test(keyNames(call)[0])
      ? Math.max(1, asNumber(call.args.repeat, 1))
      : 0;
    const ownTyping = kind === 'smallEdit' && backspaces > 0 && !call.args.hold_ms && backspaces <= letters;
    if (!policy.mustAsk({ kind, ownTyping })) {
      if (ownTyping) this.freshLetters = letters - backspaces;
      return 'clear';
    }
    onStateChange('waiting_approval', `Review: ${assessment.reason}`);
    overlay.syncToDisplay(this.seen?.display ?? capture.getDisplayMetrics());
    const approval = await this.raceWithAbort(
      overlay.requestApproval({
        id: call.callId,
        title: CARD_TITLES[kind],
        description: assessment.reason,
        actionSummary: `${this.summarizeAction(call, aim)} in "${(getWorkingWindow()?.title ?? 'the window in front').slice(0, 60)}"`,
        canAllowForTask: policy.canAllowForTask(kind),
        targetPoint: aim && { x: aim.rect.x + aim.rect.width / 2, y: aim.rect.y + aim.rect.height / 2 },
        targetRect: aim?.rect
      }),
      signal
    );
    if (!approval) {
      overlay.cancelCard(call.callId);
      return { ok: false, aborted: true, message: 'Aborted' };
    }
    if (approval.approved) {
      policy.approved(kind, approval.forTask === true);
      return 'approved';
    }
    overlay.showCaption({ text: 'Action denied by user', tone: 'warning', ttlMs: 2200 });
    return {
      ok: false,
      needsReviewDenied: true,
      message: 'User denied this action. Do not retry it unless they ask.'
    };
  }

  /** Runs an input action and reports whether the screen reacted. */
  private async act(settle: SettleOptions, press: () => Promise<void>): Promise<boolean> {
    const { capture } = this.deps;
    const before = capture.isLive() ? null : await capture.captureNow();
    await capture.mark();
    await press();
    const moved = await capture.settle(settle);
    if (!before) return moved;
    const after = await capture.captureNow();
    this.spare = { shot: after, at: Date.now() };
    return before.live !== after.live || hasVisibleChange(before.bitmap, after.bitmap, SIGNATURE_WIDTH);
  }

  private finish(signature: string, changed: boolean, did: string): Outcome {
    const { guard, overlay } = this.deps;
    if (guard.recordActionOutcome(signature, changed).retryLoopDetected) {
      overlay.showCaption({
        text: 'No visual change after repeated attempts — stopping loop',
        tone: 'warning',
        ttlMs: 2600
      });
      return {
        ok: false,
        look: true,
        screenChanged: false,
        retryLoopDetected: true,
        message:
          'Stopped: the same action changed nothing 3 times in a row. Try a different approach or ask the user.'
      };
    }
    return {
      ok: true,
      look: true,
      screenChanged: changed,
      message: changed ? `${did}.` : `${did}, but nothing visibly changed.`
    };
  }

  private refuse(message: string): Outcome {
    return { ok: false, look: true, message };
  }

  private refreshControls(): Promise<UiControl[]> {
    const { capture, uiMap } = this.deps;
    return uiMap.refresh(this.toPhysicalBounds(capture.getDisplayMetrics()), getWorkingWindow()?.hwnd);
  }

  private describeWindows(limit: number): string {
    return listOpenWindows(limit)
      .map((w) => `[Monitor ${this.deps.capture.getMonitorNumberForRect(w.rect)}] "${w.title}"`)
      .join(', ');
  }

  private showClick(id: string, aim: Aim, label: string): void {
    const { overlay } = this.deps;
    const point = this.toNormalizedPoint(aim.physical);
    overlay.syncToDisplay(this.actingDisplay());
    overlay.setAiCursor({ visible: true, point, label, state: 'clicking' });
    overlay.showHighlightBox({ id: `act-${id}`, rect: aim.rect, label, color: '#67E8F9', ttlMs: 1400 });
    overlay.showClickRipple({ id: `rip-${id}`, point, label, color: '#A78BFA', ttlMs: 1100 });
  }

  /** Coordinates always refer to the display of the picture the model saw. */
  private actingDisplay(): DisplayMetrics {
    return this.seen?.display ?? this.deps.capture.getDisplayMetrics();
  }

  private toPhysicalPoint(point: NormalizedPoint): { x: number; y: number } {
    return screen.dipToScreenPoint(normalizedToLogical(point, this.actingDisplay()));
  }

  private toNormalizedPoint(p: { x: number; y: number }): NormalizedPoint {
    const b = this.toPhysicalBounds(this.actingDisplay());
    return { x: ((p.x - b.x) * 1000) / b.width, y: ((p.y - b.y) * 1000) / b.height };
  }

  private toNormalizedRect(r: PhysicalDisplayBounds): NormalizedRect {
    const from = this.toNormalizedPoint(r);
    const to = this.toNormalizedPoint({ x: r.x + r.width, y: r.y + r.height });
    return { ...from, width: to.x - from.x, height: to.y - from.y };
  }

  private workingWindowCentre(): { x: number; y: number } {
    const rect = getWorkingWindow()?.rect;
    if (!rect) return this.toPhysicalPoint({ x: 500, y: 500 });
    return { x: Math.round((rect.left + rect.right) / 2), y: Math.round((rect.top + rect.bottom) / 2) };
  }

  private spawnDetachedSafe(exePath: string, args: string[] = []): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(ok);
      };
      try {
        const child = spawn(exePath, args, {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
          shell: false
        });
        child.once('error', () => done(false));
        child.once('spawn', () => {
          child.unref();
          done(true);
        });
        timer = setTimeout(() => {
          try {
            child.unref();
          } catch {
            // ignore
          }
          done(true);
        }, 400);
      } catch {
        done(false);
      }
    });
  }

  /** Opens an app the way the Start menu does, whatever kind of app it is. */
  private async launchInstalled(target: InstalledApp, sure: boolean): Promise<{ ok: boolean; message: string }> {
    const started = await this.spawnDetachedSafe('explorer.exe', [`shell:AppsFolder\\${target.id}`]);
    if (!started) return { ok: false, message: `Windows could not open "${target.name}".` };
    return { ok: true, message: sure ? `Launched ${target.name}.` : `Launched "${target.name}", the closest installed app. Check that it is the one meant.` };
  }

  private async launchWindowsApp(appName: string): Promise<{ ok: boolean; message: string }> {
    const key = appName.toLowerCase().trim();
    const programFiles = process.env['ProgramFiles'] ?? 'C:\\Program Files';
    const programFilesX86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
    const localAppData = process.env['LOCALAPPDATA'] ?? '';
    const winApps = path.join(localAppData, 'Microsoft', 'WindowsApps');

    const paintPaths = [
      path.join(winApps, 'mspaint.exe'),
      'C:\\Windows\\System32\\mspaint.exe'
    ];
    const notepadPaths = [
      path.join(winApps, 'notepad.exe'),
      'C:\\Windows\\System32\\notepad.exe'
    ];
    const chromePaths = [
      path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')
    ];

    const candidateExes: Record<string, string[]> = {
      chrome: chromePaths,
      'google chrome': chromePaths,
      edge: [
        path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
      ],
      firefox: [
        path.join(programFiles, 'Mozilla Firefox', 'firefox.exe'),
        path.join(programFilesX86, 'Mozilla Firefox', 'firefox.exe')
      ],
      vscode: [
        path.join(localAppData, 'Programs', 'Microsoft VS Code', 'Code.exe'),
        path.join(programFiles, 'Microsoft VS Code', 'Code.exe')
      ],
      notepad: notepadPaths,
      calculator: ['C:\\Windows\\System32\\calc.exe'],
      calc: ['C:\\Windows\\System32\\calc.exe'],
      explorer: ['C:\\Windows\\explorer.exe'],
      paint: paintPaths,
      'ms paint': paintPaths,
      'microsoft paint': paintPaths,
      'ms-paint': paintPaths,
      mspaint: paintPaths,
      terminal: [path.join(winApps, 'wt.exe'), 'C:\\Windows\\System32\\cmd.exe']
    };

    if (key === 'settings' || key === 'windows settings') {
      await shell.openExternal('ms-settings:');
      return { ok: true, message: 'Opened Windows Settings.' };
    }

    const candidates = candidateExes[key];
    if (candidates) {
      for (const exePath of candidates) {
        if (fs.existsSync(exePath)) {
          const started = await this.spawnDetachedSafe(exePath);
          if (started) {
            return { ok: true, message: `Launched ${appName}.` };
          }
          // Windows 11 Store App Execution Aliases (like WindowsApps\mspaint.exe) require ShellExecuteW
          const shellErr = await shell.openPath(exePath);
          if (!shellErr) {
            return { ok: true, message: `Launched ${appName}.` };
          }
        }
      }
    }

    // Fallback: try launching via PATH, WindowsApps, or ShellExecuteW (never throws uncaught ENOENT)
    // The name of a known app is not always its file: Paint is mspaint.exe.
    const known = candidates && path.basename(candidates[0]);
    const fallbackExe = known ?? (key.endsWith('.exe') ? key : `${key}.exe`);
    const started =
      (await this.spawnDetachedSafe(path.join(winApps, fallbackExe))) ||
      (await this.spawnDetachedSafe(fallbackExe));
    if (started) {
      return { ok: true, message: `Launched ${appName}.` };
    }
    const openErr = await shell.openPath(fallbackExe);
    if (!openErr) {
      return { ok: true, message: `Launched ${appName}.` };
    }

    return {
      ok: false,
      message: `Could not find executable for "${appName}". Look at list_windows, or tell the user.`
    };
  }

  private toPhysicalBounds(display: DisplayMetrics): PhysicalDisplayBounds {
    const origin = screen.dipToScreenPoint({ x: display.boundsX, y: display.boundsY });
    const end = screen.dipToScreenPoint({
      x: display.boundsX + display.width,
      y: display.boundsY + display.height
    });
    return {
      x: origin.x,
      y: origin.y,
      width: Math.max(1, end.x - origin.x),
      height: Math.max(1, end.y - origin.y)
    };
  }

  private abortedResult(call: ToolCallRequest): ToolExecutionResult {
    return {
      callId: call.callId,
      name: call.name,
      ok: false,
      aborted: true,
      message: 'Action aborted by user interruption or takeover.'
    };
  }

  private summarizeAction(call: ToolCallRequest, aim?: Aim): string {
    if (call.name === 'click') {
      const label = asString(call.args.label);
      const name = aim?.name ?? '';
      // Show what the screen says, not only what the model calls it.
      return name && name !== label ? `Click "${name}" (${label || 'no label'})` : `Click "${label || 'target'}"`;
    }
    if (call.name === 'type_text') return `Type "${asString(call.args.text).slice(0, 80)}"`;
    if (call.name === 'press_hotkey') {
      const label = asString(call.args.label);
      const times = asNumber(call.args.repeat, 1);
      return `Press ${Array.isArray(call.args.keys) ? call.args.keys.join('+') : ''}${times > 1 ? ` ${times} times` : ''}${label ? ` (${label})` : ''}`;
    }
    return call.name;
  }

  private raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | null> {
    if (signal.aborted) return Promise.resolve(null);
    return new Promise<T | null>((resolve) => {
      const onAbort = () => resolve(null);
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (val) => {
          signal.removeEventListener('abort', onAbort);
          resolve(val);
        },
        () => {
          signal.removeEventListener('abort', onAbort);
          resolve(null);
        }
      );
    });
  }
}
