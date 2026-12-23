import WebSocket from 'ws';
import type { ScreenFrame } from '../shared/types';
import { buildSystemPrompt, buildVoiceEarPrompt } from './prompt';
import { EAR_TOOLS, LIVE_TOOLS, toGeminiFunctionDeclarations } from './tools';
import type {
  RealtimeClient,
  RealtimeClientCallbacks,
  ToolCallRequest,
  ToolExecutionResult
} from './types';

export interface GeminiLiveOptions {
  apiKey: string;
  model: string;
  voiceRepliesEnabled: boolean;
  earMode?: boolean;
  callbacks: RealtimeClientCallbacks;
}

export interface ParsedGeminiEvent {
  setupComplete?: boolean;
  interrupted?: boolean;
  turnComplete?: boolean;
  toolCalls?: ToolCallRequest[];
  cancelledToolCallIds?: string[];
  audioChunks?: Array<{ pcm16Base64: string; sampleRate: number }>;
  textParts?: string[];
  inputTranscript?: string;
}

export function buildGeminiSetupMessage(
  model: string,
  voiceRepliesEnabled: boolean,
  earMode = false,
  /** False leaves out everything that an older model may reject. */
  extras = true
): Record<string, unknown> {
  const fullModel = model.startsWith('models/') ? model : `models/${model}`;
  const functionDeclarations = toGeminiFunctionDeclarations(earMode ? EAR_TOOLS : LIVE_TOOLS).map((tool) =>
    // Newer models carry on without waiting for a result unless told otherwise.
    extras && !earMode ? { ...tool, behavior: 'BLOCKING' } : tool
  );
  return {
    setup: {
      model: fullModel,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: 'Aoede'
            }
          }
        }
      },
      realtimeInputConfig: {
        automaticActivityDetection: {
          disabled: false,
          startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
          endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
          prefixPaddingMs: 300,
          // Long enough for a short pause in the middle of a request.
          silenceDurationMs: 700
        }
      },
      ...(extras
        ? {
            inputAudioTranscription: {},
            // Shown as a caption when spoken replies are off.
            outputAudioTranscription: {},
            // Without this, Google ends a session with audio and video after two minutes.
            contextWindowCompression: { slidingWindow: {} }
          }
        : {}),
      systemInstruction: {
        parts: [
          {
            text: earMode
              ? buildVoiceEarPrompt(voiceRepliesEnabled)
              : buildSystemPrompt(voiceRepliesEnabled)
          }
        ]
      },
      tools: [{ functionDeclarations }]
    }
  };
}

export function buildGeminiAudioChunkMessage(
  pcm16Base64: string,
  sampleRate = 16000
): Record<string, unknown> {
  return {
    realtimeInput: {
      audio: {
        mimeType: `audio/pcm;rate=${sampleRate}`,
        data: pcm16Base64
      }
    }
  };
}

export function buildGeminiImageFrameMessage(frame: ScreenFrame): Record<string, unknown> {
  return {
    realtimeInput: {
      video: {
        mimeType: 'image/jpeg',
        data: frame.jpegBase64
      }
    }
  };
}

export function buildGeminiToolResponseMessage(
  result: ToolExecutionResult
): Record<string, unknown> {
  return {
    toolResponse: {
      functionResponses: [
        {
          id: result.callId,
          name: result.name,
          // Otherwise the model reacts to the receipt, often by asking for the same thing again.
          ...(result.quiet ? { scheduling: 'SILENT' } : {}),
          response: {
            ok: result.ok,
            message: result.message,
            aborted: Boolean(result.aborted),
            needsReviewDenied: Boolean(result.needsReviewDenied),
            targetShifted: Boolean(result.targetShifted),
            retryLoopDetected: Boolean(result.retryLoopDetected),
            screenChanged: result.screenChanged ?? null,
            diffScore: result.diffScore ?? null
          }
        }
      ]
    }
  };
}

