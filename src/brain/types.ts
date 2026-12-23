import type { RealtimeProvider, ScreenFrame } from '../shared/types';

export interface ToolCallRequest {
  callId: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ToolExecutionResult {
  /** Only a receipt: a live model must not start a new turn because of it. */
  quiet?: boolean;
  callId: string;
  name: string;
  ok: boolean;
  message: string;
  aborted?: boolean;
  needsReviewDenied?: boolean;
  targetShifted?: boolean;
  retryLoopDetected?: boolean;
  screenChanged?: boolean;
  diffScore?: number;
  postFrame?: ScreenFrame;
  /** Enlarged picture of what the action changed, sent along to save a look. */
  detail?: { frame: ScreenFrame; before?: ScreenFrame; note: string };
  stopSession?: boolean;
  /** Set when a batch did everything the user asked: the confirmation to show. */
  finished?: string;
}

export interface RealtimeClientCallbacks {
  onConnected: () => void;
  onDisconnected: (reason: string) => void;
  onError: (error: Error) => void;
  onToolCall: (call: ToolCallRequest) => void;
  onToolCallCancelled: (callIds: string[]) => void;
  onInterrupted: () => void;
  onAudioOutput: (pcm16Base64: string, sampleRate: number) => void;
  onTextOutput: (text: string) => void;
  onTurnComplete: () => void;
  /** Pieces of what the ear understood the user to say. */
  onInputTranscript?: (text: string) => void;
}

export interface RealtimeClient {
  readonly provider: RealtimeProvider;
  readonly inputSampleRate: number;
  readonly outputSampleRate: number;
  connect(): Promise<void>;
  disconnect(): void;
  isConnected(): boolean;
  sendAudioChunk(pcm16Base64: string): void;
  sendTextMessage(text: string): void;
  sendScreenFrame(frame: ScreenFrame): void;
  sendToolResult(result: ToolExecutionResult): void;
  setVoiceRepliesEnabled(enabled: boolean): void;
}
