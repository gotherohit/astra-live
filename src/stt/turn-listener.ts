import { FRAME_MS, SpeechDetector } from './speech-detector';
import { judgeTurn, type Completeness } from './turn-end';

const PRE_ROLL_FRAMES = 16; // 320 ms before speech was confirmed
const DRAFT_AFTER_MS = 200;
const WAIT_MS: Record<Completeness, number> = { complete: 320, unknown: 640, unfinished: 1500 };
const WAIT_WITHOUT_DRAFT_MS = 640;
const MIN_VOICED_MS = 100;
const MAX_TURN_MS = 25000;
const MAX_DRAFTS = 3;
const MAX_DRAFT_AUDIO_MS = 10000;
const PREVIEW_AFTER_MS = 1300;
const PREVIEW_EVERY_MS = 900;
const PREVIEW_IF_FASTER_THAN_MS = 400;
/** The first words may start an action, so they are worth more effort. */
const EARLY = { afterMs: 700, everyMs: 400, ifFasterThanMs: 1200 };
const UNHEARD_AFTER_VOICED_MS = 600;
const DEAD_MIC_MS = 5000;

export interface TurnListenerOptions {
  sampleRate?: number;
  /** Returns the words, or null when there were none. */
  transcribe: (pcm16: Uint8Array, signal: AbortSignal, glance: boolean) => Promise<string | null>;
  /** Transcribe during pauses. Only for speech recognition on this computer. */
  drafts: boolean;
  isLocalCommand?: (text: string) => boolean;
  /**
   * Told the words so far while someone is still speaking. Returns true as long as
   * hearing a little more could already start something.
   */
  wantsEarlyWords?: (text: string) => boolean;
  onSpeechStart?: () => void;
  /** Provisional words, for display only. Never act on them. */
  onPartial?: (text: string) => void;
  onFinal: (text: string) => void;
  /** Someone spoke, but no words were recognised. */
  onUnheard?: () => void;
  onError?: (err: Error) => void;
  /** The microphone delivers digital silence, for example because it is muted. */
  onDeadMic?: () => void;
}

interface Draft {
  controller: AbortController;
  result: Promise<string | null>;
  text?: string | null;
  settled: boolean;
  failed: boolean;
}

/**
 * Turns a microphone stream into finished requests, in the order they were
 * spoken. See docs/hear-target-see.md for the reasoning behind the timings.
 */
export class TurnListener {
  private readonly opts: TurnListenerOptions;
  private readonly detector: SpeechDetector;
  private carry: Uint8Array = new Uint8Array(0);
  private frames: Uint8Array[] = [];
  private talking = false;
  private voicedMs = 0;
  private quietMs = 0;
  private zeroMs = 0;
  private micChecked = false;
  private draft: Draft | null = null;
  private draftCount = 0;
  private preview: AbortController | null = null;
  private lastPreviewAtMs = 0;
  private lastLatencyMs = 0;
  private lastGlanceMs = 0;
  private earlyOpen = true;
  private delivery: Promise<void> = Promise.resolve();
  private readonly running = new Set<AbortController>();
  private epoch = 0;

  constructor(opts: TurnListenerOptions) {
    this.opts = opts;
    this.detector = new SpeechDetector({ sampleRate: opts.sampleRate });
  }

  push(chunk: Uint8Array): void {
    const size = this.detector.frameBytes;
    const data = new Uint8Array(this.carry.byteLength + chunk.byteLength);
    data.set(this.carry);
    data.set(chunk, this.carry.byteLength);
    let offset = 0;
    for (; offset + size <= data.byteLength; offset += size) {
      this.frame(data.slice(offset, offset + size));
    }
    this.carry = data.slice(offset);
  }

  /** Drops the current sentence and everything still being transcribed. */
  reset(): void {
    this.epoch++;
    for (const controller of this.running) controller.abort();
    this.running.clear();
    this.carry = new Uint8Array(0);
    this.clearTurn();
  }

  private frame(frame: Uint8Array): void {
    this.watchForDeadMic(frame);
    const voiced = this.detector.isVoice(frame, this.talking);
    this.frames.push(frame);

    if (!this.talking) {
      if (this.frames.length > PRE_ROLL_FRAMES) this.frames.shift();
      if (this.detector.confirmOnset(voiced)) {
        this.talking = true;
        this.voicedMs = 3 * FRAME_MS;
        this.quietMs = 0;
        this.opts.onSpeechStart?.();
      }
      return;
    }

    if (voiced) {
      this.voicedMs += FRAME_MS;
      this.quietMs = 0;
      this.dropDraft();
      this.maybePreview();
    } else {
      this.quietMs += FRAME_MS;
      if (this.quietMs === DRAFT_AFTER_MS) this.startDraft();
    }
    if (this.frames.length * FRAME_MS >= MAX_TURN_MS) this.finish();
    else this.decide();
  }

