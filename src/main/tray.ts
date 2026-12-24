import { Menu, nativeImage, Tray } from 'electron';
import type { LiveStatus } from '../shared/types';

export interface TrayCallbacks {
  onToggleListen: () => void;
  onTogglePause: () => void;
  onToggleScreenStream: () => void;
  onToggleVoiceReplies: () => void;
  onToggleVisibleInRecordings: () => void;
  onOpenHistory: () => void;
  onRunSmokeTest: () => void;
  onResetOrb: () => void;
  onQuit: () => void;
}

/**
 * Generates a crisp 16x16 RGBA tray icon (glowing cyan-violet Astra orb)
 * so the tray icon works out-of-the-box without external binary assets.
 */
function createOrbTrayIcon(): Electron.NativeImage {
  const size = 16;
  const buf = Buffer.alloc(size * size * 4);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      const idx = (y * size + x) * 4;

      if (dist <= 7.2) {
        // MORE split branding: left hemisphere warm orange (#F26522), right electric blue (#1E88E5)
        const isLeft = x < size / 2;
        const t = Math.min(1, dist / 7.2);
        const r = isLeft ? Math.round(249 * (1 - t) + 242 * t) : Math.round(56 * (1 - t) + 30 * t);
        const g = isLeft ? Math.round(115 * (1 - t) + 101 * t) : Math.round(189 * (1 - t) + 136 * t);
        const b = isLeft ? Math.round(22 * (1 - t) + 34 * t) : Math.round(248 * (1 - t) + 229 * t);
        const alpha = dist > 6.2 ? Math.round(255 * Math.max(0, 1 - (dist - 6.2))) : 255;
        // BGRA on Windows for createFromBitmap
        buf[idx] = b;
        buf[idx + 1] = g;
        buf[idx + 2] = r;
        buf[idx + 3] = alpha;
      } else {
        buf[idx] = 0;
        buf[idx + 1] = 0;
        buf[idx + 2] = 0;
        buf[idx + 3] = 0;
      }
    }
  }

  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

export class TrayManager {
  private tray: Tray | null = null;
  private readonly callbacks: TrayCallbacks;

  constructor(callbacks: TrayCallbacks) {
    this.callbacks = callbacks;
  }

  init(initialStatus: LiveStatus): void {
    const icon = createOrbTrayIcon();
    this.tray = new Tray(icon);
    this.tray.setToolTip('Astra Live');
    this.tray.on('click', () => {
      this.callbacks.onToggleListen();
    });
    this.update(initialStatus);
  }

  update(status: LiveStatus): void {
    if (!this.tray) return;

    const stateLabel = status.state.replace('_', ' ');
    this.tray.setToolTip(`Astra Live — ${stateLabel}`);

    const menu = Menu.buildFromTemplate([
      {
        label: `Astra Live (${stateLabel})`,
        enabled: false
      },
      { type: 'separator' },
      {
        label: `${status.sessionConnected && !status.micMuted ? 'Stop' : 'Start'} Listening${status.shortcut ? ` (${status.shortcut})` : ''}`,
        click: () => this.callbacks.onToggleListen()
      },
      {
        label: status.state === 'paused' ? 'Resume' : 'Pause',
        click: () => this.callbacks.onTogglePause()
      },
      { type: 'separator' },
      {
        label: 'Screen Stream (1 fps)',
        type: 'checkbox',
        checked: status.settings.screenStreamEnabled,
        click: () => this.callbacks.onToggleScreenStream()
      },
      {
        label: 'Voice Replies (Opt-in)',
        type: 'checkbox',
        checked: status.settings.voiceRepliesEnabled,
        click: () => this.callbacks.onToggleVoiceReplies()
      },
      {
        label: 'Show Astra Live in Recordings',
        type: 'checkbox',
        checked: status.settings.visibleInRecordings,
        click: () => this.callbacks.onToggleVisibleInRecordings()
      },
      { type: 'separator' },
      {
        label: 'Live Session History',
        click: () => this.callbacks.onOpenHistory()
      },
      {
        label: 'Run Phase 1 Smoke Test',
        click: () => this.callbacks.onRunSmokeTest()
      },
      {
        label: 'Reset Orb Position',
        click: () => this.callbacks.onResetOrb()
      },
      { type: 'separator' },
      {
        label: 'Quit Astra Live',
        click: () => this.callbacks.onQuit()
      }
    ]);

    this.tray.setContextMenu(menu);
  }

  destroy(): void {
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }
}
