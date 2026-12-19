import { distancePx } from './coordinates';
import type { PhysicalPoint } from './win32';

export type TakeoverReason = 'escape' | 'mouse';

export interface TakeoverProbe {
  getCursorPos(): PhysicalPoint;
  isEscapePressed(): boolean;
  getLastProgrammaticPos(): PhysicalPoint | null;
  getLastProgrammaticActionAt(): number;
  getLastProgrammaticEscAt?: () => number;
  now?: () => number;
}

export interface TakeoverOptions {
  /** Polling interval in ms while armed. Default 50ms. */
  pollIntervalMs?: number;
  /** Mouse movement threshold in physical pixels to count as deliberate takeover. Default 85px. */
  mouseThresholdPx?: number;
  /** Grace window after a programmatic action to ignore cursor jitter. Default 350ms. */
  graceWindowMs?: number;
  /** Grace window after Astra itself presses Esc (e.g. closing a popup). Default 500ms. */
  escGraceWindowMs?: number;
}

/**
 * Monitors for deliberate user mouse movement or Escape key presses
 * while Astra Live is actively automating, enabling instant human takeover
 * without globally swallowing Esc from other Windows apps.
 */
export class TakeoverMonitor {
  private readonly probe: TakeoverProbe;
  private readonly pollIntervalMs: number;
  private readonly mouseThresholdPx: number;
  private readonly graceWindowMs: number;
  private readonly escGraceWindowMs: number;
  private timer: NodeJS.Timeout | null = null;
  private armed = false;
  private armedAt = 0;
  private baselinePos: PhysicalPoint | null = null;
  private onTakeover: ((reason: TakeoverReason) => void) | null = null;

  constructor(probe: TakeoverProbe, options: TakeoverOptions = {}) {
    this.probe = probe;
    this.pollIntervalMs = options.pollIntervalMs ?? 50;
    this.mouseThresholdPx = options.mouseThresholdPx ?? 85;
    this.graceWindowMs = options.graceWindowMs ?? 350;
    this.escGraceWindowMs = options.escGraceWindowMs ?? 500;
  }

  isArmed(): boolean {
    return this.armed;
  }

  arm(onTakeover: (reason: TakeoverReason) => void): void {
    this.disarm();
    this.armed = true;
    this.armedAt = (this.probe.now ?? Date.now)();
    this.onTakeover = onTakeover;
    try {
      this.baselinePos = this.probe.getCursorPos();
    } catch {
      this.baselinePos = null;
    }
    this.timer = setInterval(() => {
      this.checkOnce();
    }, this.pollIntervalMs);
  }

  disarm(): void {
    this.armed = false;
    this.armedAt = 0;
    this.onTakeover = null;
    this.baselinePos = null;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Performs a single takeover check. Exposed for deterministic unit testing. */
  checkOnce(): TakeoverReason | null {
    if (!this.armed) return null;

    const now = (this.probe.now ?? Date.now)();
    const lastEscAt = this.probe.getLastProgrammaticEscAt?.() ?? 0;

    if (this.probe.isEscapePressed() && now - lastEscAt >= this.escGraceWindowMs) {
      this.trigger('escape');
      return 'escape';
    }

    const lastActionAt = this.probe.getLastProgrammaticActionAt();
    // Only use lastProgrammaticPos if Astra actually moved the cursor DURING this armed session.
    // Never compare against a stale cursor position from a previous task!
    const hasMovedThisSession = lastActionAt >= this.armedAt && this.probe.getLastProgrammaticPos() !== null;
    const expectedPos = hasMovedThisSession ? this.probe.getLastProgrammaticPos() : this.baselinePos;
    const referenceTime = hasMovedThisSession ? lastActionAt : this.armedAt;

    if (expectedPos && now - referenceTime >= this.graceWindowMs) {
      const currentPos = this.probe.getCursorPos();
      const moved = distancePx(currentPos, expectedPos);
      if (moved >= this.mouseThresholdPx) {
        this.trigger('mouse');
        return 'mouse';
      }
    }

    return null;
  }

  private trigger(reason: TakeoverReason): void {
    const callback = this.onTakeover;
    this.disarm();
    if (callback) {
      callback(reason);
    }
  }
}
