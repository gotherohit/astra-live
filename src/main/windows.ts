import { BrowserWindow, screen } from 'electron';
import * as fs from 'node:fs';
import { focusWindow, getWorkingWindow } from '../driver/windows-win32';
import * as path from 'node:path';

function getAppIconPath(): string | undefined {
  const candidates = [
    path.join(__dirname, '..', '..', 'assets', 'icon.ico'),
    path.join(process.resourcesPath ?? '', 'assets', 'icon.ico')
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}

const CAPSULE_IDLE_WIDTH = 448;
const CAPSULE_IDLE_HEIGHT = 86;
const CAPSULE_LISTEN_WIDTH = 500;
const CAPSULE_LISTEN_HEIGHT = 88;
const CAPSULE_ACTING_WIDTH = 524;
const CAPSULE_ACTING_HEIGHT = 110;
const CAPSULE_EXPANDED_WIDTH = 524;
const CAPSULE_EXPANDED_HEIGHT = 548;
const EDGE_MARGIN = 14;

export type CapsuleLayoutMode = 'idle' | 'listening' | 'acting' | 'expanded';

export class WindowManager {
  private orbWindow: BrowserWindow | null = null;
  private overlayWindow: BrowserWindow | null = null;
  private overlayHot = false;
  private historyWindow: BrowserWindow | null = null;
  private welcomeWindow: BrowserWindow | null = null;
  private orbExpanded = false;
  private layoutMode: CapsuleLayoutMode = 'idle';

  getOrbWindow(): BrowserWindow | null {
    return this.orbWindow;
  }

  getOverlayWindow(): BrowserWindow | null {
    return this.overlayWindow;
  }

  getWelcomeWindow(): BrowserWindow | null {
    return this.welcomeWindow;
  }

  createWindows(): void {
    this.createOverlayWindow();
    this.createOrbWindow();

    screen.on('display-metrics-changed', () => {
      this.syncOverlayBounds();
    });
  }

  private createOverlayWindow(): void {
    const primary = screen.getPrimaryDisplay();
    const { x, y, width, height } = primary.workArea;

    // On Windows, a frameless transparent window matching exact full-screen bounds
    // triggers DWM fullscreen occlusion glitches. Keeping it to workArea (and hidden
    // whenever empty) ensures crisp rendering and zero desktop interference.
    const win = new BrowserWindow({
      x,
      y,
      width,
      height,
      show: false,
      transparent: true,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: false,
      hasShadow: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'overlay.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });

    win.setAlwaysOnTop(true, 'screen-saver', 1);
    win.setIgnoreMouseEvents(true);

    const htmlPath = path.join(__dirname, '..', 'renderer', 'overlay', 'index.html');
    void win.loadFile(htmlPath);

    win.on('closed', () => {
      this.overlayWindow = null;
    });

    this.overlayWindow = win;
  }

  private createOrbWindow(): void {
    const workArea = screen.getPrimaryDisplay().workArea;
    const x = Math.round(workArea.x + (workArea.width - CAPSULE_IDLE_WIDTH) / 2);
    const y = workArea.y + EDGE_MARGIN;

    const win = new BrowserWindow({
      x,
      y,
      width: CAPSULE_IDLE_WIDTH,
      height: CAPSULE_IDLE_HEIGHT,
      icon: getAppIconPath(),
      transparent: true,
      frame: false,
      resizable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'orb.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false
      }
    });

    win.setAlwaysOnTop(true, 'screen-saver', 2);

    const htmlPath = path.join(__dirname, '..', 'renderer', 'orb', 'index.html');
    void win.loadFile(htmlPath);

    win.on('closed', () => {
      this.orbWindow = null;
    });

    this.orbWindow = win;
  }

  async withCapsuleClickThrough<T>(run: () => Promise<T>): Promise<T> {
    this.orbWindow?.setIgnoreMouseEvents(true);
    try {
      return await run();
    } finally {
      this.orbWindow?.setIgnoreMouseEvents(false);
    }
  }

  /**
   * Keeps Astra Live's own windows out of screen captures, so they neither hide
   * the page from the model nor count as a change. Off for recording demos.
   */
  setVisibleInRecordings(visible: boolean): void {
    this.orbWindow?.setContentProtection(!visible);
    this.overlayWindow?.setContentProtection(!visible);
  }

  private getTargetSize(mode: CapsuleLayoutMode): { width: number; height: number } {
    if (mode === 'expanded') {
      return { width: CAPSULE_EXPANDED_WIDTH, height: CAPSULE_EXPANDED_HEIGHT };
    }
    if (mode === 'acting') {
      return { width: CAPSULE_ACTING_WIDTH, height: CAPSULE_ACTING_HEIGHT };
    }
    if (mode === 'listening') {
      return { width: CAPSULE_LISTEN_WIDTH, height: CAPSULE_LISTEN_HEIGHT };
    }
    return { width: CAPSULE_IDLE_WIDTH, height: CAPSULE_IDLE_HEIGHT };
  }

  setCapsuleMode(mode: CapsuleLayoutMode): void {
    if (!this.orbWindow) return;
    const effectiveMode: CapsuleLayoutMode = this.orbExpanded ? 'expanded' : mode;
    if (this.layoutMode === effectiveMode) return;
    this.layoutMode = effectiveMode;

    const bounds = this.orbWindow.getBounds();
    const { width: targetW, height: targetH } = this.getTargetSize(effectiveMode);

    // Anchor top-center on whichever monitor the capsule is currently sitting on.
    const workArea = screen.getDisplayMatching(bounds).workArea;
    const centerX = bounds.x + bounds.width / 2;
    const topY = bounds.y;

    let nextX = Math.round(centerX - targetW / 2);
    let nextY = Math.round(topY);

    nextX = Math.max(workArea.x + 8, Math.min(workArea.x + workArea.width - targetW - 8, nextX));
    nextY = Math.max(workArea.y + 8, Math.min(workArea.y + workArea.height - targetH - 8, nextY));

    this.orbWindow.setBounds({ x: nextX, y: nextY, width: targetW, height: targetH });
  }

  setOrbExpanded(expanded: boolean): void {
    if (!this.orbWindow || this.orbExpanded === expanded) return;
    this.orbExpanded = expanded;
    this.setCapsuleMode(expanded ? 'expanded' : 'idle');
  }

  moveOrbBy(dx: number, dy: number): void {
    if (!this.orbWindow) return;
    const bounds = this.orbWindow.getBounds();
    const displays = screen.getAllDisplays();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const d of displays) {
      minX = Math.min(minX, d.workArea.x);
      minY = Math.min(minY, d.workArea.y);
      maxX = Math.max(maxX, d.workArea.x + d.workArea.width);
      maxY = Math.max(maxY, d.workArea.y + d.workArea.height);
    }
    const nextX = Math.max(minX, Math.min(maxX - bounds.width, Math.round(bounds.x + dx)));
    const nextY = Math.max(minY, Math.min(maxY - bounds.height, Math.round(bounds.y + dy)));
    this.orbWindow.setPosition(nextX, nextY);
  }

  resetOrbPosition(): void {
    if (!this.orbWindow) return;
    this.orbExpanded = false;
    this.layoutMode = 'idle';
    const workArea = screen.getPrimaryDisplay().workArea;
    const x = Math.round(workArea.x + (workArea.width - CAPSULE_IDLE_WIDTH) / 2);
    const y = workArea.y + EDGE_MARGIN;
    this.orbWindow.setBounds({
      x,
      y,
      width: CAPSULE_IDLE_WIDTH,
      height: CAPSULE_IDLE_HEIGHT
    });
    this.orbWindow.show();
  }

  showOverlayInactive(): void {
    if (!this.overlayWindow || this.overlayWindow.isDestroyed()) return;
    if (!this.overlayWindow.isVisible()) {
      this.overlayWindow.showInactive();
    }
  }

  isPointerOverOverlay(areas: Array<{ x: number; y: number; width: number; height: number }>): boolean {
    if (!this.overlayWindow || this.overlayWindow.isDestroyed() || areas.length === 0) return false;
    const pointer = screen.getCursorScreenPoint();
    const bounds = this.overlayWindow.getBounds();
    const [x, y] = [pointer.x - bounds.x, pointer.y - bounds.y];
    return areas.some((a) => x >= a.x && x <= a.x + a.width && y >= a.y && y <= a.y + a.height);
  }

  /** The pointer is over a button: a click is for the overlay. It takes no keyboard focus. */
  setOverlayHot(hot: boolean): void {
    if (hot === this.overlayHot || !this.overlayWindow || this.overlayWindow.isDestroyed()) return;
    this.overlayHot = hot;
    this.overlayWindow.setIgnoreMouseEvents(!hot);
  }

  hideOverlay(): void {
    if (!this.overlayWindow || this.overlayWindow.isDestroyed()) return;
    if (this.overlayWindow.isVisible()) {
      this.overlayHot = false;
      this.overlayWindow.setIgnoreMouseEvents(true);
      this.makeOverlayUnfocusable();
      this.overlayWindow.hide();
    }
  }

  /**
   * On Windows, setFocusable(false) also gives focus away, even when the overlay
   * does not have it: the user's app would lose the keyboard to the taskbar.
   */
  private makeOverlayUnfocusable(): void {
    if (!this.overlayWindow?.isFocusable()) return;
    const working = getWorkingWindow();
    this.overlayWindow.setFocusable(false);
    if (working) focusWindow(working.hwnd); // a card just closed: back to the user's app
  }

  setOverlayInteractive(interactive: boolean): void {
    if (!this.overlayWindow || this.overlayWindow.isDestroyed()) return;
    if (interactive) {
      this.overlayWindow.setIgnoreMouseEvents(false);
      this.overlayWindow.setFocusable(true);
      if (!this.overlayWindow.isVisible()) {
        this.overlayWindow.show();
      }
    } else {
      this.overlayHot = false;
      this.overlayWindow.setIgnoreMouseEvents(true);
      this.makeOverlayUnfocusable();
    }
  }

  syncOverlayBounds(): void {
    if (!this.overlayWindow) return;
    const { x, y, width, height } = screen.getPrimaryDisplay().bounds;
    this.overlayWindow.setBounds({ x, y, width, height: Math.max(1, height - 1) });
  }

  syncOverlayToDisplay(bounds: { x: number; y: number; width: number; height: number }): void {
    if (!this.overlayWindow || this.overlayWindow.isDestroyed()) return;
    const target = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: Math.max(1, bounds.height - 1)
    };
    const curr = this.overlayWindow.getBounds();
    if (
      curr.x !== target.x ||
      curr.y !== target.y ||
      curr.width !== target.width ||
      curr.height !== target.height
    ) {
      this.overlayWindow.setBounds(target);
    }
  }

  openHistoryWindow(): void {
    if (this.historyWindow && !this.historyWindow.isDestroyed()) {
      this.historyWindow.focus();
      return;
    }

    const win = new BrowserWindow({
      width: 780,
      height: 520,
      minWidth: 620,
      minHeight: 400,
      icon: getAppIconPath(),
      title: 'Astra Live — Session History',
      backgroundColor: '#0b0f1a',
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'history.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });

    const htmlPath = path.join(__dirname, '..', 'renderer', 'history', 'index.html');
    void win.loadFile(htmlPath);

    win.on('closed', () => {
      this.historyWindow = null;
    });

    this.historyWindow = win;
  }

  openWelcomeWindow(): void {
    if (this.welcomeWindow && !this.welcomeWindow.isDestroyed()) {
      this.welcomeWindow.focus();
      return;
    }

    const workArea = screen.getPrimaryDisplay().workArea;
    const width = 780;
    const height = 540;
    const x = Math.round(workArea.x + (workArea.width - width) / 2);
    const y = Math.round(workArea.y + (workArea.height - height) / 2);

    const win = new BrowserWindow({
      x,
      y,
      width,
      height,
      icon: getAppIconPath(),
      transparent: true,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: false,
      hasShadow: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'welcome.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });

    const htmlPath = path.join(__dirname, '..', 'renderer', 'welcome', 'index.html');
    void win.loadFile(htmlPath);

    win.on('closed', () => {
      this.welcomeWindow = null;
    });

    this.welcomeWindow = win;
  }

  closeWelcomeWindow(): void {
    if (this.welcomeWindow && !this.welcomeWindow.isDestroyed()) {
      this.welcomeWindow.close();
      this.welcomeWindow = null;
    }
  }

  closeAll(): void {
    if (this.welcomeWindow && !this.welcomeWindow.isDestroyed()) {
      this.welcomeWindow.close();
    }
    if (this.historyWindow && !this.historyWindow.isDestroyed()) {
      this.historyWindow.close();
    }
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      this.overlayWindow.close();
    }
    if (this.orbWindow && !this.orbWindow.isDestroyed()) {
      this.orbWindow.close();
    }
  }
}
