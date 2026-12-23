import { BrowserWindow, desktopCapturer, ipcMain, screen, type Display } from 'electron';
import * as path from 'node:path';
import {
  EYE_REPLY,
  EYE_REQUEST,
  type EyeReply,
  type EyeRequest,
  type GrabOptions,
  type GrabResult,
  type SettleOptions,
  type SettleResult
} from '../shared/eye-protocol';

const CALL_TIMEOUT_MS = 1500;
const OPEN_TIMEOUT_MS = 6000;
const RETRY_AFTER_MS = 10000;

/** Finds the capture source of a display; ids can be missing on some drivers. */
export function sourceForDisplay<T extends { display_id: string }>(sources: T[], target: Display): T | null {
  const byId = sources.find((s) => s.display_id === String(target.id));
  if (byId) return byId;
  const all = screen.getAllDisplays();
  // Guessing between several unnamed screens could share the wrong one.
  return sources.length === 1 && all.length === 1 ? sources[0] : null;
}

/**
 * Keeps one local video stream of a display in a hidden window, so a picture
 * takes milliseconds. Pictures stay in memory here until someone asks for one.
 */
export class LiveEye {
  private window: BrowserWindow | null = null;
  private displayKey: string | null = null;
  private opening: Promise<boolean> | null = null;
  private source: Electron.DesktopCapturerSource | null = null;
  private seq = 0;
  private failedAt = 0;
  private readonly pending = new Map<number, (reply: EyeReply) => void>();

  constructor() {
    ipcMain.on(EYE_REPLY, (event, reply: EyeReply) => {
      if (event.sender !== this.window?.webContents) return;
      this.pending.get(reply.id)?.(reply);
    });
  }

  isOpenFor(display: Display): boolean {
    return this.displayKey === keyOf(display);
  }

  /** Resolves to false when live capture is not possible; callers then fall back. */
  async open(display: Display): Promise<boolean> {
    if (this.isOpenFor(display)) return true;
    if (this.opening) {
      await this.opening;
      return this.isOpenFor(display);
    }
    if (Date.now() - this.failedAt < RETRY_AFTER_MS) return false;
    this.opening = this.connect(display)
      .then(() => true)
      .catch((err) => {
        console.warn('[LiveEye] Using single screenshots:', err instanceof Error ? err.message : err);
        this.failedAt = Date.now();
        this.close();
        return false;
      })
      .finally(() => {
        this.opening = null;
      });
    return this.opening;
  }

  grab(options: GrabOptions): Promise<GrabResult> {
    return this.call({ op: 'grab', options }, CALL_TIMEOUT_MS) as Promise<GrabResult>;
  }

  mark(): Promise<unknown> {
    return this.call({ op: 'mark' }, CALL_TIMEOUT_MS);
  }

  settle(options: SettleOptions): Promise<SettleResult> {
    return this.call({ op: 'settle', options }, options.maxMs + CALL_TIMEOUT_MS) as Promise<SettleResult>;
  }

  close(): void {
    this.displayKey = null;
    const win = this.window;
    this.window = null;
    if (win && !win.isDestroyed()) win.destroy();
    for (const settle of [...this.pending.values()]) settle({ id: 0, error: 'Capture closed' });
  }

  private async connect(display: Display): Promise<void> {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 0, height: 0 }
    });
    this.source = sourceForDisplay(sources, display);
    if (!this.source) throw new Error('display not found');
    if (!this.window) await this.createWindow();
    this.displayKey = null;
    await this.call({ op: 'open' }, OPEN_TIMEOUT_MS, true);
    this.displayKey = keyOf(display);
  }

  private async createWindow(): Promise<void> {
    const win = new BrowserWindow({
      show: false,
      width: 100,
      height: 100,
      skipTaskbar: true,
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'eye.js'),
        partition: 'astra-eye',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false
      }
    });
    this.window = win;
    win.webContents.session.setDisplayMediaRequestHandler((_request, callback) => {
      callback(this.source ? { video: this.source } : {});
    });
    win.webContents.on('render-process-gone', () => {
      if (this.window === win) this.close();
    });
    await win.loadFile(path.join(__dirname, '..', 'renderer', 'eye', 'index.html'));
  }

  private call(
    request: Record<string, unknown>,
    timeoutMs: number,
    needsGesture = false
  ): Promise<unknown> {
    const win = this.window;
    if (!win || win.isDestroyed()) return Promise.reject(new Error('Capture is not open'));
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const finish = (reply: EyeReply) => {
        clearTimeout(timer);
        this.pending.delete(id);
        if (reply.error) reject(new Error(reply.error));
        else resolve(reply.result);
      };
      const timer = setTimeout(() => {
        finish({ id, error: 'Capture did not answer' });
        if (this.window === win) this.close();
      }, timeoutMs);
      this.pending.set(id, finish);
      const send = () => win.webContents.send(EYE_REQUEST, { id, ...request } as EyeRequest);
      // Screen sharing needs a user gesture; this page has no user.
      if (needsGesture) void win.webContents.executeJavaScript('0', true).then(send, send);
      else send();
    });
  }
}

function keyOf(display: Display): string {
  const { x, y, width, height } = display.bounds;
  return [display.id, x, y, width, height, display.scaleFactor].join('/');
}
