import type { PhysicalPoint } from '../driver/win32';

export interface CanvasBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

const MAX_STROKES = 200;
/** Distance between two mouse positions, in pixels. */
const SPACING = 9;
/** Distance between the rows of a painted area, in the 0..1000 space. */
const DEFAULT_GAP = 14;
const MIN_GAP = 5;

type Point = [number, number];

/**
 * Turns strokes into mouse paths. A stroke is "x,y x,y x,y …" in a square
 * 0..1000 space, drawn as a smooth curve; "line x,y x,y …" keeps the corners;
 * "ellipse cx,cy rx,ry" is a full ellipse; "area/14 x,y x,y x,y …" paints the inside
 * of a closed smooth shape with rows 14 apart. The square is fitted into the box
 * without stretching it.
 */
export function toMousePaths(strokes: unknown, box: CanvasBox): PhysicalPoint[][] {
  if (!Array.isArray(strokes)) return [];
  const scale = Math.min(box.width, box.height) / 1000;
  const x0 = box.left + (box.width - 1000 * scale) / 2;
  const y0 = box.top + (box.height - 1000 * scale) / 2;
  const clamp = (v: number) => Math.max(0, Math.min(1000, v));
  const place = ([x, y]: Point): PhysicalPoint => ({ x: x0 + clamp(x) * scale, y: y0 + clamp(y) * scale });
  const toPixels = (path: PhysicalPoint[]) => path.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
  const paths: PhysicalPoint[][] = [];
  for (const raw of strokes.slice(0, MAX_STROKES)) {
    const [, kind, rest] = /^\s*(line|ellipse|area(?:\/\d+)?)?\s*(.*)$/is.exec(String(raw))!;
    const points = [...rest.matchAll(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/g)].map(
      (m): Point => [Number(m[1]), Number(m[2])]
    );
    if (points.length === 0) continue;
    if (kind?.toLowerCase().startsWith('area')) {
      if (points.length < 3) continue;
      const gap = Math.max(MIN_GAP, Number(kind.split('/')[1]) || DEFAULT_GAP);
      const edge = inset(smooth([...points, points[0]], scale), gap / 2);
      const rows = fillRows(edge, gap);
      // The edge first, in the same stroke: it hides the steps between the rows.
      if (rows.length > 0) rows[0] = [...edge, edge[0], ...rows[0]];
      for (const row of rows) paths.push(toPixels(spread(row.map(place))));
      continue;
    }
    const path =
      kind?.toLowerCase() === 'ellipse'
        ? points.length > 1 ? ellipse(points[0], points[1], scale) : []
        : kind ? points : smooth(points, scale);
    if (path.length === 0) continue;
    paths.push(toPixels(spread(path.map(place))));
  }
  return paths;
}

/** Moves the outline inwards by half a brush, so that the paint ends where the shape does. */
function inset(outline: Point[], by: number): Point[] {
  const xs = outline.map((p) => p[0]);
  const ys = outline.map((p) => p[1]);
  const thin = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const d = Math.min(by, thin / 4);
  const turn = outline.reduce((sum, [x, y], i) => {
    const [nx, ny] = outline[(i + 1) % outline.length];
    return sum + x * ny - nx * y;
  }, 0);
  const n = outline.length;
  return outline.map(([x, y], i) => {
    const [ax, ay] = outline[(i - 2 + n) % n];
    const [bx, by2] = outline[(i + 2) % n];
    const long = Math.hypot(bx - ax, by2 - ay) || 1;
    const side = turn > 0 ? 1 : -1;
    return [x - (side * d * (by2 - ay)) / long, y + (side * d * (bx - ax)) / long];
  });
}

/**
 * Back and forth through a shape without lifting the brush, except where the
 * shape has a gap or splits: the way back would cross what must stay free.
 */
function fillRows(outline: Point[], gap: number): Point[][] {
  const ys = outline.map((p) => p[1]);
  const [top, bottom] = [Math.min(...ys), Math.max(...ys)];
  const rows = Math.max(1, Math.round((bottom - top) / gap));
  const done: Point[][] = [];
  let open: Array<{ path: Point[]; from: number; to: number }> = [];
  for (let r = 0; r < rows; r++) {
    const y = top + ((r + 0.5) * (bottom - top)) / rows;
    const cuts: number[] = [];
    for (let i = 0; i < outline.length; i++) {
      const [a, b] = [outline[i], outline[(i + 1) % outline.length]];
      if (a[1] <= y !== b[1] <= y) cuts.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
    }
    cuts.sort((a, b) => a - b);
    const spans: Array<[number, number]> = [];
    for (let i = 0; i + 1 < cuts.length; i += 2) spans.push([cuts[i], cuts[i + 1]]);
    const next: typeof open = [];
    for (const [from, to] of spans) {
      const above = open.filter((o) => o.from < to && o.to > from);
      const only = above.length === 1 && spans.filter(([f, t]) => above[0].from < t && above[0].to > f).length === 1;
      const row: Point[] = r % 2 === 0 ? [[from, y], [to, y]] : [[to, y], [from, y]];
      const path = only ? above[0].path : [];
      if (!only) done.push(path);
      path.push(...row);
      next.push({ path, from, to });
    }
    open = next;
  }
  return done;
}

function ellipse([cx, cy]: Point, [rx, ry]: Point, scale: number): Point[] {
  const steps = Math.max(8, Math.ceil((2 * Math.PI * Math.max(Math.abs(rx), Math.abs(ry)) * scale) / SPACING));
  return Array.from({ length: steps + 1 }, (_, i): Point => {
    const a = (i / steps) * 2 * Math.PI;
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
  });
}

/** Catmull-Rom: a curve through every given point. */
function smooth(points: Point[], scale: number): Point[] {
  if (points.length < 3) return points;
  const out: Point[] = [points[0]];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    const steps = Math.max(1, Math.ceil((Math.hypot(c[0] - b[0], c[1] - b[1]) * scale) / SPACING));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const at = (k: 0 | 1) =>
        0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      out.push([at(0), at(1)]);
    }
  }
  return out;
}

/** Straight parts need a few positions in between, or the app may miss them. */
function spread(path: PhysicalPoint[]): PhysicalPoint[] {
  const out = [path[0]];
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]];
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (SPACING * 4)));
    for (let s = 1; s <= steps; s++) out.push({ x: a.x + ((b.x - a.x) * s) / steps, y: a.y + ((b.y - a.y) * s) / steps });
  }
  return out;
}
