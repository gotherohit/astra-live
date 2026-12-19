import { WebSocketServer, type WebSocket } from 'ws';
import { SttFallbackClient } from './fallback';
import { computePcm16Rms } from './wav';

export interface LocalWhisperWsBridgeOptions {
  /** Minimum RMS energy to detect speech. Default 0.015. */
  speechRmsThreshold?: number;
  /** Interval in ms between live partial preview transcriptions. Default 550ms. */
  partialIntervalMs?: number;
  /** Trailing silence in ms before committing a final utterance. Default 550ms. */
  silenceFlushMs?: number;
  /** Minimum total speech duration in ms to transcribe. Default 260ms. */
  minSpeechMs?: number;
  /** Maximum utterance duration in ms before forced flush. Default 12000ms. */
  maxUtteranceMs?: number;
}

function parseLocalWsUrl(wsUrl: string): { host: string; port: number; isLocal: boolean } {
  try {
    const u = new URL(wsUrl);
    const host = u.hostname || '127.0.0.1';
    const isLocal = host === '127.0.0.1' || host === 'localhost' || host === '::1';
    const port = u.port ? Number(u.port) : 8179;
    return { host, port, isLocal };
  } catch {
    return { host: '127.0.0.1', port: 8179, isLocal: true };
  }
}

/**
 * Built-in Local Whisper Streaming WebSocket Bridge.
 * Runs right inside Astra Live's main process (zero extra setup / zero Python):
 * accepts continuous 16 kHz PCM16 frames over ws://127.0.0.1:8179/ws, emits live
 * `{ type: "partial", text }` previews as you speak, and commits `{ type: "final", text }`
 * on pause by forwarding audio to Astra Live's managed `whisper-server.exe`.
 */
export class LocalWhisperWsBridge {
  private readonly opts: Required<LocalWhisperWsBridgeOptions>;
  private wss: WebSocketServer | null = null;
  private boundPort: number | null = null;
  private whisperServerUrl = 'http://127.0.0.1:8178/inference';

  constructor(opts: LocalWhisperWsBridgeOptions = {}) {
    this.opts = {
      speechRmsThreshold: opts.speechRmsThreshold ?? 0.008,
      partialIntervalMs: opts.partialIntervalMs ?? 900,
      silenceFlushMs: opts.silenceFlushMs ?? 550,
      minSpeechMs: opts.minSpeechMs ?? 140,
      maxUtteranceMs: opts.maxUtteranceMs ?? 12000
    };
  }

  isRunning(): boolean {
    return this.wss !== null;
  }

  getPort(): number | null {
    return this.boundPort;
  }

  /**
   * Starts the built-in WS bridge if `wsUrl` targets localhost and no server is already bound.
   * If an external WS server is already listening on that port (EADDRINUSE), resolves cleanly
   * so the client connects to the user's external server instead.
   */
  async ensureStarted(wsUrl: string, whisperServerUrl: string): Promise<number | null> {
    this.whisperServerUrl = whisperServerUrl;
    const { host, port, isLocal } = parseLocalWsUrl(wsUrl);
    if (!isLocal) return null;

    if (this.wss && this.boundPort === port) {
      return this.boundPort;
    }

    this.stop();

    return new Promise((resolve) => {
      const wss = new WebSocketServer({ host, port });

      wss.once('listening', () => {
        this.wss = wss;
        const addr = wss.address();
        this.boundPort = typeof addr === 'object' && addr ? addr.port : port;
        wss.on('connection', (socket) => this.handleConnection(socket));
        resolve(this.boundPort);
      });

      wss.once('error', (err: NodeJS.ErrnoException) => {
        try {
          wss.close();
        } catch {
          // ignore
        }
        // EADDRINUSE means an external WS server is already running on that port — allow connecting to it
        if (err.code === 'EADDRINUSE') {
          resolve(port);
        } else {
          resolve(null);
        }
      });
    });
  }

  stop(): void {
    if (this.wss) {
      try {
        this.wss.close();
      } catch {
        // ignore
      }
      this.wss = null;
      this.boundPort = null;
    }
  }

