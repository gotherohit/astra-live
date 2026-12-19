import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { screen, shell } from 'electron';
import { computeBitmapDiff, isFrameChanged } from '../capture/diff';
import type { ScreenCaptureService } from '../capture/screen';
import { normalizedToLogical } from '../driver/coordinates';
import {
  findBestControlMatch,
  formatControlMapHints,
  snapshotActiveControls,
  type PhysicalDisplayBounds
} from '../driver/uia-win32';
import {
  focusWindowByTitle,
  getActiveWindowTitle,
  getWindowRectByHwnd,
  listOpenWindows
} from '../driver/windows-win32';
import type { MouseButton, Win32Driver } from '../driver/win32';
import type { OverlayBridge } from '../main/overlay-bridge';
import type {
  DisplayMetrics,
  NormalizedPoint,
  NormalizedRect,
  OrbState,
  WhiteboardAction
} from '../shared/types';
import { SafetyGuard } from './guard';
import type { VisualGrounder } from './grounder';
import type { ToolCallRequest, ToolExecutionResult } from './types';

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

function asNumber(val: unknown, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function asString(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

export interface ActionExecutorDeps {
  driver: Win32Driver;
  capture: ScreenCaptureService;
  overlay: OverlayBridge;
  guard: SafetyGuard;
  getReferenceBitmap: () => Uint8Array | null;
  setReferenceBitmap: (bitmap: Uint8Array, display?: DisplayMetrics) => void;
  getReferenceDisplay?: () => DisplayMetrics | null;
  getGrounder?: () => VisualGrounder | null;
  getCachedControls?: () => import('../driver/uia-win32').UiControl[] | null;
  onStateChange: (state: OrbState, statusText: string) => void;
}

export class ActionExecutor {
  private readonly deps: ActionExecutorDeps;
  private recentUrls = new Map<string, number>();

  constructor(deps: ActionExecutorDeps) {
    this.deps = deps;
  }

  async execute(
    call: ToolCallRequest,
    signal: AbortSignal
  ): Promise<ToolExecutionResult> {
    if (signal.aborted) {
      return this.abortedResult(call);
    }

    const { driver, capture, overlay, guard } = this.deps;

    try {
      // Non-input utility tools first
      if (call.name === 'show_caption') {
        const text = asString(call.args.text).slice(0, 120);
        if (text) {
          overlay.showCaption({ text, tone: 'info', ttlMs: 2800 });
        }
        return { callId: call.callId, name: call.name, ok: true, message: 'Caption displayed.' };
      }

      if (call.name === 'draw_on_overlay') {
        const action = asString(call.args.action, 'note') as WhiteboardAction;
        const display = capture.getDisplayMetrics();
        overlay.syncToDisplay(display);
        overlay.drawWhiteboard({
          id: `wb-${call.callId}`,
          action,
          x: typeof call.args.x === 'number' ? call.args.x : undefined,
          y: typeof call.args.y === 'number' ? call.args.y : undefined,
          toX: typeof call.args.to_x === 'number' ? call.args.to_x : undefined,
          toY: typeof call.args.to_y === 'number' ? call.args.to_y : undefined,
          width: typeof call.args.width === 'number' ? call.args.width : undefined,
          height: typeof call.args.height === 'number' ? call.args.height : undefined,
          title: typeof call.args.title === 'string' ? call.args.title : undefined,
          text: typeof call.args.text === 'string' ? call.args.text : undefined,
          nodes: Array.isArray(call.args.nodes) ? call.args.nodes.map(String) : undefined,
          color: typeof call.args.color === 'string' ? call.args.color : undefined,
          ttlMs: typeof call.args.ttl_ms === 'number' ? call.args.ttl_ms : 12000
        });
        return {
          callId: call.callId,
          name: call.name,
          ok: true,
          message:
            action === 'clear'
              ? 'Cleared overlay whiteboard.'
              : `Drew ${action} on the transparent desktop whiteboard.`
        };
      }

      if (call.name === 'stop_session') {
        const reason = asString(call.args.reason, 'Session ended by user');
        overlay.showCaption({ text: 'Astra Live stopped', tone: 'info', ttlMs: 2000 });
        return {
          callId: call.callId,
          name: call.name,
          ok: true,
          message: reason,
          stopSession: true
        };
      }

      if (call.name === 'run_steps') {
        const rawSteps = Array.isArray(call.args.steps) ? call.args.steps.slice(0, 4) : [];
        if (rawSteps.length === 0) {
          return { callId: call.callId, name: call.name, ok: false, message: 'No steps provided.' };
        }
        const summaries: string[] = [];
        let lastResult: ToolExecutionResult | null = null;
        for (let i = 0; i < rawSteps.length; i++) {
          if (signal.aborted) return this.abortedResult(call);
          let stepObj: { tool?: string; args?: Record<string, unknown> } | null = null;
          if (typeof rawSteps[i] === 'string') {
            try {
              stepObj = JSON.parse(rawSteps[i] as string) as { tool?: string; args?: Record<string, unknown> };
            } catch {
              stepObj = null;
            }
          } else if (rawSteps[i] && typeof rawSteps[i] === 'object') {
            stepObj = rawSteps[i] as { tool?: string; args?: Record<string, unknown> };
          }
          if (!stepObj?.tool || stepObj.tool === 'run_steps') continue;
          const subRes = await this.execute(
            {
              callId: `${call.callId}-s${i}`,
              name: stepObj.tool,
              args: stepObj.args ?? {}
            },
            signal
          );
          lastResult = subRes;
          summaries.push(`${stepObj.tool}: ${subRes.ok ? 'ok' : subRes.message}`);
          if (!subRes.ok || subRes.aborted || subRes.needsReviewDenied) {
            return {
              ...subRes,
              callId: call.callId,
              name: call.name,
              message: `Batch stopped at step ${i + 1}: ${summaries.join(' | ')}`
            };
          }
        }
        return {
          callId: call.callId,
          name: call.name,
          ok: true,
          postFrame: lastResult?.postFrame,
          screenChanged: lastResult?.screenChanged,
          message: `Completed ${summaries.length} steps: ${summaries.join(' | ')}. ${lastResult?.message ?? ''}`
        };
      }

      if (call.name === 'list_windows') {
        const active = getActiveWindowTitle();
        const wins = listOpenWindows(20).map((w) => {
          const mon = capture.getMonitorNumberForRect(w.rect);
          return `[Monitor ${mon}] "${w.title}"`;
        });
        return {
          callId: call.callId,
          name: call.name,
          ok: true,
          message: `Active window: "${active || 'none'}". Open windows: ${wins.join(', ') || 'none'}.`
        };
      }

      if (call.name === 'switch_monitor') {
        const requested = typeof call.args.monitor === 'number' ? call.args.monitor : undefined;
        const switched = capture.switchMonitor(requested);
        const post = await capture.captureNow();
        this.deps.setReferenceBitmap(post.bitmap, post.frame.display);
        overlay.syncToDisplay(post.frame.display);
        overlay.showCaption({
          text: `Viewing Monitor ${switched.index} of ${switched.total}`,
          tone: 'info',
          ttlMs: 1800
        });
        const onThisMonitor = listOpenWindows(20)
          .filter((w) => capture.getMonitorNumberForRect(w.rect) === switched.index)
          .map((w) => `"${w.title}"`);
        const uiaHints = this.snapshotHintsFor(post.frame.display);
        return {
          callId: call.callId,
          name: call.name,
          ok: true,
          postFrame: post.frame,
          message: `Switched to Monitor ${switched.index} of ${switched.total}. Windows on Monitor ${switched.index}: ${onThisMonitor.join(', ') || 'none'}.${uiaHints}`
        };
      }

      if (call.name === 'list_controls') {
        const display = capture.getDisplayMetrics();
        const controls = snapshotActiveControls(this.toPhysicalBounds(display));
        const hints = formatControlMapHints(controls);
        return {
          callId: call.callId,
          name: call.name,
          ok: true,
          message:
            hints ||
            `No UI Automation controls exposed by active window "${getActiveWindowTitle()}". Use visual click coordinates.`
        };
      }

      if (call.name === 'focus_window') {
        const query = asString(call.args.query).trim();
        const focused = focusWindowByTitle(query);
        if (!focused) {
          const wins = listOpenWindows(15).map((w) => w.title);
          return {
            callId: call.callId,
            name: call.name,
            ok: false,
            message: `No open window matched "${query}". Open windows: ${wins.join(', ') || 'none'}. Try open_app instead.`
          };
        }
        const focusedRect = getWindowRectByHwnd(focused.hwnd);
        capture.lockToWindowRect(focusedRect);
        overlay.showCaption({ text: `Switched to ${focused.title}`, tone: 'acting', ttlMs: 1800 });
        await sleep(320, signal);
        const post = await capture.captureNow();
        this.deps.setReferenceBitmap(post.bitmap, post.frame.display);
        overlay.syncToDisplay(post.frame.display);
        const uiaHints = this.snapshotHintsFor(post.frame.display, focused.hwnd);
        return {
          callId: call.callId,
          name: call.name,
          ok: true,
          postFrame: post.frame,
          message: `Focused window "${focused.title}". Active window is now "${getActiveWindowTitle()}".${uiaHints}`
        };
      }

      if (call.name === 'open_url') {
        let url = asString(call.args.url).trim();
        if (!url) {
          return { callId: call.callId, name: call.name, ok: false, message: 'URL cannot be empty.' };
        }
        if (!/^https?:\/\//i.test(url)) {
          url = `https://${url}`;
        }

        // Prevent duplicate-tab loops when the same URL/site was just opened
        const normUrl = url.replace(/\/+$/, '').toLowerCase();
        const now = Date.now();
        const lastOpenedAt = this.recentUrls.get(normUrl);
        if (lastOpenedAt && now - lastOpenedAt < 15000) {
          const post = await capture.captureNow();
          this.deps.setReferenceBitmap(post.bitmap, post.frame.display);
          return {
            callId: call.callId,
            name: call.name,
            ok: false,
            postFrame: post.frame,
            message: `${url} was already opened just now. Do NOT call open_url again — inspect the current screenshot and use click/type_text/scroll on the already-open page.`
          };
        }
        this.recentUrls.set(normUrl, now);

        this.deps.onStateChange('acting', `Opening ${url}`);
        overlay.showCaption({ text: `Opening ${url}`, tone: 'acting', ttlMs: 2200 });
        await shell.openExternal(url);
        await sleep(850, signal);

        // Explicitly focus the browser window and lock capture to its monitor
        // (on Windows, shell.openExternal often opens a tab on Monitor 2 without stealing focus).
        let hostHint = '';
        try {
          hostHint = new URL(url).hostname.replace(/^www\./, '').split('.')[0] ?? '';
        } catch {
          hostHint = '';
        }
        const browserWin =
          (hostHint ? focusWindowByTitle(hostHint) : null) ??
          focusWindowByTitle('Chrome') ??
          focusWindowByTitle('Edge') ??
          focusWindowByTitle('Firefox');
        if (browserWin) {
          capture.lockToWindowRect(getWindowRectByHwnd(browserWin.hwnd));
          await sleep(220, signal);
        }

        const post = await capture.captureNow();
        this.deps.setReferenceBitmap(post.bitmap, post.frame.display);
        overlay.syncToDisplay(post.frame.display);
        const uiaHints = this.snapshotHintsFor(post.frame.display, browserWin?.hwnd);
        const monNum = browserWin
          ? capture.getMonitorNumberForRect(getWindowRectByHwnd(browserWin.hwnd) ?? undefined)
          : 1;
        return {
          callId: call.callId,
          name: call.name,
          ok: true,
          postFrame: post.frame,
          message: `Opened ${url} on Monitor ${monNum}. Active window is now "${getActiveWindowTitle()}". Do not call open_url again for this site; interact with the open page.${uiaHints}`
        };
      }

      if (call.name === 'open_app') {
        const appName = asString(call.args.app_name).trim();
        if (!appName) {
          return { callId: call.callId, name: call.name, ok: false, message: 'app_name cannot be empty.' };
        }
        this.deps.onStateChange('acting', `Opening ${appName}`);
        // First check if a matching window is already open
        const existing = focusWindowByTitle(appName);
        if (existing) {
          capture.lockToWindowRect(getWindowRectByHwnd(existing.hwnd));
          overlay.showCaption({ text: `Focused ${existing.title}`, tone: 'acting', ttlMs: 1800 });
          await sleep(350, signal);
          const post = await capture.captureNow();
          this.deps.setReferenceBitmap(post.bitmap, post.frame.display);
          overlay.syncToDisplay(post.frame.display);
          const uiaHints = this.snapshotHintsFor(post.frame.display, existing.hwnd);
          return {
            callId: call.callId,
            name: call.name,
            ok: true,
            postFrame: post.frame,
            message: `Focused existing window "${existing.title}". Active window is now "${getActiveWindowTitle()}".${uiaHints}`
          };
        }

        const launched = await this.launchWindowsApp(appName);
        if (!launched.ok) {
          return {
            callId: call.callId,
            name: call.name,
            ok: false,
            message: launched.message
          };
        }
        overlay.showCaption({ text: `Opened ${appName}`, tone: 'acting', ttlMs: 2000 });
        await sleep(950, signal);
        // Bring the newly launched window cleanly to the foreground and lock capture to its monitor
        const newlyFocused = focusWindowByTitle(appName);
        if (newlyFocused) {
          capture.lockToWindowRect(getWindowRectByHwnd(newlyFocused.hwnd));
        }
        const post = await capture.captureNow();
        this.deps.setReferenceBitmap(post.bitmap, post.frame.display);
        overlay.syncToDisplay(post.frame.display);
        const uiaHints = this.snapshotHintsFor(post.frame.display, newlyFocused?.hwnd);
        return {
          callId: call.callId,
          name: call.name,
          ok: true,
          postFrame: post.frame,
          message: `${launched.message} Active window is now "${getActiveWindowTitle()}".${uiaHints}`
        };
      }

      if (call.name === 'wait') {
        const ms = Math.max(100, Math.min(5000, asNumber(call.args.ms, 500)));
        await sleep(ms, signal);
        const post = await capture.captureNow();
        this.deps.setReferenceBitmap(post.bitmap);
        return {
          callId: call.callId,
          name: call.name,
          ok: true,
          message: `Waited ${ms}ms.`,
          postFrame: post.frame
        };
      }

      if (call.name === 'ask_user') {
        const title = asString(call.args.title, 'Astra Live');
        const message = asString(call.args.message, 'Please clarify how to proceed.');
        this.deps.onStateChange('waiting_approval', 'Waiting for your input…');
        overlay.syncToDisplay(capture.getDisplayMetrics());
        const reply = await this.raceWithAbort(
          overlay.requestClarification({ id: call.callId, title, message }),
          signal
        );
        if (!reply) return this.abortedResult(call);
        return {
          callId: call.callId,
          name: call.name,
          ok: true,
          message: reply.text ? `User replied: ${reply.text}` : 'User dismissed the prompt.'
        };
      }

      // Safety Guard: check if human review is required
      const assessment = guard.assessAction(call);
      if (assessment.needsReview) {
        this.deps.onStateChange('waiting_approval', `Review: ${assessment.reason}`);
        overlay.syncToDisplay(capture.getDisplayMetrics());
        const targetPoint =
          call.name === 'click'
            ? { x: asNumber(call.args.x), y: asNumber(call.args.y) }
            : undefined;
        const targetRect: NormalizedRect | undefined = targetPoint
          ? {
              x: Math.max(0, targetPoint.x - 45),
              y: Math.max(0, targetPoint.y - 28),
              width: 90,
              height: 56
            }
          : undefined;

        const approval = await this.raceWithAbort(
          overlay.requestApproval({
            id: call.callId,
            title: `Approve ${call.name}?`,
            description: assessment.reason,
            actionSummary: this.summarizeAction(call),
            targetPoint,
            targetRect
          }),
          signal
        );

        if (!approval) {
          overlay.clear();
          return this.abortedResult(call);
        }

        if (!approval.approved) {
          overlay.showCaption({ text: 'Action denied by user', tone: 'warning', ttlMs: 2200 });
          return {
            callId: call.callId,
            name: call.name,
            ok: false,
            needsReviewDenied: true,
            message: 'User denied this action. Do not retry it unless they ask.'
          };
        }
      }

      if (signal.aborted) return this.abortedResult(call);

      this.deps.onStateChange('acting', this.summarizeAction(call));

      // Capture pre-action frame & check for target shift before pointer actions
      const pre = await capture.captureNow();
      if (call.name === 'click' || call.name === 'drag') {
        const shift = guard.checkTargetShifted(this.deps.getReferenceBitmap(), pre.bitmap);
        if (shift.shifted) {
          this.deps.setReferenceBitmap(pre.bitmap);
          overlay.showCaption({
            text: 'Screen changed before click — re-checking target',
            tone: 'warning',
            ttlMs: 2000
          });
          return {
            callId: call.callId,
            name: call.name,
            ok: false,
            targetShifted: true,
            diffScore: shift.diffScore,
            postFrame: pre.frame,
            message:
              'Aborted: screen changed significantly before clicking. Inspect the fresh screenshot and re-verify coordinates.'
          };
        }
      }

      // Lock pointer coordinates to the exact display of the screenshot the model reasoned over
      const display = this.deps.getReferenceDisplay?.() ?? pre.frame.display;
      overlay.syncToDisplay(display);

      const toPhysicalPoint = (pt: NormalizedPoint): { x: number; y: number } => {
        const dip = normalizedToLogical(pt, display);
        return screen.dipToScreenPoint(dip);
      };

      // Execute the Win32 action
      if (call.name === 'click') {
        const elementId =
          typeof call.args.element_id === 'number' && Number.isInteger(call.args.element_id)
            ? call.args.element_id
            : null;
        const rawPt: NormalizedPoint = {
          x: asNumber(call.args.x),
          y: asNumber(call.args.y)
        };
        const label = asString(call.args.label, 'target');
        const button = (asString(call.args.button, 'left') as MouseButton) || 'left';
        const doubleClick = call.args.double_click === true;

        // If the model tries to click a Windows taskbar icon to open/focus a known app,
        // redirect straight to native `open_app` (100% accurate, never hits adjacent icons like Outlook).
        const taskbarAppMatch =
          (rawPt.y >= 935 || /taskbar|pinned/i.test(label))
            ? /\b(chrome|edge|notepad|paint|mspaint|calculator|explorer|vscode|visual studio code|spotify|terminal|powershell|outlook)\b/i.exec(
                label
              )
            : null;
        if (taskbarAppMatch) {
          console.log(`[Executor] Redirecting taskbar click ("${label}") -> open_app("${taskbarAppMatch[1]}")`);
          return this.execute(
            { callId: call.callId, name: 'open_app', args: { app_name: taskbarAppMatch[1] } },
            signal
          );
        }

        // 1. Deterministic 1-based element_id lookup (0ms, 0px error) or local UIA label match
        let pt: NormalizedPoint = rawPt;
        let highlightRect: NormalizedRect = {
          x: Math.max(0, rawPt.x - 36),
          y: Math.max(0, rawPt.y - 22),
          width: 72,
          height: 44
        };

        let groundedLocally = false;
        const cached = this.deps.getCachedControls?.() ?? null;
        const liveControls =
          cached && cached.length > 0
            ? cached
            : snapshotActiveControls(this.toPhysicalBounds(display));

        if (elementId !== null) {
          const byId = liveControls.find((c) => c.id === elementId);
          if (byId) {
            // Guard against off-by-one LLM element_id mistakes (e.g. clicking "Outlook" when label is "Chrome")
            const labelTokens =
              label && label !== 'target'
                ? label
                    .toLowerCase()
                    .split(/[^a-z0-9]+/)
                    .filter((t) => t.length >= 3)
                : [];
            const nameLower = byId.name.toLowerCase();
            const hasOverlap =
              labelTokens.length === 0 || labelTokens.some((t) => nameLower.includes(t));

            if (!hasOverlap) {
              const corrected = findBestControlMatch(liveControls, label, rawPt);
              if (corrected && corrected.id !== byId.id) {
                pt = { x: corrected.x, y: corrected.y };
                highlightRect = corrected.rect;
                groundedLocally = true;
                console.log(
                  `[UIA] Corrected mismatched element_id=#${elementId} ("${byId.name}") -> #${corrected.id} ("${corrected.name}") for label "${label}"`
                );
              } else {
                // Never blindly click a completely different control (e.g. "Outlook pinned" when label is "Chrome")!
                console.log(
                  `[UIA] Blocked mismatched click: element_id=#${elementId} is "${byId.name}", not "${label}"`
                );
                return {
                  callId: call.callId,
                  name: call.name,
                  ok: false,
                  message: `Blocked wrong click: element_id #${elementId} is "${byId.name}", not "${label}". If you want to open or switch to an app, call open_app or focus_window instead of clicking taskbar icons.`
                };
              }
            }

            if (!groundedLocally) {
              pt = { x: byId.x, y: byId.y };
              highlightRect = byId.rect;
              groundedLocally = true;
              console.log(
                `[UIA] element_id=#${elementId} -> [${byId.role}] "${byId.name}" at (${pt.x}, ${pt.y})`
              );
            }
          }
        }

        if (!groundedLocally && label && label !== 'target') {
          const matched = findBestControlMatch(liveControls, label, rawPt);
          if (matched) {
            pt = { x: matched.x, y: matched.y };
            highlightRect = matched.rect;
            groundedLocally = true;
            console.log(
              `[UIA] Matched "${label}" -> #${matched.id} [${matched.role}] "${matched.name}" at (${pt.x}, ${pt.y})`
            );
          }
        }

        // 2. Fallback to Gemini 2.5 Flash bounding-box grounder only if not in UIA tree
        if (!groundedLocally) {
          const grounder = this.deps.getGrounder?.() ?? null;
          if (grounder && label && label !== 'target') {
            const grounded = await grounder.locateElement(pre.frame, label, rawPt, signal);
            if (signal.aborted) return this.abortedResult(call);
            if (grounded) {
              pt = grounded.point;
              highlightRect = grounded.rect;
            }
          }
        }

        overlay.setAiCursor({
          visible: true,
          point: pt,
          label: doubleClick ? `2× ${label}` : label,
          state: 'clicking'
        });
        overlay.showHighlightBox({
          id: `act-${call.callId}`,
          rect: highlightRect,
          label,
          color: '#67E8F9',
          ttlMs: 1400
        });
        overlay.showClickRipple({
          id: `rip-${call.callId}`,
          point: pt,
          label: doubleClick ? `2× ${label}` : label,
          color: '#A78BFA',
          ttlMs: 1100
        });

        if (signal.aborted) {
          overlay.setAiCursor({ visible: false });
          return this.abortedResult(call);
        }
        const phys = toPhysicalPoint(pt);
        if (doubleClick) {
          await driver.doubleClickPhysical(phys.x, phys.y);
        } else {
          await driver.clickPhysical(phys.x, phys.y, button);
        }
        setTimeout(() => overlay.setAiCursor({ visible: false }), 900);
      } else if (call.name === 'type_text') {
        const text = asString(call.args.text);
        const submit = call.args.submit === true;
        const label = asString(call.args.label, 'Typing text');
        overlay.showCaption({ text: label, tone: 'acting', ttlMs: 1600 });
        if (signal.aborted) return this.abortedResult(call);
        await driver.typeText(text);
        if (submit && !signal.aborted) {
          await driver.hotkey(['enter']);
        }
      } else if (call.name === 'press_hotkey') {
        const keys = Array.isArray(call.args.keys)
          ? call.args.keys.map((k) => String(k))
          : [];
        const label = asString(call.args.label, keys.join('+'));
        overlay.showCaption({ text: `Hotkey: ${label}`, tone: 'acting', ttlMs: 1500 });
        if (signal.aborted) return this.abortedResult(call);
        await driver.hotkey(keys);
      } else if (call.name === 'scroll') {
        const pt: NormalizedPoint = {
          x: asNumber(call.args.x, 500),
          y: asNumber(call.args.y, 500)
        };
        const deltaY = asNumber(call.args.delta_y, 3);
        const deltaX = asNumber(call.args.delta_x, 0);
        if (signal.aborted) return this.abortedResult(call);
        const phys = toPhysicalPoint(pt);
        await driver.scrollPhysical(phys.x, phys.y, deltaY, deltaX);
      } else if (call.name === 'drag') {
        const from: NormalizedPoint = {
          x: asNumber(call.args.from_x),
          y: asNumber(call.args.from_y)
        };
        const to: NormalizedPoint = {
          x: asNumber(call.args.to_x),
          y: asNumber(call.args.to_y)
        };
        if (signal.aborted) return this.abortedResult(call);
        const p1 = toPhysicalPoint(from);
        const p2 = toPhysicalPoint(to);
        await driver.dragPhysical(p1.x, p1.y, p2.x, p2.y);
      } else {
        return {
          callId: call.callId,
          name: call.name,
          ok: false,
          message: `Unknown tool: ${call.name}`
        };
      }

      // Post-action screen-diff verification
      await sleep(180, signal);
      const post = await capture.captureNow();
      this.deps.setReferenceBitmap(post.bitmap, post.frame.display);

      const diffScore = computeBitmapDiff(pre.bitmap, post.bitmap);
      const screenChanged = isFrameChanged(diffScore);
      const sig = this.actionSignature(call);
      const loopCheck = guard.recordActionOutcome(sig, screenChanged);

      if (loopCheck.retryLoopDetected) {
        overlay.showCaption({
          text: 'No visual change after repeated attempts — stopping loop',
          tone: 'warning',
          ttlMs: 2600
        });
        return {
          callId: call.callId,
          name: call.name,
          ok: false,
          screenChanged: false,
          retryLoopDetected: true,
          diffScore,
          postFrame: post.frame,
          message:
            'Stopped blind retry loop: the same action produced no visible screen change 3 times in a row. Try a different approach or ask the user.'
        };
      }

      const activeWin = getActiveWindowTitle();
      const postHints = this.snapshotHintsFor(post.frame.display);
      return {
        callId: call.callId,
        name: call.name,
        ok: true,
        screenChanged,
        diffScore,
        postFrame: post.frame,
        message: screenChanged
          ? `Executed ${call.name} (screen updated, diff=${diffScore.toFixed(4)}). Active window: "${activeWin}".${postHints}`
          : `Executed ${call.name}, but screen did not visibly change (diff=${diffScore.toFixed(4)}). Active window: "${activeWin}".${postHints}`
      };
    } catch (err) {
      if (signal.aborted) {
        return this.abortedResult(call);
      }
      const msg = err instanceof Error ? err.message : String(err);
      return {
        callId: call.callId,
        name: call.name,
        ok: false,
        message: `Action error: ${msg}`
      };
    }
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
    const fallbackExe = key.endsWith('.exe') ? key : `${key}.exe`;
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
      message: `Could not find executable for "${appName}". Try list_windows or open_url instead.`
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

  private snapshotHintsFor(display: DisplayMetrics, hwnd?: number): string {
    const controls = snapshotActiveControls(this.toPhysicalBounds(display), hwnd ? { hwnd } : undefined);
    const hints = formatControlMapHints(controls, 40);
    return hints ? ` ${hints}` : '';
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

  private summarizeAction(call: ToolCallRequest): string {
    if (call.name === 'click') {
      const label = asString(call.args.label, 'target');
      return `Click "${label}" (${asNumber(call.args.x)}, ${asNumber(call.args.y)})`;
    }
    if (call.name === 'type_text') {
      const preview = asString(call.args.text).slice(0, 40);
      return `Type "${preview}"`;
    }
    if (call.name === 'press_hotkey') {
      const keys = Array.isArray(call.args.keys) ? call.args.keys.join('+') : '';
      return `Press ${keys}`;
    }
    if (call.name === 'scroll') {
      return `Scroll (${asNumber(call.args.delta_y)})`;
    }
    if (call.name === 'drag') {
      return `Drag (${asNumber(call.args.from_x)},${asNumber(call.args.from_y)}) → (${asNumber(call.args.to_x)},${asNumber(call.args.to_y)})`;
    }
    return call.name;
  }

  private actionSignature(call: ToolCallRequest): string {
    if (call.name === 'click') {
      const bx = Math.round(asNumber(call.args.x) / 15);
      const by = Math.round(asNumber(call.args.y) / 15);
      return `click:${bx}:${by}`;
    }
    return `${call.name}:${JSON.stringify(call.args)}`;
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
