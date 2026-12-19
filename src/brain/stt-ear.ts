import { SttFallbackClient, UtteranceBuffer, type SttBackend } from '../stt';

export interface SttEarOptions {
  backend: SttBackend;
  whisperServerUrl?: string;
  groqApiKey?: string | null;
  openaiApiKey?: string | null;
  onTranscript: (text: string) => void;
  onStatus: (text: string) => void;
  onError: (err: Error) => void;
}

/**
 * Quota-free Voice Ear powered by UtteranceBuffer (RMS VAD) + SttFallbackClient
 * (local whisper-server.exe, Groq whisper-large-v3, or OpenAI gpt-4o-transcribe).
 * Works directly with ChatGPT Sub (Codex), Antigravity, or Gemini Vision brains
 * with zero Gemini Live WebSocket quota.
 */
export class SttEarSession {
  readonly sampleRate = 16000;
  private readonly client: SttFallbackClient;
  private readonly vad: UtteranceBuffer;
  private readonly opts: SttEarOptions;
  private active = false;
  private transcribing = false;

  constructor(opts: SttEarOptions) {
    this.opts = opts;
    this.client = new SttFallbackClient({
      backend: opts.backend,
      whisperServerUrl: opts.whisperServerUrl,
      groqApiKey: opts.groqApiKey,
      openaiApiKey: opts.openaiApiKey,
      language: 'en'
    });
    this.vad = new UtteranceBuffer({
      sampleRate: this.sampleRate,
      speechRmsThreshold: 0.008,
      silenceFlushMs: 550,
      minSpeechMs: 140,
      maxUtteranceMs: 12000
    });
  }

  isActive(): boolean {
    return this.active;
  }

  start(): void {
    this.active = true;
    this.vad.reset();
  }

  stop(): void {
    this.active = false;
    this.vad.reset();
  }

  pushAudioBase64(pcm16Base64: string): void {
    if (!this.active) return;
    const pcm = Buffer.from(pcm16Base64, 'base64');
    const utterance = this.vad.push(pcm);
    if (!utterance) return;
    void this.transcribeUtterance(utterance);
  }

  private async transcribeUtterance(utterance: Uint8Array): Promise<void> {
    if (!this.active || this.transcribing) return;
    this.transcribing = true;
    try {
      this.opts.onStatus('Transcribing…');
      const text = await this.client.transcribePcm16(utterance, this.sampleRate);
      if (this.active && text) {
        this.opts.onTranscript(text);
      }
    } catch (err) {
      if (this.active) {
        this.opts.onError(err instanceof Error ? err : new Error(String(err)));
      }
    } finally {
      this.transcribing = false;
    }
  }
}
