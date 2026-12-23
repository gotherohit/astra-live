/**
 * Computes a fast normalized mean absolute RGB difference in [0, 1]
 * between two equal-sized RGBA bitmap buffers, sampling every `pixelStride` pixels.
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
    totalDiff += pixelDiff(prev, next, i);
    samples += 3;
  }

  if (samples === 0) return 0;
  return totalDiff / (samples * 255);
}

function pixelDiff(a: Uint8Array | Uint8ClampedArray, b: Uint8Array | Uint8ClampedArray, i: number): number {
  return Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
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

/** A blinking caret stays below this, a ticked checkbox is above it. */
const CELL_THRESHOLD = 0.025;
/** Cells of about 30 pixels on a full-HD screen: the size of a short word. */
const COLUMNS = 64;

/**
 * True when any small area changed. A whole-screen average hides a ticked
 * checkbox or a new menu item, because most of the screen stays the same.
 */
export function hasVisibleChange(
  a: Uint8Array | Uint8ClampedArray,
  b: Uint8Array | Uint8ClampedArray,
  width: number
): boolean {
  if (a.length !== b.length) return true;
  const height = a.length / 4 / width;
  const cell = Math.max(1, Math.round(width / COLUMNS));
  for (let cy = 0; cy < height; cy += cell) {
    for (let cx = 0; cx < width; cx += cell) {
      if (areaDiff(a, b, width, height, cx, cy, cx + cell, cy + cell) > CELL_THRESHOLD) return true;
    }
  }
  return false;
}

/**
 * The part of the screen worth a close-up after an action, on the 0..1000 grid:
 * the changed patch at `near` (where the pointer acted), or everything that
 * changed when that is small. null when nothing or nearly everything changed.
 */
export function changedArea(
  a: Uint8Array,
  b: Uint8Array,
  width: number,
  near: { x: number; y: number } | null
): { x: number; y: number; width: number; height: number } | null {
  if (a.length !== b.length || a.length === 0) return null;
  const height = a.length / 4 / width;
  const cell = Math.max(1, Math.round(width / COLUMNS));
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const changed = new Set<number>();
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (areaDiff(a, b, width, height, c * cell, r * cell, (c + 1) * cell, (r + 1) * cell) > CELL_THRESHOLD) {
        changed.add(r * cols + c);
      }
    }
  }
  if (changed.size === 0) return null;
  let patch = [...changed];
  if (near) {
    const nc = ((near.x / 1000) * width) / cell;
    const nr = ((near.y / 1000) * height) / cell;
    const away = (i: number) => Math.hypot((i % cols) + 0.5 - nc, Math.floor(i / cols) + 0.5 - nr);
    const start = patch.reduce((best, i) => (away(i) < away(best) ? i : best));
    if (away(start) <= NEAR_CELLS) patch = connected(start, changed, cols);
    else near = null;
  }
  const xs = patch.map((i) => i % cols);
  const ys = patch.map((i) => Math.floor(i / cols));
  const toX = (c: number) => ((c * cell) / width) * 1000;
  const toY = (r: number) => ((r * cell) / height) * 1000;
  const span = { x0: toX(Math.min(...xs)), x1: toX(Math.max(...xs) + 1), y0: toY(Math.min(...ys)), y1: toY(Math.max(...ys) + 1) };
  const needed = Math.max(span.x1 - span.x0, span.y1 - span.y0) + 40;
  if (needed > CLOSEUP.max && !near) return null;
  const size = Math.max(CLOSEUP.min, Math.min(CLOSEUP.max, needed));
  // A patch too big for one close-up: stay with the pointer.
  const centre =
    needed > CLOSEUP.max && near ? near : { x: (span.x0 + span.x1) / 2, y: (span.y0 + span.y1) / 2 };
  const place = (v: number) => Math.round(Math.max(0, Math.min(1000 - size, v - size / 2)));
  return { x: place(centre.x), y: place(centre.y), width: Math.round(size), height: Math.round(size) };
}

const CLOSEUP = { min: 160, max: 320 };
/** A change further than this from the pointer was not caused right there. */
const NEAR_CELLS = 6;

/** Changed cells that touch each other, small gaps included. */
function connected(start: number, cells: Set<number>, cols: number): number[] {
  const found = new Set([start]);
  const queue = [start];
  for (let i = queue.pop(); i !== undefined; i = queue.pop()) {
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const c = (i % cols) + dc;
        const next = i + dr * cols + dc;
        if (c < 0 || c >= cols || found.has(next) || !cells.has(next)) continue;
        found.add(next);
        queue.push(next);
      }
    }
  }
  return [...found];
}

/**
 * Mean difference of the area around a point on the 0..1000 grid. The area is
 * about the size of an icon, so that a changed icon is not averaged away.
 */
export function diffAround(
  a: Uint8Array,
  b: Uint8Array,
  width: number,
  point: { x: number; y: number },
  radius = 8
): number {
  if (a.length !== b.length) return 1;
  const height = a.length / 4 / width;
  const px = (point.x / 1000) * width;
  const py = (point.y / 1000) * height;
  return areaDiff(a, b, width, height, px - radius, py - radius, px + radius, py + radius);
}

function areaDiff(
  a: Uint8Array | Uint8ClampedArray,
  b: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): number {
  const left = Math.max(0, Math.floor(x0));
  const right = Math.min(width, Math.ceil(x1));
  const bottom = Math.min(height, Math.ceil(y1));
  let total = 0;
  let count = 0;
  for (let y = Math.max(0, Math.floor(y0)); y < bottom; y++) {
    for (let x = left; x < right; x++) {
      total += pixelDiff(a, b, (y * width + x) * 4);
      count++;
    }
  }
  return count === 0 ? 0 : total / (count * 3 * 255);
}
