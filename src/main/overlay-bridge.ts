import { ipcMain } from 'electron';
import { IPC } from '../shared/ipc-channels';
import type {
  AiCursorCommand,
  ApprovalRequest,
  ApprovalResponse,
  ClarificationPrompt,
  ClarificationResponse,
  ClickRippleCommand,
  HighlightBoxCommand,
  OverlayCaption,
  ScreenAnnotationCommand,
  WhiteboardDrawCommand
} from '../shared/types';
import type { WindowManager } from './windows';

export class OverlayBridge {
  private readonly windows: WindowManager;
  private pendingApprovals = new Map<string, (res: ApprovalResponse) => void>();
  private pendingClarifications = new Map<string, (res: ClarificationResponse) => void>();
  private lastCaptionText = '';
  private lastCaptionAt = 0;

  constructor(windows: WindowManager) {
    this.windows = windows;
    this.registerIpc();
  }

  private registerIpc(): void {
    ipcMain.on(IPC.OVERLAY_SET_INTERACTIVE, (_event, interactive: boolean) => {
      this.windows.setOverlayInteractive(Boolean(interactive));
    });

    ipcMain.on(IPC.OVERLAY_EMPTY, () => {
      this.windows.hideOverlay();
    });

    ipcMain.on(IPC.OVERLAY_APPROVAL_REPLY, (_event, response: ApprovalResponse) => {
      this.windows.setOverlayInteractive(false);
      const resolver = this.pendingApprovals.get(response.id);
      if (resolver) {
        this.pendingApprovals.delete(response.id);
        resolver(response);
      }
    });

    ipcMain.on(IPC.OVERLAY_CLARIFICATION_REPLY, (_event, response: ClarificationResponse) => {
      this.windows.setOverlayInteractive(false);
      const resolver = this.pendingClarifications.get(response.id);
      if (resolver) {
        this.pendingClarifications.delete(response.id);
        resolver(response);
      }
    });
  }

  private send(channel: string, payload?: unknown, showWindow = true): void {
    const win = this.windows.getOverlayWindow();
    if (!win || win.isDestroyed()) return;
    if (showWindow) {
      this.windows.showOverlayInactive();
    }
    if (payload === undefined) {
      win.webContents.send(channel);
    } else {
      win.webContents.send(channel, payload);
    }
  }

  syncToDisplay(display: { boundsX: number; boundsY: number; width: number; height: number }): void {
    this.windows.syncOverlayToDisplay({
      x: display.boundsX,
      y: display.boundsY,
      width: display.width,
      height: display.height
    });
  }

  showHighlightBox(cmd: HighlightBoxCommand): void {
    this.send(IPC.OVERLAY_HIGHLIGHT_BOX, cmd);
  }

  showClickRipple(cmd: ClickRippleCommand): void {
    this.send(IPC.OVERLAY_CLICK_RIPPLE, cmd);
  }

  setAiCursor(cmd: AiCursorCommand): void {
    this.send(IPC.OVERLAY_AI_CURSOR, cmd, cmd.visible);
  }

  showAnnotation(cmd: ScreenAnnotationCommand): void {
    this.send(IPC.OVERLAY_ANNOTATION, cmd);
  }

  drawWhiteboard(cmd: WhiteboardDrawCommand): void {
    this.send(IPC.OVERLAY_WHITEBOARD, cmd, cmd.action !== 'clear');
  }

  showCaption(caption: OverlayCaption): void {
    const clean = caption.text.trim();
    if (!clean) return;
    const now = Date.now();
    // Deduplicate identical repeated captions within 6 seconds
    if (clean === this.lastCaptionText && now - this.lastCaptionAt < 6000) {
      return;
    }
    this.lastCaptionText = clean;
    this.lastCaptionAt = now;
    this.send(IPC.OVERLAY_CAPTION, { ...caption, text: clean });
  }

  requestApproval(req: ApprovalRequest): Promise<ApprovalResponse> {
    return new Promise<ApprovalResponse>((resolve) => {
      this.pendingApprovals.set(req.id, resolve);
      this.windows.setOverlayInteractive(true);
      this.send(IPC.OVERLAY_SHOW_APPROVAL, req);
    });
  }

  requestClarification(prompt: ClarificationPrompt): Promise<ClarificationResponse> {
    return new Promise<ClarificationResponse>((resolve) => {
      this.pendingClarifications.set(prompt.id, resolve);
      this.windows.setOverlayInteractive(true);
      this.send(IPC.OVERLAY_SHOW_CLARIFICATION, prompt);
    });
  }

  hasPendingApproval(): boolean {
    return this.pendingApprovals.size > 0;
  }

  resolvePendingApproval(approved: boolean): boolean {
    const first = this.pendingApprovals.entries().next();
    if (first.done) return false;
    const [id, resolver] = first.value;
    this.pendingApprovals.delete(id);
    this.windows.setOverlayInteractive(false);
    this.send(IPC.OVERLAY_CLEAR, undefined, false);
    resolver({ id, approved });
    return true;
  }

  hasPendingClarification(): boolean {
    return this.pendingClarifications.size > 0;
  }

  /**
   * Resolves the currently visible clarification card from a spoken voice answer
   * (or typed follow-up) and dismisses the card on screen.
   */
  resolvePendingClarification(text: string | null): boolean {
    const first = this.pendingClarifications.entries().next();
    if (first.done) return false;
    const [id, resolver] = first.value;
    this.pendingClarifications.delete(id);
    this.windows.setOverlayInteractive(false);
    this.send(IPC.OVERLAY_CLEAR, undefined, false);
    resolver({ id, text });
    return true;
  }

  clear(): void {
    this.windows.setOverlayInteractive(false);
    this.send(IPC.OVERLAY_CLEAR, undefined, false);
    this.windows.hideOverlay();
  }
}
