import { describe, expect, it } from 'vitest';
import { changedArea, computeBitmapDiff, isFrameChanged } from '../src/capture/diff';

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

describe('close-up of a change', () => {
  const W = 640;
  const H = 360;
  const picture = (...boxes: Array<[number, number, number, number]>) => {
    const p = new Uint8Array(W * H * 4);
    for (const [x, y, w, h] of boxes) {
      for (let r = y; r < y + h; r++) p.fill(255, (r * W + x) * 4, (r * W + x + w) * 4);
    }
    return p;
  };

  it('shows the change at the pointer, not one elsewhere', () => {
    const area = changedArea(picture(), picture([310, 270, 60, 20], [20, 20, 200, 100]), W, { x: 520, y: 780 })!;
    expect(area.width).toBeLessThanOrEqual(320);
    expect(area.x).toBeLessThan(485);
    expect(area.x + area.width).toBeGreaterThan(578);
    expect(area.y).toBeLessThan(750);
    expect(area.y + area.height).toBeGreaterThan(805);
  });

  it('stays quiet when nothing, or nearly everything, changed', () => {
    expect(changedArea(picture(), picture(), W, null)).toBeNull();
    expect(changedArea(picture(), picture([0, 0, W, H]), W, null)).toBeNull();
  });

  it('never leaves the screen', () => {
    const area = changedArea(picture(), picture([0, 0, 20, 10]), W, null)!;
    expect(area).toMatchObject({ x: 0, y: 0 });
  });
});
