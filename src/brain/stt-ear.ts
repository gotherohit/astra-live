import { listOpenWindows } from '../driver/windows-win32';
import { buildVocabulary, SttFallbackClient, TurnListener, type SttBackend } from '../stt';
import { mayStillStartEarly } from './early-start';
import { matchFastLocalIntent } from './fast-intent';

export interface SttEarOptions {
  backend: SttBackend;
  whisperServerUrl?: string;
  /** File name of the local model, when Astra Live started the server itself. */
  whisperModel?: () => string;
  groqApiKey?: string | null;
  openaiApiKey?: string | null;
  onTranscript: (text: string) => void;
  onStatus: (text: string) => void;
  onError: (err: Error) => void;
  onPartial?: (text: string) => void;
  onSpeechStart?: () => void;
  onUnheard?: () => void;
  onDeadMic?: () => void;
}

/** Window titles stay on this computer: only local recognition gets them. */
export function localVocabulary(): string {
  return buildVocabulary(listOpenWindows(8).map((w) => w.title));
}

/**
 * Quota-free Voice Ear: TurnListener finds each request and SttFallbackClient
 * (local whisper-server.exe, Groq or OpenAI) turns it into text.
 */
export class SttEarSession {
  readonly sampleRate = 16000;
  private readonly listener: TurnListener;
  private readonly client: SttFallbackClient;
  private active = false;

  constructor(opts: SttEarOptions) {
    const local = opts.backend === 'whisper-local';
    const cloudVocabulary = buildVocabulary();
    const client = new SttFallbackClient({
      backend: opts.backend,
      whisperServerUrl: opts.whisperServerUrl,
      groqApiKey: opts.groqApiKey,
      openaiApiKey: opts.openaiApiKey,
      language: 'en',
      localModel: opts.whisperModel,
      vocabulary: local ? localVocabulary : () => cloudVocabulary
    });
    this.client = client;
    this.listener = new TurnListener({
      sampleRate: this.sampleRate,
      transcribe: (pcm, signal, glance) => client.transcribePcm16(pcm, this.sampleRate, signal, glance),
      drafts: local,
      isLocalCommand: (text) => matchFastLocalIntent(text) !== null,
      wantsEarlyWords: mayStillStartEarly,
      onSpeechStart: () => {
        opts.onStatus('Hearing you…');
        opts.onSpeechStart?.();
      },
      onPartial: opts.onPartial,
      onFinal: opts.onTranscript,
      onUnheard: opts.onUnheard,
      onError: opts.onError,
      onDeadMic: opts.onDeadMic
    });
  }

  isActive(): boolean {
    return this.active;
  }

  start(): void {
    this.listener.reset();
    this.active = true;
    void this.client.warmUp().catch(() => {}); // the first request reports problems
  }

  stop(): void {
    this.active = false;
    this.listener.reset();
  }

  pushAudioBase64(pcm16Base64: string): void {
    if (this.active) this.listener.push(Buffer.from(pcm16Base64, 'base64'));
  }
}
