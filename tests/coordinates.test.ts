import { describe, expect, it } from 'vitest';
import {
  clampNormalized,
  distancePx,
  normalizedRectToLogical,
  normalizedToLogical,
  normalizedToPhysical,
  physicalToNormalized
} from '../src/driver/coordinates';
import type { DisplayMetrics } from '../src/shared/types';

const display1080p: DisplayMetrics = {
  boundsX: 0,
  boundsY: 0,
  width: 1920,
  height: 1080,
  scaleFactor: 1
};

const displayHiDpi: DisplayMetrics = {
  boundsX: 0,
  boundsY: 0,
  width: 1536,
  height: 864,
  scaleFactor: 1.25
};

describe('coordinate normalization', () => {
  it('clamps out-of-range and non-finite values to [0, 1000]', () => {
    expect(clampNormalized(-50)).toBe(0);
    expect(clampNormalized(1500)).toBe(1000);
    expect(clampNormalized(Number.NaN)).toBe(0);
    expect(clampNormalized(500)).toBe(500);
  });

  it('maps normalized 1000x1000 points to logical DIPs', () => {
    expect(normalizedToLogical({ x: 500, y: 500 }, display1080p)).toEqual({
      x: 960,
      y: 540
    });
    expect(normalizedToLogical({ x: 1000, y: 0 }, display1080p)).toEqual({
      x: 1920,
      y: 0
    });
  });

  it('maps normalized points to physical pixels accurately under HiDPI scaling', () => {
    // 1536 * 1.25 = 1920, 864 * 1.25 = 1080
    expect(normalizedToPhysical({ x: 500, y: 500 }, displayHiDpi)).toEqual({
      x: 960,
      y: 540
    });
    expect(normalizedToPhysical({ x: 1000, y: 1000 }, displayHiDpi)).toEqual({
      x: 1920,
      y: 1080
    });
  });

  it('round-trips physical pixels back to normalized 1000x1000 coordinates', () => {
    const phys = normalizedToPhysical({ x: 250, y: 750 }, displayHiDpi);
    expect(physicalToNormalized(phys.x, phys.y, displayHiDpi)).toEqual({
      x: 250,
      y: 750
    });
  });

  it('maps normalized rectangles to logical DIPs and clamps overflow', () => {
    expect(
      normalizedRectToLogical({ x: 400, y: 200, width: 200, height: 100 }, display1080p)
    ).toEqual({
      x: 768,
      y: 216,
      width: 384,
      height: 108
    });
  });

  it('computes Euclidean distance between points', () => {
    expect(distancePx({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
  });
});
