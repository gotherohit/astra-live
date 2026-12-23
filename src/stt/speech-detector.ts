import { computePcm16Rms } from './wav';

export const FRAME_MS = 20;

export interface SpeechDetectorOptions {
  sampleRate?: number;
  /** Quietest level (RMS 0..1) that can count as speech in a silent room. */
  minLevel?: number;
}

const HISTORY_FRAMES = 100; // 2 s of levels describe the room
const LEARN_FRAMES = 50; // before this the room is assumed quiet
const ASSUMED_FLOOR = 0.0012;
const MAX_ONSET_LEVEL = 0.06; // a clearly spoken interruption always gets through
const ONSET_WINDOW = 4;
const ONSET_VOICED = 3;

/**
 * Classifies 20 ms frames as voice or not, relative to the room.
 *
 * The noise level is the quiet end of recent audio and is updated during
 * speech too. Steady noise therefore stops counting as voice within about two
 * seconds, while speech, which always dips between syllables, does not.
 */
export class SpeechDetector {
  readonly frameBytes: number;
  private readonly minLevel: number;
  private levels: number[] = [];
  private onset: boolean[] = [];

  constructor(options: SpeechDetectorOptions = {}) {
    this.frameBytes = Math.round(((options.sampleRate ?? 16000) * FRAME_MS) / 1000) * 2;
    this.minLevel = options.minLevel ?? 0.004;
  }

  noiseFloor(): number {
    if (this.levels.length < LEARN_FRAMES) return ASSUMED_FLOOR;
    const sorted = [...this.levels].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length * 0.1)];
  }

  /** `talking` lowers the bar, so soft word endings are not taken for silence. */
  isVoice(frame: Uint8Array, talking: boolean): boolean {
    const level = computePcm16Rms(frame);
    this.levels.push(level);
    if (this.levels.length > HISTORY_FRAMES) this.levels.shift();
    const floor = this.noiseFloor();
    if (talking) return level >= Math.max(this.minLevel * 0.75, floor * 2);
    return level >= Math.min(MAX_ONSET_LEVEL, Math.max(this.minLevel, floor * 3));
  }

  /** True once enough neighbouring frames are voiced; one key tap is not. */
  confirmOnset(voiced: boolean): boolean {
    this.onset.push(voiced);
    if (this.onset.length > ONSET_WINDOW) this.onset.shift();
    if (this.onset.filter(Boolean).length < ONSET_VOICED) return false;
    this.onset = [];
    return true;
  }
}
