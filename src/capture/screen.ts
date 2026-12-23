import { desktopCapturer, screen, type Display } from 'electron';
import { getActiveWindowRect } from '../driver/windows-win32';
import { SIGNATURE_WIDTH, type SettleOptions } from '../shared/eye-protocol';
import type { CaptureStats, DisplayMetrics, NormalizedRect, ScreenFrame } from '../shared/types';
import { computeBitmapDiff, DEFAULT_FRAME_DIFF_THRESHOLD, isFrameChanged } from './diff';
import { LiveEye, sourceForDisplay } from './live-eye';

/** The live stream is closed after this long without anyone needing it. */
const LIVE_IDLE_MS = 3 * 60 * 1000;
/** Without a live stream there is nothing to watch, so wait this long instead. */
const BLIND_SETTLE_MS = 220;

export interface ScreenCaptureOptions {
  /** Capture cadence in ms. Default 1000ms (1 fps). */
  intervalMs?: number;
  /** Maximum picture width in pixels. Aspect ratio is preserved. Default 1280. */
  maxWidth?: number;
  /** JPEG compression quality 1..100. Default 75. */
  jpegQuality?: number;
  /** Minimum diff score [0..1] required to emit a streamed frame. */
  diffThreshold?: number;
}

export interface Capture {
  frame: ScreenFrame;
  /** Small RGBA copy (SIGNATURE_WIDTH wide), only for comparing pictures. */
  bitmap: Uint8Array;
  displayId: number;
  /** Pictures from different sources differ slightly even when nothing changed. */
  live: boolean;
}

export type FrameListener = (frame: ScreenFrame, bitmap: Uint8Array, live: boolean) => void;
export type StatsListener = (stats: CaptureStats) => void;

export class ScreenCaptureService {
  private readonly intervalMs: number;
  private readonly maxWidth: number;
  private readonly jpegQuality: number;
  private readonly diffThreshold: number;

  private readonly eye = new LiveEye();
  private liveTimer: NodeJS.Timeout | null = null;
  private timer: NodeJS.Timeout | null = null;
  private inFlight = false;
  private lastBitmap: Uint8Array | null = null;
  private lastFrame: ScreenFrame | null = null;
  private lastDisplayId: number | null = null;
  private lockedDisplayId: number | null = null;
  private frameListeners = new Set<FrameListener>();
  private statsListeners = new Set<StatsListener>();

  private stats: CaptureStats = {
    active: false,
    framesCaptured: 0,
    framesSkipped: 0,
    lastFrameAt: null,
    lastDiffScore: 0,
    displayWidth: 0,
    displayHeight: 0,
    scaleFactor: 1
  };

  constructor(options: ScreenCaptureOptions = {}) {
    this.intervalMs = options.intervalMs ?? 1000;
    this.maxWidth = options.maxWidth ?? 1280;
    this.jpegQuality = options.jpegQuality ?? 72;
    this.diffThreshold = options.diffThreshold ?? DEFAULT_FRAME_DIFF_THRESHOLD;
  }

  /**
   * Explicitly locks capture to a specific monitor (e.g. after switching monitors
   * or opening a browser on Monitor 2). Pass null to resume auto-following focus.
   */
  setLockedDisplayId(displayId: number | null): void {
    this.lockedDisplayId = displayId;
    if (displayId !== null) {
      this.lastDisplayId = displayId;
    }
  }

  /**
   * Locks capture to whichever monitor contains the given physical Win32 window rect.
   */
  lockToWindowRect(rect: { left: number; top: number; right: number; bottom: number } | null): Display | null {
    if (!rect) return null;
    const cx = Math.round((rect.left + rect.right) / 2);
    const cy = Math.round((rect.top + rect.bottom) / 2);
    try {
      const dip = screen.screenToDipPoint({ x: cx, y: cy });
      const display = screen.getDisplayNearestPoint(dip);
      this.lockedDisplayId = display.id;
      this.lastDisplayId = display.id;
      return display;
    } catch {
      return null;
    }
  }

  /**
   * Switches to another connected monitor (1-based index, or cycles to the other screen).
   */
  switchMonitor(monitorNumber?: number): { display: Display; index: number; total: number } {
    const all = screen.getAllDisplays();
    if (all.length <= 1) {
      const only = all[0] ?? screen.getPrimaryDisplay();
      this.setLockedDisplayId(only.id);
      return { display: only, index: 1, total: 1 };
    }

    let nextIdx: number;
    if (typeof monitorNumber === 'number' && monitorNumber >= 1 && monitorNumber <= all.length) {
      nextIdx = Math.floor(monitorNumber) - 1;
    } else {
      const current = this.getTargetDisplay();
      const currIdx = all.findIndex((d) => d.id === current.id);
      nextIdx = (currIdx + 1) % all.length;
    }

    const chosen = all[nextIdx];
    this.setLockedDisplayId(chosen.id);
    this.lastBitmap = null; // force fresh frame emit
    return { display: chosen, index: nextIdx + 1, total: all.length };
  }