  private handleConnection(socket: WebSocket): void {
    let sampleRate = 16000;
    let preRoll: Buffer[] = [];
    let chunks: Buffer[] = [];
    let totalBytes = 0;
    let speechMs = 0;
    let trailingSilenceMs = 0;
    let inSpeech = false;
    let noiseFloor = 0.004;
    let lastPartialAt = 0;
    let partialInFlight = false;
    let lastPartialText = '';
    let utteranceSeq = 0;

    const resetBuffer = () => {
      preRoll = [];
      chunks = [];
      totalBytes = 0;
      speechMs = 0;
      trailingSilenceMs = 0;
      inSpeech = false;
      lastPartialText = '';
      utteranceSeq++;
    };

    const sendJson = (payload: Record<string, unknown>) => {
      if (socket.readyState === 1) {
        try {
          socket.send(JSON.stringify(payload));
        } catch {
          // ignore
        }
      }
    };

    const transcribeSnapshot = async (pcm: Uint8Array, isFinal: boolean, seq: number) => {
      const client = new SttFallbackClient({
        backend: 'whisper-local',
        whisperServerUrl: this.whisperServerUrl,
        language: 'en'
      });
      try {
        const text = await client.transcribePcm16(pcm, sampleRate);
        if (!text) return;
        if (isFinal) {
          console.log(`[WhisperWS] Final: "${text}"`);
          sendJson({ type: 'final', text, is_final: true });
        } else if (seq === utteranceSeq && text !== lastPartialText) {
          lastPartialText = text;
          sendJson({ type: 'partial', text });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[WhisperWS] Transcribe error:`, msg);
        if (isFinal) {
          sendJson({
            type: 'error',
            message: msg
          });
        }
      }
    };

    socket.on('message', (data, isBinary) => {
      if (!isBinary) {
        try {
          const msg = JSON.parse(data.toString('utf8')) as { sample_rate?: number };
          if (typeof msg.sample_rate === 'number' && msg.sample_rate >= 8000) {
            sampleRate = msg.sample_rate;
          }
        } catch {
          // ignore non-JSON control text
        }
        return;
      }

      const pcm = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      if (pcm.byteLength === 0) return;

      const chunkMs = (pcm.byteLength / 2 / sampleRate) * 1000;
      const rms = computePcm16Rms(pcm);
      // Adaptive noise-floor threshold: automatically rises above fan/AC/room noise
      // so background hum never blocks trailing-silence detection or triggers phantom speech.
      const adaptiveThreshold = Math.max(this.opts.speechRmsThreshold, noiseFloor * 2.4);
      const isSpeech = rms >= adaptiveThreshold;

      if (!inSpeech) {
        if (!isSpeech) {
          noiseFloor = Math.max(0.002, Math.min(0.035, noiseFloor * 0.92 + rms * 0.08));
          preRoll.push(pcm);
          if (preRoll.length > 3) preRoll.shift();
          return;
        }
        inSpeech = true;
        chunks = [...preRoll, pcm];
        totalBytes = chunks.reduce((acc, b) => acc + b.byteLength, 0);
        preRoll = [];
        speechMs = chunkMs;
        trailingSilenceMs = 0;
        lastPartialAt = Date.now();
        return;
      }

      chunks.push(pcm);
      totalBytes += pcm.byteLength;

      if (isSpeech) {
        speechMs += chunkMs;
        trailingSilenceMs = 0;
      } else {
        trailingSilenceMs += chunkMs;
      }

      const totalMs = (totalBytes / 2 / sampleRate) * 1000;
      const shouldFlush =
        trailingSilenceMs >= this.opts.silenceFlushMs || totalMs >= this.opts.maxUtteranceMs;

      if (shouldFlush) {
        if (speechMs >= this.opts.minSpeechMs && totalBytes > 0) {
          const merged = Buffer.concat(chunks, totalBytes);
          const seq = utteranceSeq;
          resetBuffer();
          void transcribeSnapshot(merged, true, seq);
        } else {
          resetBuffer();
        }
        return;
      }

      // Only emit live rolling partial captions on longer utterances (>= 1.3s) so short commands
      // like "Open Chrome" never queue behind an in-flight partial on CPU whisper-server.
      const now = Date.now();
      if (
        !partialInFlight &&
        speechMs >= 1300 &&
        now - lastPartialAt >= this.opts.partialIntervalMs
      ) {
        lastPartialAt = now;
        partialInFlight = true;
        const seq = utteranceSeq;
        const snapshot = Buffer.concat(chunks, totalBytes);
        void transcribeSnapshot(snapshot, false, seq).finally(() => {
          partialInFlight = false;
        });
      }
    });

    socket.on('close', () => {
      resetBuffer();
    });
  }
}
