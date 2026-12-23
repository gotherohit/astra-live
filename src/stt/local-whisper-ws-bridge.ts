import { WebSocketServer, type WebSocket } from 'ws';
import { SttFallbackClient } from './fallback';
import { TurnListener } from './turn-listener';

export interface LocalWhisperWsBridgeOptions {
  /** Names the recogniser should expect. */
  vocabulary?: () => string;
  /** File name of the model in use; empty when unknown. */
  localModel?: () => string;
  /** Recognises commands that need no more words. */
  isLocalCommand?: (text: string) => boolean;
  /** True while a few more words could already start something. */
  wantsEarlyWords?: (text: string) => boolean;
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
  private readonly opts: LocalWhisperWsBridgeOptions;
  private wss: WebSocketServer | null = null;
  private boundPort: number | null = null;
  private whisperServerUrl = 'http://127.0.0.1:8178/inference';

  constructor(opts: LocalWhisperWsBridgeOptions = {}) {
    this.opts = opts;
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
    const client = new SttFallbackClient({
      backend: 'whisper-local',
      whisperServerUrl: this.whisperServerUrl,
      language: 'en',
      vocabulary: this.opts.vocabulary,
      localModel: this.opts.localModel
    });
    void client.warmUp().catch(() => {});
    const sendJson = (payload: Record<string, unknown>) => {
      if (socket.readyState !== 1) return;
      try {
        socket.send(JSON.stringify(payload));
      } catch {
        // the client went away
      }
    };
    const makeListener = (sampleRate: number) =>
      new TurnListener({
        sampleRate,
        transcribe: (pcm, signal, glance) => client.transcribePcm16(pcm, sampleRate, signal, glance),
        drafts: true,
        isLocalCommand: this.opts.isLocalCommand,
        wantsEarlyWords: this.opts.wantsEarlyWords,
        onSpeechStart: () => sendJson({ type: 'speech_start' }),
        onPartial: (text) => sendJson({ type: 'partial', text }),
        onFinal: (text) => sendJson({ type: 'final', text, is_final: true }),
        onUnheard: () => sendJson({ type: 'unheard' }),
        onDeadMic: () => sendJson({ type: 'dead_mic' }),
        onError: (err) => {
          console.error('[WhisperWS] Transcribe error:', err.message);
          sendJson({ type: 'error', message: err.message });
        }
      });
    let listener = makeListener(16000);

    socket.on('message', (data, isBinary) => {
      if (!isBinary) {
        try {
          const msg = JSON.parse(data.toString('utf8')) as { sample_rate?: number };
          if (typeof msg.sample_rate === 'number' && msg.sample_rate >= 8000) {
            listener.reset();
            listener = makeListener(msg.sample_rate);
          }
        } catch {
          // ignore non-JSON control text
        }
        return;
      }
      listener.push(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
    });

    socket.on('close', () => listener.reset());
  }
}
