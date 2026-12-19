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
  OverlayCaption,
  ScreenAnnotationCommand,
  WhiteboardDrawCommand
} from '../shared/types';

export interface AstraOverlayAPI {
  setInteractive: (interactive: boolean) => void;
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
  onClear: (cb: () => void) => () => void;
}

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: AstraOverlayAPI = {
  setInteractive: (interactive) => ipcRenderer.send(IPC.OVERLAY_SET_INTERACTIVE, interactive),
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
  onClear: (cb) => {
    const listener = () => cb();
    ipcRenderer.on(IPC.OVERLAY_CLEAR, listener);
    return () => ipcRenderer.removeListener(IPC.OVERLAY_CLEAR, listener);
  }
};

contextBridge.exposeInMainWorld('astraOverlay', api);
