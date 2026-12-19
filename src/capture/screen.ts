import { desktopCapturer, screen, type Display } from 'electron';
import { getActiveWindowRect } from '../driver/windows-win32';
import type { CaptureStats, DisplayMetrics, ScreenFrame } from '../shared/types';
import { computeBitmapDiff, DEFAULT_FRAME_DIFF_THRESHOLD, isFrameChanged } from './diff';

export interface ScreenCaptureOptions {
  /** Capture cadence in ms. Default 1000ms (1 fps). */
  intervalMs?: number;
  /** Maximum thumbnail width in pixels. Aspect ratio is preserved. Default 1280. */
  maxWidth?: number;
  /** JPEG compression quality 1..100. Default 75. */
  jpegQuality?: number;
  /** Minimum diff score [0..1] required to emit a streamed frame. */
  diffThreshold?: number;
}

export type FrameListener = (frame: ScreenFrame) => void;
export type StatsListener = (stats: CaptureStats) => void;

export class ScreenCaptureService {
  private readonly intervalMs: number;
  private readonly maxWidth: number;
  private readonly jpegQuality: number;
  private readonly diffThreshold: number;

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
    this.maxWidth = options.maxWidth ?? 1024;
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

  /**
   * Captures a fresh frame immediately regardless of diff threshold.
   * Useful for pre-action / post-action verification.
   */
  async captureNow(): Promise<{ frame: ScreenFrame; bitmap: Uint8Array; displayId: number }> {
    const targetDisplay = this.getTargetDisplay();
    const display: DisplayMetrics = {
      boundsX: targetDisplay.bounds.x,
      boundsY: targetDisplay.bounds.y,
      width: targetDisplay.bounds.width,
      height: targetDisplay.bounds.height,
      scaleFactor: targetDisplay.scaleFactor
    };
    const aspect = display.height > 0 ? display.height / display.width : 9 / 16;
    const targetWidth = Math.min(this.maxWidth, Math.round(display.width * display.scaleFactor));
    const targetHeight = Math.max(1, Math.round(targetWidth * aspect));

    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: targetWidth, height: targetHeight },
      fetchWindowIcons: false
    });

    if (sources.length === 0) {
      throw new Error('desktopCapturer returned no screen sources');
    }

    const targetId = String(targetDisplay.id);
    const allDisplays = screen.getAllDisplays();
    const targetIdx = allDisplays.findIndex((d) => d.id === targetDisplay.id);
    const source =
      sources.find((s) => s.display_id === targetId) ??
      (targetIdx >= 0 && sources[targetIdx] ? sources[targetIdx] : sources[0]);

    const image = source.thumbnail;
    const size = image.getSize();
    const bitmap = new Uint8Array(image.toBitmap());
    const diffScore = this.lastBitmap ? computeBitmapDiff(this.lastBitmap, bitmap) : 1;
    const jpegBuffer = image.toJPEG(this.jpegQuality);

    const frame: ScreenFrame = {
      jpegBase64: jpegBuffer.toString('base64'),
      jpegBytes: jpegBuffer.byteLength,
      width: size.width,
      height: size.height,
      timestamp: Date.now(),
      diffScore,
      display
    };

    return { frame, bitmap, displayId: targetDisplay.id };
  }

  private async tick(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      const { frame, bitmap } = await this.captureNow();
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
        listener(frame);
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
