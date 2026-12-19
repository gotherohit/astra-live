import { cleanWhisperTranscript } from './hallucination';
import { computePcm16Rms, encodePcm16ToWav } from './wav';

export type SttBackend = 'whisper-local' | 'groq' | 'openai';

export interface SttFallbackConfig {
  backend: SttBackend;
  /** Local whisper-server.exe endpoint (default http://127.0.0.1:8178/inference). */
  whisperServerUrl?: string;
  /** Groq API key for whisper-large-v3. */
  groqApiKey?: string | null;
  /** OpenAI API key for gpt-4o-transcribe. */
  openaiApiKey?: string | null;
  /** Optional language hint (e.g. 'en'). */
  language?: string;
}

export interface UtteranceBufferOptions {
  sampleRate?: number;
  /** Minimum RMS energy to treat a chunk as speech. Default 0.012. */
  speechRmsThreshold?: number;
  /** Trailing silence duration before flushing utterance in ms. Default 650ms. */
  silenceFlushMs?: number;
  /** Minimum total speech duration before sending to STT in ms. Default 280ms. */
  minSpeechMs?: number;
  /** Maximum utterance duration before forced flush in ms. Default 12000ms. */
  maxUtteranceMs?: number;
}

/**
 * Accumulates PCM16 chunks into speech utterances using RMS energy VAD,
 * skipping silent periods and flushing complete utterances for STT fallback.
 */
export class UtteranceBuffer {
  private readonly sampleRate: number;
  private readonly speechRmsThreshold: number;
  private readonly silenceFlushMs: number;
  private readonly minSpeechMs: number;
  private readonly maxUtteranceMs: number;

  private chunks: Uint8Array[] = [];
  private totalBytes = 0;
  private speechMs = 0;
  private trailingSilenceMs = 0;
  private inSpeech = false;
  private noiseFloor = 0.004;

  constructor(options: UtteranceBufferOptions = {}) {
    this.sampleRate = options.sampleRate ?? 16000;
    this.speechRmsThreshold = options.speechRmsThreshold ?? 0.012;
    this.silenceFlushMs = options.silenceFlushMs ?? 650;
    this.minSpeechMs = options.minSpeechMs ?? 280;
    this.maxUtteranceMs = options.maxUtteranceMs ?? 12000;
  }

  /**
   * Feeds a PCM16 chunk. Returns the concatenated PCM16 utterance when ready to transcribe,
   * or null if still accumulating or silent.
   */
  push(pcm16Chunk: Uint8Array): Uint8Array | null {
    const chunkMs = (pcm16Chunk.byteLength / 2 / this.sampleRate) * 1000;
    const rms = computePcm16Rms(pcm16Chunk);
    const adaptiveThreshold = Math.max(this.speechRmsThreshold, this.noiseFloor * 2.4);
    const isSpeech = rms >= adaptiveThreshold;

    if (!this.inSpeech) {
      if (!isSpeech) {
        this.noiseFloor = Math.max(0.002, Math.min(0.035, this.noiseFloor * 0.92 + rms * 0.08));
        return null;
      }
      this.inSpeech = true;
      this.chunks = [pcm16Chunk];
      this.totalBytes = pcm16Chunk.byteLength;
      this.speechMs = chunkMs;
      this.trailingSilenceMs = 0;
      return null;
    }

    this.chunks.push(pcm16Chunk);
    this.totalBytes += pcm16Chunk.byteLength;

    if (isSpeech) {
      this.speechMs += chunkMs;
      this.trailingSilenceMs = 0;
    } else {
      this.trailingSilenceMs += chunkMs;
    }

    const totalMs = (this.totalBytes / 2 / this.sampleRate) * 1000;
    if (this.trailingSilenceMs >= this.silenceFlushMs || totalMs >= this.maxUtteranceMs) {
      return this.flush();
    }

    return null;
  }

  flush(): Uint8Array | null {
    if (!this.inSpeech || this.speechMs < this.minSpeechMs || this.totalBytes === 0) {
      this.reset();
      return null;
    }

    const merged = new Uint8Array(this.totalBytes);
    let offset = 0;
    for (const c of this.chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    this.reset();
    return merged;
  }

  reset(): void {
    this.chunks = [];
    this.totalBytes = 0;
    this.speechMs = 0;
    this.trailingSilenceMs = 0;
    this.inSpeech = false;
  }
}

export class SttFallbackClient {
  private readonly config: SttFallbackConfig;

  constructor(config: SttFallbackConfig) {
    this.config = config;
  }

  async transcribePcm16(pcm16: Uint8Array, sampleRate = 16000): Promise<string | null> {
    if (pcm16.byteLength === 0) return null;
    // Drop near-silent buffers before hitting Whisper so background hum never triggers hallucinations
    if (computePcm16Rms(pcm16) < 0.007) return null;
    const wav = encodePcm16ToWav(pcm16, sampleRate);
    const raw = await this.sendWav(wav);
    return cleanWhisperTranscript(raw);
  }

  private async sendWav(wavBuffer: Buffer): Promise<string> {
    const form = new FormData();
    const blob = new Blob([new Uint8Array(wavBuffer)], { type: 'audio/wav' });
    form.append('file', blob, 'audio.wav');

    if (this.config.language) {
      form.append('language', this.config.language);
    }
    form.append('temperature', '0.0');

    if (this.config.backend === 'whisper-local') {
      const url = this.config.whisperServerUrl ?? 'http://127.0.0.1:8178/inference';
      form.append('response_format', 'json');
      const res = await fetch(url, { method: 'POST', body: form });
      if (!res.ok) {
        throw new Error(`Local whisper-server returned ${res.status}`);
      }
      const json = (await res.json()) as { text?: string };
      return json.text ?? '';
    }

    if (this.config.backend === 'groq') {
      if (!this.config.groqApiKey) {
        throw new Error('Groq API key not configured');
      }
      form.append('model', 'whisper-large-v3-turbo');
      const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.config.groqApiKey}` },
        body: form
      });
      if (!res.ok) {
        throw new Error(`Groq STT returned ${res.status}`);
      }
      const json = (await res.json()) as { text?: string };
      return json.text ?? '';
    }

    if (!this.config.openaiApiKey) {
      throw new Error('OpenAI API key not configured');
    }
    form.append('model', 'gpt-4o-transcribe');
    const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.config.openaiApiKey}` },
      body: form
    });
    if (!res.ok) {
      throw new Error(`OpenAI STT returned ${res.status}`);
    }
    const json = (await res.json()) as { text?: string };
    return json.text ?? '';
  }
}