  getMonitorNumberForRect(rect?: { left: number; top: number; right: number; bottom: number }): number {
    if (!rect) return 1;
    const all = screen.getAllDisplays();
    const cx = Math.round((rect.left + rect.right) / 2);
    const cy = Math.round((rect.top + rect.bottom) / 2);
    try {
      const dip = screen.screenToDipPoint({ x: cx, y: cy });
      const d = screen.getDisplayNearestPoint(dip);
      const idx = all.findIndex((x) => x.id === d.id);
      return idx >= 0 ? idx + 1 : 1;
    } catch {
      return 1;
    }
  }

  /**
   * Resolves the monitor to capture: honors explicit lock first, then follows
   * the currently focused desktop window, then falls back to last active or primary.
   */
  getTargetDisplay(): Display {
    if (this.lockedDisplayId !== null) {
      const locked = screen.getAllDisplays().find((d) => d.id === this.lockedDisplayId);
      if (locked) return locked;
      this.lockedDisplayId = null;
    }

    const rect = getActiveWindowRect();
    if (rect) {
      const cx = Math.round((rect.left + rect.right) / 2);
      const cy = Math.round((rect.top + rect.bottom) / 2);
      try {
        const dip = screen.screenToDipPoint({ x: cx, y: cy });
        const display = screen.getDisplayNearestPoint(dip);
        this.lastDisplayId = display.id;
        return display;
      } catch {
        // fall through
      }
    }

    if (this.lastDisplayId !== null) {
      const found = screen.getAllDisplays().find((d) => d.id === this.lastDisplayId);
      if (found) return found;
    }

    const primary = screen.getPrimaryDisplay();
    this.lastDisplayId = primary.id;
    return primary;
  }

  getDisplayMetrics(): DisplayMetrics {
    const target = this.getTargetDisplay();
    return {
      boundsX: target.bounds.x,
      boundsY: target.bounds.y,
      width: target.bounds.width,
      height: target.bounds.height,
      scaleFactor: target.scaleFactor
    };
  }

  getStats(): CaptureStats {
    const display = this.getDisplayMetrics();
    return {
      ...this.stats,
      displayWidth: display.width,
      displayHeight: display.height,
      scaleFactor: display.scaleFactor
    };
  }

  getLastFrame(): ScreenFrame | null {
    return this.lastFrame;
  }

