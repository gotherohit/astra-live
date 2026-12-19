/**
 * Computes a fast normalized mean absolute RGB difference in [0, 1]
 * between two equal-sized BGRA/RGBA bitmap buffers.
 *
 * Samples every `pixelStride` pixels so even 1280x720 bitmaps diff in <1ms.
 */
export function computeBitmapDiff(
  prev: Uint8Array,
  next: Uint8Array,
  pixelStride = 8
): number {
  if (prev.length !== next.length) {
    return 1;
  }
  if (prev.length === 0) {
    return 0;
  }

  const step = Math.max(1, Math.floor(pixelStride)) * 4;
  let totalDiff = 0;
  let samples = 0;

  for (let i = 0; i + 2 < prev.length; i += step) {
    totalDiff +=
      Math.abs(prev[i] - next[i]) +
      Math.abs(prev[i + 1] - next[i + 1]) +
      Math.abs(prev[i + 2] - next[i + 2]);
    samples += 3;
  }

  if (samples === 0) return 0;
  return totalDiff / (samples * 255);
}

/**
 * Default threshold for skipping unchanged frames in the 1 fps stream.
 * 0.0025 catches small UI transitions while filtering idle cursor/clock noise.
 */
export const DEFAULT_FRAME_DIFF_THRESHOLD = 0.0025;

export function isFrameChanged(
  diffScore: number,
  threshold = DEFAULT_FRAME_DIFF_THRESHOLD
): boolean {
  return diffScore >= threshold;
}
