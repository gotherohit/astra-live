import { contextBridge, ipcRenderer } from 'electron';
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

export interface AstraOverlayAPI {
  /** Where the overlay has buttons. */
  setBars: (bars: Array<{ x: number; y: number; width: number; height: number }>) => void;
  notifyEmpty: () => void;
  replyApproval: (response: ApprovalResponse) => void;
  replyClarification: (response: ClarificationResponse) => void;
  onHighlightBox: (cb: (cmd: HighlightBoxCommand) => void) => () => void;
  onClickRipple: (cb: (cmd: ClickRippleCommand) => void) => () => void;
  onAiCursor: (cb: (cmd: AiCursorCommand) => void) => () => void;
  onAnnotation: (cb: (cmd: ScreenAnnotationCommand) => void) => () => void;
  onWhiteboard: (cb: (cmd: WhiteboardDrawCommand) => void) => () => void;
  onCaption: (cb: (caption: OverlayCaption) => void) => () => void;
  onShowApproval: (cb: (req: ApprovalRequest) => void) => () => void;
  onShowClarification: (cb: (prompt: ClarificationPrompt) => void) => () => void;
  onCloseCard: (cb: () => void) => () => void;
  /** Null takes the question away. */
  onQuestion: (cb: (text: string | null) => void) => () => void;
  onAskClose: (cb: (ask: boolean) => void) => () => void;
  onListening: (cb: (hint: ListeningHint) => void) => () => void;
  /** Words taken for background talk; null takes the bar away. */
  onIgnored: (cb: (words: string | null) => void) => () => void;
  useIgnored: () => void;
  drawingClosed: () => void;
  questionClosed: () => void;
}

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: AstraOverlayAPI = {
  setBars: (bars) => ipcRenderer.send(IPC.OVERLAY_BARS, bars),
  notifyEmpty: () => ipcRenderer.send(IPC.OVERLAY_EMPTY),
  replyApproval: (response) => ipcRenderer.send(IPC.OVERLAY_APPROVAL_REPLY, response),
  replyClarification: (response) => ipcRenderer.send(IPC.OVERLAY_CLARIFICATION_REPLY, response),
  onHighlightBox: (cb) => subscribe<HighlightBoxCommand>(IPC.OVERLAY_HIGHLIGHT_BOX, cb),
  onClickRipple: (cb) => subscribe<ClickRippleCommand>(IPC.OVERLAY_CLICK_RIPPLE, cb),
  onAiCursor: (cb) => subscribe<AiCursorCommand>(IPC.OVERLAY_AI_CURSOR, cb),
  onAnnotation: (cb) => subscribe<ScreenAnnotationCommand>(IPC.OVERLAY_ANNOTATION, cb),
  onWhiteboard: (cb) => subscribe<WhiteboardDrawCommand>(IPC.OVERLAY_WHITEBOARD, cb),
  onCaption: (cb) => subscribe<OverlayCaption>(IPC.OVERLAY_CAPTION, cb),
  onShowApproval: (cb) => subscribe<ApprovalRequest>(IPC.OVERLAY_SHOW_APPROVAL, cb),
  onShowClarification: (cb) => subscribe<ClarificationPrompt>(IPC.OVERLAY_SHOW_CLARIFICATION, cb),
  onCloseCard: (cb) => subscribe<void>(IPC.OVERLAY_CLOSE_CARD, cb),
  onQuestion: (cb) => subscribe<string | null>(IPC.OVERLAY_QUESTION, cb),
  onAskClose: (cb) => subscribe<boolean>(IPC.OVERLAY_ASK_CLOSE, cb),
  onListening: (cb) => subscribe<ListeningHint>(IPC.OVERLAY_LISTENING, cb),
  onIgnored: (cb) => subscribe<string | null>(IPC.OVERLAY_IGNORED, cb),
  useIgnored: () => ipcRenderer.send(IPC.OVERLAY_USE_IGNORED),
  drawingClosed: () => ipcRenderer.send(IPC.OVERLAY_DRAWING_CLOSED),
  questionClosed: () => ipcRenderer.send(IPC.OVERLAY_QUESTION_CLOSED)
};

contextBridge.exposeInMainWorld('astraOverlay', api);
