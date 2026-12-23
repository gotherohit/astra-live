import { modelList, type ModelRole } from '../config/model-list';
import { cleanWhisperTranscript } from './hallucination';
import { isVocabularyEcho } from './vocabulary';
import { computePcm16Rms, encodePcm16ToWav } from './wav';

const REQUEST_TIMEOUT_MS = 20000;
/** How much audio the encoder gets at least, in 20 ms steps. */
const SHORT_STEPS = 512;
const GLANCE_STEPS = 256;
/** Loudest 30 ms below this is silence. A quiet voice is well above it. */
const SILENCE_LEVEL = 0.0025;

/** Judged on the loudest moment: averaging in the pauses would drop soft speech. */
function hasSound(pcm16: Uint8Array, sampleRate: number): boolean {
  const step = Math.max(2, Math.round(sampleRate * 0.03) * 2);
  for (let i = 0; i < pcm16.byteLength; i += step) {
    if (computePcm16Rms(pcm16.subarray(i, i + step)) > SILENCE_LEVEL) return true;
  }
  return false;
}

/** "Open Notepad. Open Notepad. Open Notepad." */
export function repeatsItself(text: string): boolean {
  const words = text.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, ' ').trim().split(/\s+/);
  for (let size = 2; size <= words.length / 2; size++) {
    const unit = words.slice(-size).join(' ');
    if (words.slice(-2 * size, -size).join(' ') === unit) return true;
  }
  return false;
}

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
  /** Name of the local model, read for every request; empty when unknown. */
  localModel?: () => string;
  /** Names the recogniser should expect, read for every request. */
  vocabulary?: () => string;
}

export class SttFallbackClient {
  private readonly config: SttFallbackConfig;

  constructor(config: SttFallbackConfig) {
    this.config = config;
  }

  async transcribePcm16(
    pcm16: Uint8Array,
    sampleRate = 16000,
    signal?: AbortSignal,
    /** A first impression of unfinished speech: quicker, less exact. */
    glance = false
  ): Promise<string | null> {
    if (pcm16.byteLength === 0 || !hasSound(pcm16, sampleRate)) return null;
    const wav = encodePcm16ToWav(pcm16, sampleRate);
    const vocabulary = this.config.vocabulary?.() ?? '';
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const seconds = pcm16.byteLength / 2 / sampleRate;
    // A shorter window is much faster, but tiny models then start repeating themselves.
    const short =
      this.config.backend === 'whisper-local' &&
      seconds < 9 &&
      /base|small|medium|large/i.test(this.config.localModel?.() ?? '');
    let raw = await this.sendWav(wav, vocabulary, stop, short ? seconds : 0, glance ? GLANCE_STEPS : SHORT_STEPS);
    // Too little context can make the model loop or drop everything: use the full window then.
    if (short && !glance && (!raw.trim() || repeatsItself(raw))) raw = await this.sendWav(wav, vocabulary, stop, 0);
    if (vocabulary && isVocabularyEcho(raw, vocabulary)) return null;
    return cleanWhisperTranscript(raw);
  }

  /** Loads the local model into memory, so the first request is not the slow one. */
  async warmUp(): Promise<void> {
    if (this.config.backend !== 'whisper-local') return;
    const second = encodePcm16ToWav(new Uint8Array(32000), 16000);
    await this.sendWav(second, this.config.vocabulary?.() ?? '', AbortSignal.timeout(REQUEST_TIMEOUT_MS), 1);
  }

  /** `shortSeconds` above 0 limits the local model to about that much audio. */
  private async sendWav(
    wavBuffer: Buffer,
    vocabulary: string,
    signal: AbortSignal,
    shortSeconds: number,
    minSteps = SHORT_STEPS
  ): Promise<string> {
    const form = new FormData();
    const blob = new Blob([new Uint8Array(wavBuffer)], { type: 'audio/wav' });
    form.append('file', blob, 'audio.wav');

    if (this.config.language) {
      form.append('language', this.config.language);
    }
    form.append('temperature', '0.0');
    if (vocabulary) form.append('prompt', vocabulary);

    if (this.config.backend === 'whisper-local') {
      const url = this.config.whisperServerUrl ?? 'http://127.0.0.1:8178/inference';
      form.append('response_format', 'json');
      if (shortSeconds > 0) {
        // The encoder makes 50 steps per second and always works on 1500 (30 s) by default.
        const steps = Math.ceil(((shortSeconds + 1) * 50) / 64) * 64;
        form.append('audio_ctx', String(Math.max(minSteps, steps)));
        form.append('temperature_inc', '0');
      }
      const res = await fetch(url, { method: 'POST', body: form, signal });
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
      return await this.transcribeOnline('groq-stt', 'Groq', 'https://api.groq.com/openai/v1/audio/transcriptions', this.config.groqApiKey, form, signal);
    }

    if (!this.config.openaiApiKey) {
      throw new Error('OpenAI API key not configured');
    }
    return await this.transcribeOnline('openai-stt', 'OpenAI', 'https://api.openai.com/v1/audio/transcriptions', this.config.openaiApiKey, form, signal);
  }

  private transcribeOnline(
    role: ModelRole,
    label: string,
    url: string,
    apiKey: string,
    form: FormData,
    signal: AbortSignal | undefined
  ): Promise<string> {
    return modelList.use(role, apiKey, async (model) => {
      form.set('model', model);
      const res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal });
      if (!res.ok) {
        const why = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
        throw new Error(`${label} STT HTTP ${res.status}${why ? `: ${why}` : ''}`);
      }
      return ((await res.json()) as { text?: string }).text ?? '';
    });
  }
}
