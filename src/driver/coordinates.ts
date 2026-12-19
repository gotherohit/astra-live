import type { DisplayMetrics, NormalizedPoint, NormalizedRect } from '../shared/types';

export const NORMALIZED_MAX = 1000;

export function clampNormalized(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(NORMALIZED_MAX, value));
}

export function normalizedToLogical(
  point: NormalizedPoint,
  display: DisplayMetrics
): { x: number; y: number } {
  const nx = clampNormalized(point.x);
  const ny = clampNormalized(point.y);
  return {
    x: Math.round(display.boundsX + (nx / NORMALIZED_MAX) * display.width),
    y: Math.round(display.boundsY + (ny / NORMALIZED_MAX) * display.height)
  };
}

export function normalizedToPhysical(
  point: NormalizedPoint,
  display: DisplayMetrics
): { x: number; y: number } {
  const nx = clampNormalized(point.x);
  const ny = clampNormalized(point.y);
  const scale = display.scaleFactor > 0 ? display.scaleFactor : 1;
  return {
    x: Math.round((display.boundsX + (nx / NORMALIZED_MAX) * display.width) * scale),
    y: Math.round((display.boundsY + (ny / NORMALIZED_MAX) * display.height) * scale)
  };
}

export function physicalToNormalized(
  physX: number,
  physY: number,
  display: DisplayMetrics
): NormalizedPoint {
  const scale = display.scaleFactor > 0 ? display.scaleFactor : 1;
  const logicalX = physX / scale;
  const logicalY = physY / scale;
  const nx = display.width > 0 ? ((logicalX - display.boundsX) / display.width) * NORMALIZED_MAX : 0;
  const ny = display.height > 0 ? ((logicalY - display.boundsY) / display.height) * NORMALIZED_MAX : 0;
  return {
    x: Math.round(clampNormalized(nx)),
    y: Math.round(clampNormalized(ny))
  };
}

export function normalizedRectToLogical(
  rect: NormalizedRect,
  display: DisplayMetrics
): { x: number; y: number; width: number; height: number } {
  const x1 = clampNormalized(rect.x);
  const y1 = clampNormalized(rect.y);
  const x2 = clampNormalized(rect.x + Math.max(0, rect.width));
  const y2 = clampNormalized(rect.y + Math.max(0, rect.height));
  return {
    x: Math.round(display.boundsX + (x1 / NORMALIZED_MAX) * display.width),
    y: Math.round(display.boundsY + (y1 / NORMALIZED_MAX) * display.height),
    width: Math.round(((x2 - x1) / NORMALIZED_MAX) * display.width),
    height: Math.round(((y2 - y1) / NORMALIZED_MAX) * display.height)
  };
}

export function distancePx(
  a: { x: number; y: number },
  b: { x: number; y: number }
): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}
