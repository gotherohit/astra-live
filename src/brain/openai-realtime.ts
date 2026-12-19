import WebSocket from 'ws';
import type { ScreenFrame } from '../shared/types';
import { buildSystemPrompt, buildVoiceEarPrompt } from './prompt';
import { DESKTOP_TOOLS, EAR_TOOLS, toOpenAIRealtimeTools } from './tools';
import type {
  RealtimeClient,
  RealtimeClientCallbacks,
  ToolCallRequest,
  ToolExecutionResult
} from './types';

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
}

export function buildOpenAISessionUpdateMessage(
  voiceRepliesEnabled: boolean,
  earMode = false
): Record<string, unknown> {
  return {
    type: 'session.update',
    session: {
      modalities: voiceRepliesEnabled ? ['audio', 'text'] : ['text'],
      instructions: earMode
        ? buildVoiceEarPrompt(voiceRepliesEnabled)
        : buildSystemPrompt(voiceRepliesEnabled),
      voice: 'alloy',
      input_audio_format: 'pcm16',
      output_audio_format: 'pcm16',
      turn_detection: {
        type: 'server_vad',
        threshold: 0.55,
        prefix_padding_ms: 250,
        silence_duration_ms: 450,
        interrupt_response: true
      },
      tools: toOpenAIRealtimeTools(earMode ? EAR_TOOLS : DESKTOP_TOOLS),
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

export function buildOpenAIImageFrameMessage(frame: ScreenFrame): Record<string, unknown> {
  return {
    type: 'conversation.item.create',
    item: {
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

export function buildOpenAIToolResultMessages(
  result: ToolExecutionResult
): Array<Record<string, unknown>> {
  const messages: Array<Record<string, unknown>> = [
    {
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
    }
  ];

  if (result.postFrame) {
    messages.push(buildOpenAIImageFrameMessage(result.postFrame));
  }

  messages.push({ type: 'response.create' });
  return messages;
}

export function parseOpenAIServerMessage(raw: unknown): ParsedOpenAIEvent {
  const event: ParsedOpenAIEvent = {};
  if (!raw || typeof raw !== 'object') return event;
  const msg = raw as Record<string, unknown>;
  const type = String(msg.type ?? '');

  if (type === 'session.created' || type === 'session.updated') {
    event.sessionReady = true;
  } else if (type === 'input_audio_buffer.speech_started') {
    event.interrupted = true;
  } else if (type === 'response.audio.delta' && typeof msg.delta === 'string') {
    event.audioDelta = msg.delta;
  } else if (
    (type === 'response.text.delta' || type === 'response.audio_transcript.delta') &&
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
    const errObj = msg.error as { message?: string } | undefined;
    event.errorMessage = errObj?.message ?? 'OpenAI Realtime error';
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
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'OpenAI-Beta': 'realtime=v1'
        }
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

        if (evt.toolCall) {
          this.callbacks.onToolCall(evt.toolCall);
        }

        if (evt.audioDelta && this.voiceRepliesEnabled) {
          this.callbacks.onAudioOutput(evt.audioDelta, this.outputSampleRate);
        }

        if (evt.textDelta) {
          this.callbacks.onTextOutput(evt.textDelta);
        }

        if (evt.turnComplete) {
          this.callbacks.onTurnComplete();
        }

        if (evt.errorMessage) {
          this.callbacks.onError(new Error(evt.errorMessage));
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
        this.ready = false;
        this.ws = null;
        if (!settled) {
          settled = true;
          reject(new Error(`OpenAI Realtime closed before ready: ${reason}`));
        }
        this.callbacks.onDisconnected(reason);
      });
    });
  }

  disconnect(): void {
    this.ready = false;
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
    this.ws.send(JSON.stringify({ type: 'response.create' }));
  }

  sendScreenFrame(frame: ScreenFrame): void {
    if (!this.isConnected() || !this.ws) return;
    this.ws.send(JSON.stringify(buildOpenAIImageFrameMessage(frame)));
  }

  sendToolResult(result: ToolExecutionResult): void {
    if (!this.isConnected() || !this.ws) return;
    for (const msg of buildOpenAIToolResultMessages(result)) {
      this.ws.send(JSON.stringify(msg));
    }
  }
}
