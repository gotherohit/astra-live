import { isModelGone, modelList } from '../config/model-list';
import WebSocket from 'ws';
import type { ScreenFrame } from '../shared/types';
import { buildSystemPrompt, buildVoiceEarPrompt } from './prompt';
import { EAR_TOOLS, LIVE_TOOLS, toOpenAIRealtimeTools } from './tools';
import type {
  RealtimeClient,
  RealtimeClientCallbacks,
  ToolCallRequest,
  ToolExecutionResult
} from './types';

/** Older pictures only cost time and money. */
const KEEP_FRAMES = 3;
const CLEANUP = 'cleanup_';

export interface OpenAIRealtimeOptions {
  apiKey: string;
  model: string;
  voiceRepliesEnabled: boolean;
  earMode?: boolean;
  callbacks: RealtimeClientCallbacks;
}

export interface ParsedOpenAIEvent {
  sessionReady?: boolean;
  interrupted?: boolean;
  turnComplete?: boolean;
  toolCall?: ToolCallRequest;
  audioDelta?: string;
  textDelta?: string;
  errorMessage?: string;
  responseStarted?: boolean;
  inputTranscript?: string;
}

export function buildOpenAISessionUpdateMessage(
  voiceRepliesEnabled: boolean,
  earMode = false,
  transcriber = modelList.names('openai-realtime-transcribe')[0]
): Record<string, unknown> {
  return {
    type: 'session.update',
    session: {
      type: 'realtime',
      output_modalities: [voiceRepliesEnabled ? 'audio' : 'text'],
      instructions: earMode
        ? buildVoiceEarPrompt(voiceRepliesEnabled)
        : buildSystemPrompt(voiceRepliesEnabled),
      audio: {
        input: {
          format: { type: 'audio/pcm', rate: 24000 },
          ...(transcriber ? { transcription: { model: transcriber } } : {}),
          // Decides by what was said, not only by silence, whether the user is done.
          turn_detection: {
            type: 'semantic_vad',
            eagerness: 'high',
            create_response: true,
            interrupt_response: true
          }
        },
        output: { format: { type: 'audio/pcm', rate: 24000 }, voice: 'marin' }
      },
      tools: toOpenAIRealtimeTools(earMode ? EAR_TOOLS : LIVE_TOOLS),
      tool_choice: 'auto'
    }
  };
}

export function buildOpenAIAudioAppendMessage(pcm16Base64: string): Record<string, unknown> {
  return {
    type: 'input_audio_buffer.append',
    audio: pcm16Base64
  };
}

export function buildOpenAIImageFrameMessage(frame: ScreenFrame, id?: string): Record<string, unknown> {
  return {
    type: 'conversation.item.create',
    item: {
      ...(id ? { id } : {}),
      type: 'message',
      role: 'user',
      content: [
        {
          type: 'input_image',
          image_url: `data:image/jpeg;base64,${frame.jpegBase64}`
        }
      ]
    }
  };
}

/** The caller adds the new picture and asks for the next response. */
export function buildOpenAIToolResultMessage(result: ToolExecutionResult): Record<string, unknown> {
  return {
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: result.callId,
        output: JSON.stringify({
          ok: result.ok,
          message: result.message,
          aborted: Boolean(result.aborted),
          needsReviewDenied: Boolean(result.needsReviewDenied),
          targetShifted: Boolean(result.targetShifted),
          retryLoopDetected: Boolean(result.retryLoopDetected),
          screenChanged: result.screenChanged ?? null,
          diffScore: result.diffScore ?? null
        })
      }
  };
}