  onFrame(listener: FrameListener): () => void {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  onStats(listener: StatsListener): () => void {
    this.statsListeners.add(listener);
    return () => this.statsListeners.delete(listener);
  }

  start(): void {
    if (this.timer) return;
    this.stats.active = true;
    this.emitStats();
    // Capture immediately on start, then every intervalMs
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.stats.active = false;
    this.emitStats();
  }

  /** Opens the live stream ahead of time: call it as soon as a request may be coming. */
  wake(): void {
    if (this.liveTimer) clearTimeout(this.liveTimer);
    this.liveTimer = setTimeout(() => this.sleep(), LIVE_IDLE_MS);
    void this.eye.open(this.getTargetDisplay());
  }

  /** Stops the live stream. */
  sleep(): void {
    if (this.liveTimer) clearTimeout(this.liveTimer);
    this.liveTimer = null;
    this.eye.close();
  }

  /** True when `settle` can see changes on the target display. */
  isLive(): boolean {
    return this.eye.isOpenFor(this.getTargetDisplay());
  }

  /** Call right before an action whose effect `settle` should wait for. */
  async mark(): Promise<void> {
    if (this.eye.isOpenFor(this.getTargetDisplay())) await this.eye.mark().catch(() => {});
  }

  /** Waits for the screen to react and come to rest. False: no change was seen. */
  async settle(options: SettleOptions): Promise<boolean> {
    if (this.eye.isOpenFor(this.getTargetDisplay())) {
      try {
        return (await this.eye.settle(options)).changed;
      } catch {
        return false;
      }
    }
    await new Promise((r) => setTimeout(r, Math.min(options.maxMs, BLIND_SETTLE_MS)));
    return false;
  }

  /** A fresh picture of the target display. */
  async captureNow(): Promise<Capture> {
    const target = this.getTargetDisplay();
    const live = this.eye.isOpenFor(target);
    if (live) {
      try {
        const shot = await this.eye.grab({ maxWidth: this.maxWidth, quality: this.jpegQuality / 100 });
        return this.toCapture(target, Buffer.from(shot.jpeg), shot, shot.signature, true);
      } catch {
        // fall through to a single screenshot
      }
    } else if (this.liveTimer) {
      void this.eye.open(target); // the work moved to another display
    }
    const image = await this.screenshot(target, this.maxWidth);
    const { width, height } = image.getSize();
    const small = image.resize({
      width: SIGNATURE_WIDTH,
      height: Math.max(1, Math.round((SIGNATURE_WIDTH * height) / width)),
      quality: 'good'
    });
    const signature = new Uint8Array(small.toBitmap());
    for (let i = 0; i < signature.length; i += 4) {
      const blue = signature[i];
      signature[i] = signature[i + 2];
      signature[i + 2] = blue;
    }
    return this.toCapture(target, image.toJPEG(this.jpegQuality), { width, height }, signature, false);
  }

  /** Part of the screen in full resolution. `area` is on the 0..1000 grid. */
  async captureArea(area: NormalizedRect): Promise<ScreenFrame> {
    const target = this.getTargetDisplay();
    if (this.eye.isOpenFor(target)) {
      try {
        const shot = await this.eye.grab({ maxWidth: 1600, minWidth: 1000, quality: 0.88, crop: area });
        return this.toFrame(target, Buffer.from(shot.jpeg), shot, 1);
      } catch {
        // fall through to a single screenshot
      }
    }
    const image = await this.screenshot(target, Infinity);
    const { width, height } = image.getSize();
    const crop = image.crop({
      x: Math.round((area.x / 1000) * width),
      y: Math.round((area.y / 1000) * height),
      width: Math.max(1, Math.round((area.width / 1000) * width)),
      height: Math.max(1, Math.round((area.height / 1000) * height))
    });
    return this.toFrame(target, crop.toJPEG(88), crop.getSize(), 1);
  }

  private async screenshot(target: Display, maxWidth: number): Promise<Electron.NativeImage> {
    const width = Math.min(maxWidth, Math.round(target.bounds.width * target.scaleFactor));
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width,
        height: Math.max(1, Math.round((width * target.bounds.height) / target.bounds.width))
      },
      fetchWindowIcons: false
    });
    const index = screen.getAllDisplays().findIndex((d) => d.id === target.id);
    const source = sourceForDisplay(sources, target) ?? sources[index] ?? sources[0];
    if (!source || source.thumbnail.isEmpty()) throw new Error('No picture of the screen available');
    return source.thumbnail;
  }

  private toCapture(
    target: Display,
    jpeg: Buffer,
    size: { width: number; height: number },
    bitmap: Uint8Array,
    live: boolean
  ): Capture {
    const diffScore = this.lastBitmap ? computeBitmapDiff(this.lastBitmap, bitmap) : 1;
    return { frame: this.toFrame(target, jpeg, size, diffScore), bitmap, displayId: target.id, live };
  }

  private toFrame(
    target: Display,
    jpeg: Buffer,
    size: { width: number; height: number },
    diffScore: number
  ): ScreenFrame {
    return {
      jpegBase64: jpeg.toString('base64'),
      jpegBytes: jpeg.byteLength,
      width: size.width,
      height: size.height,
      timestamp: Date.now(),
      diffScore,
      display: {
        boundsX: target.bounds.x,
        boundsY: target.bounds.y,
        width: target.bounds.width,
        height: target.bounds.height,
        scaleFactor: target.scaleFactor
      }
    };
  }

  private async tick(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      this.wake();
      const { frame, bitmap, live } = await this.captureNow();
      this.stats.lastDiffScore = frame.diffScore;
      this.stats.displayWidth = frame.display.width;
      this.stats.displayHeight = frame.display.height;
      this.stats.scaleFactor = frame.display.scaleFactor;

      if (this.lastBitmap && !isFrameChanged(frame.diffScore, this.diffThreshold)) {
        this.stats.framesSkipped += 1;
        this.emitStats();
        return;
      }

      this.lastBitmap = bitmap;
      this.lastFrame = frame;
      this.stats.framesCaptured += 1;
      this.stats.lastFrameAt = frame.timestamp;

      for (const listener of this.frameListeners) {
        listener(frame, bitmap, live);
      }
      this.emitStats();
    } catch (err) {
      console.error('[ScreenCaptureService] capture failed:', err);
    } finally {
      this.inFlight = false;
    }
  }

  private emitStats(): void {
    const snapshot = this.getStats();
    for (const listener of this.statsListeners) {
      listener(snapshot);
    }
  }
}
