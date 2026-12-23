import WebSocket from 'ws';
import { cleanWhisperTranscript } from '../stt/hallucination';

export interface WhisperWsEarOptions {
  wsUrl: string;
  onConnected: () => void;
  onPartial: (text: string) => void;
  onTranscript: (text: string) => void;
  onDisconnected: (reason: string) => void;
  onError: (err: Error) => void;
  onSpeechStart?: () => void;
  onUnheard?: () => void;
  onDeadMic?: () => void;
}

/**
 * Real-time Local Whisper Streaming WebSocket Ear.
 * Streams raw 16 kHz PCM16 frames continuously over ws://127.0.0.1:...
 * (compatible with WhisperLive / WhisperLiveKit / faster-whisper WS servers),
 * surfacing live partial captions as you speak and committing final utterances
 * directly to the active Action Brain with zero cloud quota.
 */
export class WhisperWsEarSession {
  readonly sampleRate = 16000;
  private readonly opts: WhisperWsEarOptions;
  private ws: WebSocket | null = null;
  private active = false;
  private lastPartial = '';

  constructor(opts: WhisperWsEarOptions) {
    this.opts = opts;
  }

  isActive(): boolean {
    return this.active && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  async connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(this.opts.wsUrl);
      this.ws = ws;

      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.close();
          } catch {
            // ignore
          }
          reject(
            new Error(
              `Local Whisper WebSocket not reachable at ${this.opts.wsUrl}. Start your streaming Whisper WS server or switch Ear to Local Whisper / Groq STT.`
            )
          );
        }
      }, 3500);

      ws.once('open', () => {
        clearTimeout(timeout);
        settled = true;
        this.active = true;
        this.lastPartial = '';
        // Send lightweight session config header understood by common local WS servers
        try {
          ws.send(
            JSON.stringify({
              type: 'config',
              sample_rate: this.sampleRate,
              encoding: 'pcm_s16le',
              channels: 1,
              language: 'en'
            })
          );
        } catch {
          // ignore if server only accepts raw binary frames
        }
        this.opts.onConnected();
        resolve();
      });

      ws.on('message', (data: WebSocket.RawData) => {
        this.handleMessage(data);
      });

      ws.on('error', (err) => {
        clearTimeout(timeout);
        if (!settled) {
          settled = true;
          reject(
            new Error(
              `Local Whisper WebSocket error (${this.opts.wsUrl}): ${err.message}`
            )
          );
        } else if (this.active) {
          this.opts.onError(err);
        }
      });

      ws.on('close', (_code, reasonBuf) => {
        clearTimeout(timeout);
        const wasActive = this.active;
        this.active = false;
        this.ws = null;
        if (wasActive) {
          const reason = reasonBuf?.toString('utf8') || 'Whisper WebSocket closed';
          this.opts.onDisconnected(reason);
        }
      });
    });
  }

  pushAudioBase64(pcm16Base64: string): void {
    if (!this.isActive() || !this.ws) return;
    try {
      const pcm = Buffer.from(pcm16Base64, 'base64');
      this.ws.send(pcm);
    } catch {
      // ignore transient socket errors
    }
  }

  stop(): void {
    this.active = false;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  private handleMessage(raw: WebSocket.RawData): void {
    const text = typeof raw === 'string' ? raw : raw.toString('utf8');
    if (!text.trim()) return;

    try {
      const msg = JSON.parse(text) as Record<string, unknown>;

      // WhisperLiveKit format: { lines: [{ text }], buffer_transcription }
      if (typeof msg.buffer_transcription === 'string' && msg.buffer_transcription.trim()) {
        const partial = msg.buffer_transcription.trim();
        if (partial !== this.lastPartial) {
          this.lastPartial = partial;
          this.opts.onPartial(partial);
        }
      }

      const type = typeof msg.type === 'string' ? msg.type.toLowerCase() : '';
      if (type === 'error' && typeof msg.message === 'string') {
        this.opts.onError(new Error(msg.message));
        return;
      }
      if (type === 'speech_start') return this.opts.onSpeechStart?.();
      if (type === 'unheard') return this.opts.onUnheard?.();
      if (type === 'dead_mic') return this.opts.onDeadMic?.();
      const isFinal =
        msg.is_final === true ||
        msg.final === true ||
        type === 'final' ||
        type === 'transcript' ||
        type === 'completed';
      const isPartial =
        type === 'partial' ||
        type === 'interim' ||
        typeof msg.partial === 'string';

      const payloadText =
        typeof msg.text === 'string'
          ? msg.text
          : typeof msg.transcript === 'string'
            ? msg.transcript
            : typeof msg.partial === 'string'
              ? msg.partial
              : '';

      if (isPartial && payloadText.trim()) {
        const partial = payloadText.trim();
        if (partial !== this.lastPartial) {
          this.lastPartial = partial;
          this.opts.onPartial(partial);
        }
        return;
      }

      if (isFinal && payloadText.trim()) {
        this.lastPartial = '';
        const cleaned = cleanWhisperTranscript(payloadText);
        if (cleaned) {
          this.opts.onTranscript(cleaned);
        }
        return;
      }

      // WhisperLive format: { segments: [{ text, completed }] }
      if (Array.isArray(msg.segments) && msg.segments.length > 0) {
        const last = msg.segments[msg.segments.length - 1] as {
          text?: string;
          completed?: boolean;
        };
        if (typeof last?.text === 'string' && last.text.trim()) {
          if (last.completed) {
            const cleaned = cleanWhisperTranscript(last.text);
            if (cleaned) this.opts.onTranscript(cleaned);
          } else {
            this.opts.onPartial(last.text.trim());
          }
        }
      }
    } catch {
      // Plain text frame fallback
      const cleaned = cleanWhisperTranscript(text);
      if (cleaned) this.opts.onTranscript(cleaned);
    }
  }
}