export function parseOpenAIServerMessage(raw: unknown): ParsedOpenAIEvent {
  const event: ParsedOpenAIEvent = {};
  if (!raw || typeof raw !== 'object') return event;
  const msg = raw as Record<string, unknown>;
  const type = String(msg.type ?? '');

  // Not at 'session.created': the server has not accepted our settings by then.
  if (type === 'session.updated') {
    event.sessionReady = true;
  } else if (type === 'input_audio_buffer.speech_started') {
    event.interrupted = true;
  } else if (type === 'response.created') {
    event.responseStarted = true;
  } else if (
    type === 'conversation.item.input_audio_transcription.delta' &&
    typeof msg.delta === 'string'
  ) {
    event.inputTranscript = msg.delta;
  } else if (type === 'response.output_audio.delta' && typeof msg.delta === 'string') {
    event.audioDelta = msg.delta;
  } else if (
    (type === 'response.output_text.delta' || type === 'response.output_audio_transcript.delta') &&
    typeof msg.delta === 'string'
  ) {
    event.textDelta = msg.delta;
  } else if (type === 'response.function_call_arguments.done') {
    const callId = typeof msg.call_id === 'string' ? msg.call_id : `oai-call-${Date.now()}`;
    const name = typeof msg.name === 'string' ? msg.name : '';
    let args: Record<string, unknown> = {};
    if (typeof msg.arguments === 'string') {
      try {
        const parsedArgs = JSON.parse(msg.arguments);
        if (parsedArgs && typeof parsedArgs === 'object') {
          args = parsedArgs as Record<string, unknown>;
        }
      } catch {
        args = {};
      }
    }
    event.toolCall = { callId, name, args };
  } else if (type === 'response.done') {
    event.turnComplete = true;
  } else if (type === 'error') {
    const errObj = msg.error as { message?: string; event_id?: string } | undefined;
    // Removing an old picture may fail when it is already gone.
    if (!errObj?.event_id?.startsWith(CLEANUP)) {
      event.errorMessage = errObj?.message ?? 'OpenAI Realtime error';
    }
  }

  return event;
}

export class OpenAIRealtimeClient implements RealtimeClient {
  readonly provider = 'openai' as const;
  readonly inputSampleRate = 24000;
  readonly outputSampleRate = 24000;

  private readonly apiKey: string;
  private readonly model: string;
  private readonly earMode: boolean;
  private readonly callbacks: RealtimeClientCallbacks;
  private voiceRepliesEnabled: boolean;
  private ws: WebSocket | null = null;
  private ready = false;
  private responding = false;
  /** Calls the model made and has no result for yet. */
  private readonly openCalls = new Set<string>();
  private wantsResponse = false;
  private frameSeq = 0;
  private frames: string[] = [];

  constructor(options: OpenAIRealtimeOptions) {
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.earMode = Boolean(options.earMode);
    this.voiceRepliesEnabled = options.voiceRepliesEnabled;
    this.callbacks = options.callbacks;
  }

  isConnected(): boolean {
    return this.ready && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  setVoiceRepliesEnabled(enabled: boolean): void {
    this.voiceRepliesEnabled = enabled;
    if (this.isConnected() && this.ws) {
      this.ws.send(JSON.stringify(buildOpenAISessionUpdateMessage(enabled, this.earMode)));
    }
  }

  connect(): Promise<void> {
    this.disconnect();
    const url = `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(this.model)}`;

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(url, {
        headers: { Authorization: `Bearer ${this.apiKey}` }
      });
      this.ws = ws;

      ws.on('open', () => {
        ws.send(JSON.stringify(buildOpenAISessionUpdateMessage(this.voiceRepliesEnabled, this.earMode)));
      });

      ws.on('message', (data) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(data.toString('utf8'));
        } catch {
          return;
        }

        const evt = parseOpenAIServerMessage(parsed);

        if (evt.sessionReady && !this.ready) {
          this.ready = true;
          if (!settled) {
            settled = true;
            resolve();
          }
          this.callbacks.onConnected();
        }

        if (evt.interrupted) {
          this.callbacks.onInterrupted();
        }

        if (evt.responseStarted) this.responding = true;

        if (evt.inputTranscript) this.callbacks.onInputTranscript?.(evt.inputTranscript);

        if (evt.toolCall) {
          this.openCalls.add(evt.toolCall.callId);
          this.callbacks.onToolCall(evt.toolCall);
        }

        if (evt.audioDelta && this.voiceRepliesEnabled) {
          this.callbacks.onAudioOutput(evt.audioDelta, this.outputSampleRate);
        }

        if (evt.textDelta) {
          this.callbacks.onTextOutput(evt.textDelta);
        }

        if (evt.turnComplete) {
          this.responding = false;
          this.respondWhenPossible();
          this.callbacks.onTurnComplete();
        }

        if (evt.errorMessage && this.replaceTranscriber(evt.errorMessage)) return;
        if (evt.errorMessage) {
          const error = new Error(evt.errorMessage);
          this.callbacks.onError(error);
          if (!settled) {
            settled = true;
            reject(error);
            ws.close();
          }
        }
      });

