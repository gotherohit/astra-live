import type { RealtimeProvider, ScreenFrame } from '../shared/types';

export interface ToolCallRequest {
  callId: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ToolExecutionResult {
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
  stopSession?: boolean;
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
