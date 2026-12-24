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
  ListeningHint,
  OverlayCaption,
  ScreenAnnotationCommand,
  WhiteboardDrawCommand
} from '../shared/types';
import type { WindowManager } from './windows';

interface Bar {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Long enough to read a sentence and reach the button. */
const IGNORED_MS = 7000;

export class OverlayBridge {
  private readonly windows: WindowManager;
  private pendingApprovals = new Map<string, (res: ApprovalResponse) => void>();
  private pendingClarifications = new Map<string, (res: ClarificationResponse) => void>();
  private lastCaptionText = '';
  private lastCaptionAt = 0;
  private drawing = false;
  private question = false;
  private listening: ListeningHint = { listening: null, shortcut: null };
  private ignored: { use: () => void; timer: NodeJS.Timeout } | null = null;
  /** The card on the screen, so that words spoken before it appeared cannot answer it. */
  private card: { id: string; since: number; asks: string } | null = null;
  private watchTimer: NodeJS.Timeout | null = null;
  /** Where the overlay has buttons, inside its window. */
  private bars: Bar[] = [];
  /** Set by the owner: is the user holding Esc right now? */
  isEscapePressed: () => boolean = () => false;
  onQuestionClosed: () => void = () => {};

  constructor(windows: WindowManager) {
    this.windows = windows;
    this.registerIpc();
  }

  private registerIpc(): void {
    ipcMain.on(IPC.OVERLAY_BARS, (_event, bars: Bar[]) => {
      this.bars = Array.isArray(bars) ? bars : [];
    });

    ipcMain.on(IPC.OVERLAY_EMPTY, () => {
      if (!this.drawing && !this.question && !this.ignored && !this.card) this.windows.hideOverlay();
    });

    ipcMain.on(IPC.OVERLAY_DRAWING_CLOSED, () => {
      this.drawing = false;
      this.updateButtons();
    });

    ipcMain.on(IPC.OVERLAY_QUESTION_CLOSED, () => {
      this.question = false;
      this.updateButtons();
      this.onQuestionClosed();
    });

    ipcMain.on(IPC.OVERLAY_USE_IGNORED, () => {
      const ignored = this.ignored;
      this.hideIgnored();
      ignored?.use();
    });

    ipcMain.on(IPC.OVERLAY_APPROVAL_REPLY, (_event, response: ApprovalResponse) => {
      this.card = null;
      this.windows.setOverlayInteractive(false);
      const resolver = this.pendingApprovals.get(response.id);
      if (resolver) {
        this.pendingApprovals.delete(response.id);
        resolver(response);
      }
    });

    ipcMain.on(IPC.OVERLAY_CLARIFICATION_REPLY, (_event, response: ClarificationResponse) => {
      this.card = null;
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

  /** Lets a click pass through the capsule if it happens to cover the target. */
  withCapsuleClickThrough<T>(run: () => Promise<T>): Promise<T> {
    return this.windows.withCapsuleClickThrough(run);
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
    this.drawing = cmd.action !== 'clear';
    this.send(IPC.OVERLAY_WHITEBOARD, cmd, this.drawing);
    this.updateButtons();
  }

  hasDrawing(): boolean {
    return this.drawing;
  }

  clearDrawing(): void {
    if (this.drawing) this.drawWhiteboard({ id: 'clear', action: 'clear' });
  }

  /** Asks on the drawing itself whether the user is done with it. */
  askToCloseDrawing(ask: boolean): void {
    if (this.drawing) this.send(IPC.OVERLAY_ASK_CLOSE, ask);
  }

  /** Shows a question that stays until the user speaks, types or closes it. */
  showQuestion(text: string | null): void {
    if (text === null && !this.question) return;
    this.question = text !== null;
    this.send(IPC.OVERLAY_QUESTION, text, this.question);
    this.updateButtons();
  }

  hasQuestion(): boolean {
    return this.question;
  }

  /** Words that were taken for background talk, with a button to use them after all. */
  showIgnored(words: string, use: () => void): void {
    if (this.ignored) clearTimeout(this.ignored.timer);
    this.ignored = { use, timer: setTimeout(() => this.hideIgnored(), IGNORED_MS) };
    this.send(IPC.OVERLAY_IGNORED, words);
    this.updateButtons();
  }

  hideIgnored(): void {
    if (!this.ignored) return;
    clearTimeout(this.ignored.timer);
    this.ignored = null;
    this.send(IPC.OVERLAY_IGNORED, null, false);
    this.updateButtons();
  }

  /** Cards say whether they can be answered by voice right now. */
  setListening(hint: ListeningHint): void {
    this.listening = hint;
    this.send(IPC.OVERLAY_LISTENING, hint, false);
  }

  /** Buttons on drawings and questions need the pointer; Esc closes both. */
  private updateButtons(): void {
    const open = this.drawing || this.question || this.ignored !== null;
    if (open && !this.watchTimer) {
      this.watchTimer = setInterval(() => {
        // While a card is open the whole overlay takes clicks.
        if (!this.card) this.windows.setOverlayHot(this.windows.isPointerOverOverlay(this.bars));
        if (!this.isEscapePressed()) return;
        this.clearDrawing();
        this.hideIgnored();
        if (this.question) {
          this.showQuestion(null);
          this.onQuestionClosed();
        }
      }, 30);
    } else if (!open && this.watchTimer) {
      clearInterval(this.watchTimer);
      this.watchTimer = null;
      if (!this.card) this.windows.setOverlayHot(false);
    }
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
      this.card = { id: req.id, since: Date.now(), asks: req.title };
      this.windows.setOverlayInteractive(true);
      this.send(IPC.OVERLAY_LISTENING, this.listening);
      this.send(IPC.OVERLAY_SHOW_APPROVAL, req);
    });
  }

  requestClarification(prompt: ClarificationPrompt): Promise<ClarificationResponse> {
    return new Promise<ClarificationResponse>((resolve) => {
      this.pendingClarifications.set(prompt.id, resolve);
      this.card = { id: prompt.id, since: Date.now(), asks: prompt.message };
      this.windows.setOverlayInteractive(true);
      this.send(IPC.OVERLAY_LISTENING, this.listening);
      this.send(IPC.OVERLAY_SHOW_CLARIFICATION, prompt);
    });
  }

  openCard(): { id: string; since: number; asks: string } | null {
    return this.card;
  }

  hasPendingApproval(): boolean {
    return this.pendingApprovals.size > 0;
  }

  resolvePendingApproval(approved: boolean, forTask = false): boolean {
    const first = this.pendingApprovals.entries().next();
    if (first.done) return false;
    const [id, resolver] = first.value;
    this.pendingApprovals.delete(id);
    this.takeCardAway();
    resolver({ id, approved, forTask });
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
    this.takeCardAway();
    resolver({ id, text });
    return true;
  }

  /** The task that asked was stopped: nobody waits for the answer any more. */
  cancelCard(id: string): void {
    this.pendingApprovals.delete(id);
    this.pendingClarifications.delete(id);
    if (this.card?.id === id) this.takeCardAway();
  }

  private takeCardAway(): void {
    this.card = null;
    this.windows.setOverlayInteractive(false);
    this.send(IPC.OVERLAY_CLOSE_CARD, undefined, false);
  }
}