export function parseGeminiServerMessage(raw: unknown): ParsedGeminiEvent {
  const event: ParsedGeminiEvent = {};
  if (!raw || typeof raw !== 'object') return event;
  const msg = raw as Record<string, unknown>;

  if (msg.setupComplete !== undefined) {
    event.setupComplete = true;
  }

  const toolCall = msg.toolCall as { functionCalls?: Array<Record<string, unknown>> } | undefined;
  if (Array.isArray(toolCall?.functionCalls) && toolCall.functionCalls.length > 0) {
    event.toolCalls = toolCall.functionCalls.map((fc, idx) => ({
      callId: typeof fc.id === 'string' && fc.id ? fc.id : `gemini-call-${Date.now()}-${idx}`,
      name: String(fc.name ?? ''),
      args: (fc.args && typeof fc.args === 'object' ? fc.args : {}) as Record<string, unknown>
    }));
  }

  const cancel = msg.toolCallCancellation as { ids?: unknown[] } | undefined;
  if (Array.isArray(cancel?.ids) && cancel.ids.length > 0) {
    event.cancelledToolCallIds = cancel.ids.map((id) => String(id));
  }

  const serverContent = msg.serverContent as Record<string, unknown> | undefined;
  if (serverContent) {
    if (serverContent.interrupted === true) {
      event.interrupted = true;
    }
    if (serverContent.turnComplete === true) {
      event.turnComplete = true;
    }
    const heard = serverContent.inputTranscription as { text?: unknown } | undefined;
    if (typeof heard?.text === 'string' && heard.text) event.inputTranscript = heard.text;

    const said = serverContent.outputTranscription as { text?: unknown } | undefined;
    if (typeof said?.text === 'string' && said.text) event.textParts = [said.text];

    const modelTurn = serverContent.modelTurn as { parts?: Array<Record<string, unknown>> } | undefined;
    if (Array.isArray(modelTurn?.parts)) {
      const audioChunks: Array<{ pcm16Base64: string; sampleRate: number }> = [];
      const textParts: string[] = [];

      for (const part of modelTurn.parts) {
        if (typeof part.text === 'string' && part.text.trim()) {
          textParts.push(part.text);
        }
        const inlineData = part.inlineData as { mimeType?: string; data?: string } | undefined;
        if (
          inlineData &&
          typeof inlineData.mimeType === 'string' &&
          inlineData.mimeType.startsWith('audio/pcm') &&
          typeof inlineData.data === 'string'
        ) {
          const rateMatch = /rate=(\d+)/.exec(inlineData.mimeType);
          const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
          audioChunks.push({ pcm16Base64: inlineData.data, sampleRate });
        }
      }

      if (audioChunks.length > 0) event.audioChunks = audioChunks;
      if (textParts.length > 0) event.textParts = [...(event.textParts ?? []), ...textParts];
    }
  }

  return event;
}

export class GeminiLiveClient implements RealtimeClient {
  readonly provider = 'gemini' as const;
  readonly inputSampleRate = 16000;
  readonly outputSampleRate = 24000;

  private readonly apiKey: string;
  private readonly model: string;
  private readonly earMode: boolean;
  private readonly callbacks: RealtimeClientCallbacks;
  private voiceRepliesEnabled: boolean;
  private ws: WebSocket | null = null;
  private ready = false;
  private closeCode = 0;

  constructor(options: GeminiLiveOptions) {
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
  }

  async connect(): Promise<void> {
    try {
      await this.open(true);
    } catch (err) {
      // A model that does not know one of the newer options rejects the setup message (1007).
      if (this.closeCode !== 1007) throw err;
      await this.open(false);
    }
  }

  private open(extras: boolean): Promise<void> {
    this.disconnect();
    this.closeCode = 0;
    const url = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(this.apiKey)}`;

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.on('open', () => {
        const setup = buildGeminiSetupMessage(
          this.model,
          this.voiceRepliesEnabled,
          this.earMode,
          extras
        );
        ws.send(JSON.stringify(setup));
      });

      ws.on('message', (data) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(data.toString('utf8'));
        } catch {
          return;
        }

        const evt = parseGeminiServerMessage(parsed);

        if (evt.setupComplete) {
          this.ready = true;
          if (!settled) {
            settled = true;
            resolve();
          }
          this.callbacks.onConnected();
        }

        if (evt.inputTranscript) {
          this.callbacks.onInputTranscript?.(evt.inputTranscript);
        }

        if (evt.interrupted) {
          this.callbacks.onInterrupted();
        }

        if (evt.cancelledToolCallIds) {
          this.callbacks.onToolCallCancelled(evt.cancelledToolCallIds);
        }

        if (evt.toolCalls) {
          for (const call of evt.toolCalls) {
            this.callbacks.onToolCall(call);
          }
        }

        if (evt.audioChunks && this.voiceRepliesEnabled) {
          for (const chunk of evt.audioChunks) {
            this.callbacks.onAudioOutput(chunk.pcm16Base64, chunk.sampleRate);
          }
        }

        if (evt.textParts) {
          for (const text of evt.textParts) {
            this.callbacks.onTextOutput(text);
          }
        }

        if (evt.turnComplete) {
          this.callbacks.onTurnComplete();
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
          this.closeCode = code;
          reject(new Error(`Gemini Live closed before setup: ${reason}`));
          if (extras && code === 1007) return; // connect() tries again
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
    this.ws.send(JSON.stringify(buildGeminiAudioChunkMessage(pcm16Base64, this.inputSampleRate)));
  }

  sendTextMessage(text: string): void {
    if (!this.isConnected() || !this.ws || !text.trim()) return;
    this.ws.send(
      JSON.stringify({
        clientContent: {
          turns: [{ role: 'user', parts: [{ text: text.trim() }] }],
          turnComplete: true
        }
      })
    );
  }

  sendScreenFrame(frame: ScreenFrame): void {
    if (!this.isConnected() || !this.ws) return;
    this.ws.send(JSON.stringify(buildGeminiImageFrameMessage(frame)));
  }

  sendToolResult(result: ToolExecutionResult): void {
    if (!this.isConnected() || !this.ws) return;
    // Always send the fresh post-action screenshot before the tool response
    if (result.postFrame) {
      this.sendScreenFrame(result.postFrame);
    }
    this.ws.send(JSON.stringify(buildGeminiToolResponseMessage(result)));
  }
}
