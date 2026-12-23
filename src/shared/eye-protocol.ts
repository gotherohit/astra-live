import type { NormalizedRect } from './types';

export const EYE_REQUEST = 'eye:request';
export const EYE_REPLY = 'eye:reply';

/** Width of the small RGBA copy used to compare pictures. */
export const SIGNATURE_WIDTH = 640;

export interface GrabOptions {
  maxWidth: number;
  /** Enlarge a small part to this width, so fine details are easier to read. */
  minWidth?: number;
  /** JPEG quality 0..1. */
  quality: number;
  /** Part of the screen on the 0..1000 grid. */
  crop?: NormalizedRect;
}

export interface SettleOptions {
  /** Give up waiting for a first change after this. */
  graceMs: number;
  /** The screen is ready after this long without a change. */
  quietMs: number;
  maxMs: number;
}

export type EyeRequest =
  | { id: number; op: 'open' }
  | { id: number; op: 'close' }
  | { id: number; op: 'grab'; options: GrabOptions }
  | { id: number; op: 'mark' }
  | { id: number; op: 'settle'; options: SettleOptions };

export interface GrabResult {
  jpeg: Uint8Array;
  width: number;
  height: number;
  signature: Uint8Array;
}

export interface SettleResult {
  changed: boolean;
  waitedMs: number;
}

export interface EyeReply {
  id: number;
  result?: unknown;
  error?: string;
}