  private decide(): void {
    if (!this.talking || this.quietMs === 0) return;
    let wait = WAIT_WITHOUT_DRAFT_MS;
    if (this.draft && !this.draft.settled) {
      // Its words decide how long to wait, and nothing could be delivered sooner.
      wait = WAIT_MS.unfinished;
    } else if (this.draft && !this.draft.failed && this.draft.text) {
      wait = WAIT_MS[judgeTurn(this.draft.text, this.opts.isLocalCommand)];
    }
    if (this.quietMs >= wait) this.finish();
  }

  private audio(): Uint8Array {
    return Buffer.concat(this.frames);
  }

  private run(pcm: Uint8Array, glance = false): { controller: AbortController; result: Promise<string | null> } {
    const controller = new AbortController();
    this.running.add(controller);
    const startedAt = Date.now();
    const result = this.opts.transcribe(pcm, controller.signal, glance).finally(() => {
      this.running.delete(controller);
      if (controller.signal.aborted) return;
      if (glance) this.lastGlanceMs = Date.now() - startedAt;
      else this.lastLatencyMs = Date.now() - startedAt;
    });
    return { controller, result };
  }

  private startDraft(): void {
    if (
      !this.opts.drafts ||
      this.draftCount >= MAX_DRAFTS ||
      this.voicedMs < MIN_VOICED_MS ||
      this.frames.length * FRAME_MS > MAX_DRAFT_AUDIO_MS
    ) {
      return;
    }
    this.preview?.abort();
    this.preview = null;
    this.draftCount++;
    const draft: Draft = { ...this.run(this.audio()), settled: false, failed: false };
    this.draft = draft;
    draft.result.then(
      (text) => {
        draft.text = text;
        draft.settled = true;
        if (this.draft !== draft) return;
        if (text) this.opts.onPartial?.(text);
        this.decide();
      },
      () => {
        draft.settled = true;
        draft.failed = true;
      }
    );
  }

  private dropDraft(): void {
    this.draft?.controller.abort();
    this.draft = null;
  }

  /** Live words during long sentences, only when recognition is quick enough. */
  private maybePreview(): void {
    if (!this.opts.drafts || !this.opts.onPartial || this.preview) return;
    const wants = this.earlyOpen ? this.opts.wantsEarlyWords : undefined;
    if (wants ? this.lastGlanceMs > EARLY.ifFasterThanMs : !this.lastLatencyMs || this.lastLatencyMs > PREVIEW_IF_FASTER_THAN_MS) {
      return;
    }
    const spokenMs = this.frames.length * FRAME_MS;
    if (this.voicedMs < (wants ? EARLY.afterMs : PREVIEW_AFTER_MS) || spokenMs > MAX_DRAFT_AUDIO_MS) return;
    if (this.lastPreviewAtMs && spokenMs - this.lastPreviewAtMs < (wants ? EARLY.everyMs : PREVIEW_EVERY_MS)) return;
    this.lastPreviewAtMs = spokenMs;
    const { controller, result } = this.run(this.audio(), wants !== undefined);
    this.preview = controller;
    result
      .then((text) => {
        if (this.preview !== controller || !text) return;
        this.earlyOpen = wants?.(text) ?? false;
        this.opts.onPartial?.(text);
      })
      .catch(() => {})
      .finally(() => {
        if (this.preview === controller) this.preview = null;
      });
  }

  private finish(): void {
    const { draft, voicedMs, epoch } = this;
    const pcm = this.audio();
    this.draft = null; // handed over; clearTurn must not cancel it
    this.clearTurn();
    if (voicedMs < MIN_VOICED_MS) {
      draft?.controller.abort();
      return;
    }
    // Only silence followed the draft, so its words are the final words.
    const words: Promise<string | null> = draft
      ? draft.result.catch(() => this.run(pcm).result)
      : this.run(pcm).result;
    words.catch(() => {}); // reported below, in order
    this.delivery = this.delivery.then(async () => {
      try {
        const text = await words;
        if (epoch !== this.epoch) return;
        if (text) this.opts.onFinal(text);
        else if (voicedMs >= UNHEARD_AFTER_VOICED_MS) this.opts.onUnheard?.();
      } catch (err) {
        if (epoch !== this.epoch) return;
        this.opts.onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private clearTurn(): void {
    this.dropDraft();
    this.preview?.abort();
    this.preview = null;
    this.frames = [];
    this.talking = false;
    this.voicedMs = 0;
    this.quietMs = 0;
    this.draftCount = 0;
    this.lastPreviewAtMs = 0;
    this.earlyOpen = true;
  }

  private watchForDeadMic(frame: Uint8Array): void {
    // Noise suppression can output pure silence in a quiet room, so only a
    // microphone that has never delivered anything counts as dead.
    if (this.micChecked) return;
    if (frame.some((b) => b !== 0)) {
      this.micChecked = true;
      return;
    }
    this.zeroMs += FRAME_MS;
    if (this.zeroMs >= DEAD_MIC_MS) {
      this.micChecked = true;
      this.opts.onDeadMic?.();
    }
  }
}