      ws.on('error', (err) => {
        const error = err instanceof Error ? err : new Error(String(err));
        if (!settled) {
          settled = true;
          reject(error);
        }
        this.callbacks.onError(error);
      });

      ws.on('close', (code, reasonBuf) => {
        const reason = reasonBuf?.toString('utf8') || `closed (${code})`;
        if (this.ws === ws) {
          this.ready = false;
          this.ws = null;
        }
        if (!settled) {
          settled = true;
          reject(new Error(`OpenAI Realtime closed before ready: ${reason}`));
        }
        this.callbacks.onDisconnected(reason);
      });
    });
  }

  /** A retired transcriber makes the server refuse all settings, so they are sent again with another. */
  private replaceTranscriber(error: string): boolean {
    const [used] = modelList.names('openai-realtime-transcribe');
    if (!used || !error.includes(used) || !isModelGone(error)) return false;
    modelList.markGone(used);
    this.ws?.send(JSON.stringify(buildOpenAISessionUpdateMessage(this.voiceRepliesEnabled, this.earMode)));
    return true;
  }

  disconnect(): void {
    this.ready = false;
    this.responding = false;
    this.wantsResponse = false;
    this.openCalls.clear();
    this.frames = [];
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  sendAudioChunk(pcm16Base64: string): void {
    if (!this.isConnected() || !this.ws) return;
    this.ws.send(JSON.stringify(buildOpenAIAudioAppendMessage(pcm16Base64)));
  }

  sendTextMessage(text: string): void {
    if (!this.isConnected() || !this.ws || !text.trim()) return;
    this.ws.send(
      JSON.stringify({
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: text.trim() }]
        }
      })
    );
    this.wantsResponse = true;
    this.respondWhenPossible();
  }

  sendScreenFrame(frame: ScreenFrame): void {
    if (!this.isConnected() || !this.ws) return;
    const id = `frame_${++this.frameSeq}`;
    this.ws.send(JSON.stringify(buildOpenAIImageFrameMessage(frame, id)));
    this.frames.push(id);
    while (this.frames.length > KEEP_FRAMES) {
      const old = this.frames.shift()!;
      this.ws.send(
        JSON.stringify({ type: 'conversation.item.delete', event_id: `${CLEANUP}${old}`, item_id: old })
      );
    }
  }

  sendToolResult(result: ToolExecutionResult): void {
    if (!this.isConnected() || !this.ws) return;
    this.ws.send(JSON.stringify(buildOpenAIToolResultMessage(result)));
    if (result.postFrame) this.sendScreenFrame(result.postFrame);
    this.openCalls.delete(result.callId);
    if (!result.quiet) this.wantsResponse = true;
    this.respondWhenPossible();
  }

  /** One response at a time, and only after every call of the last one has its result. */
  private respondWhenPossible(): void {
    if (!this.wantsResponse || this.responding || this.openCalls.size > 0 || !this.ws) return;
    this.wantsResponse = false;
    this.responding = true;
    this.ws.send(JSON.stringify({ type: 'response.create' }));
  }
}
