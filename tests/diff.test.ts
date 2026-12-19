import { describe, expect, it } from 'vitest';
import { computeBitmapDiff, isFrameChanged } from '../src/capture/diff';

describe('screen frame bitmap diffing', () => {
  it('returns 0 for identical frames', () => {
    const a = new Uint8Array(400).fill(120);
    const b = new Uint8Array(400).fill(120);
    const score = computeBitmapDiff(a, b, 1);
    expect(score).toBe(0);
    expect(isFrameChanged(score)).toBe(false);
  });

  it('returns 1 for maximally different frames', () => {
    const a = new Uint8Array(400).fill(0);
    const b = new Uint8Array(400).fill(255);
    const score = computeBitmapDiff(a, b, 1);
    expect(score).toBe(1);
    expect(isFrameChanged(score)).toBe(true);
  });

  it('detects localized UI changes above threshold', () => {
    const a = new Uint8Array(400).fill(20);
    const b = new Uint8Array(400).fill(20);
    // Flip 5 pixels (5% of 100 pixels) to bright white
    for (let i = 0; i < 20; i += 4) {
      b[i] = 255;
      b[i + 1] = 255;
      b[i + 2] = 255;
    }
    const score = computeBitmapDiff(a, b, 1);
    expect(score).toBeGreaterThan(0.04);
    expect(isFrameChanged(score)).toBe(true);
  });

  it('returns 1 when frame dimensions/lengths differ', () => {
    expect(computeBitmapDiff(new Uint8Array(16), new Uint8Array(32))).toBe(1);
  });
});
