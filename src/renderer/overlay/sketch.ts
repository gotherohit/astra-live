/** Lines that look drawn by hand: every stroke is made twice, slightly off. */

type Point = [number, number];

let seed = 7;
function jitter(amount: number): number {
  seed = (seed * 16807) % 2147483647;
  return ((seed / 2147483647) * 2 - 1) * amount;
}

const f = (n: number) => n.toFixed(1);

function stroke(points: Point[], wobble: number): string {
  // A smooth curve through slightly moved points.
  const p = points.map(([x, y], i): Point => {
    const w = i === 0 || i === points.length - 1 ? wobble * 0.6 : wobble;
    return [x + jitter(w), y + jitter(w)];
  });
  let d = `M${f(p[0][0])} ${f(p[0][1])}`;
  for (let i = 0; i < p.length - 1; i++) {
    const [a, b, c, e] = [p[Math.max(0, i - 1)], p[i], p[i + 1], p[Math.min(p.length - 1, i + 2)]];
    d += `C${f(b[0] + (c[0] - a[0]) / 6)} ${f(b[1] + (c[1] - a[1]) / 6)} ${f(c[0] - (e[0] - b[0]) / 6)} ${f(c[1] - (e[1] - b[1]) / 6)} ${f(c[0])} ${f(c[1])}`;
  }
  return d;
}

function line(a: Point, b: Point): Point[] {
  const n = Math.max(2, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 90) + 1);
  return Array.from({ length: n + 1 }, (_, i): Point => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
}

/** Two passes over the same shape. */
const twice = (make: () => string): string[] => [make(), make()];

export function sketchBox(x: number, y: number, w: number, h: number): string[] {
  const over = () => jitter(3);
  return twice(() =>
    [
      stroke(line([x + over(), y], [x + w + over(), y]), 1.3),
      stroke(line([x + w, y + over()], [x + w, y + h + over()]), 1.3),
      stroke(line([x + w + over(), y + h], [x + over(), y + h]), 1.3),
      stroke(line([x, y + h + over()], [x, y + over()]), 1.3)
    ].join('')
  );
}

export function sketchEllipse(cx: number, cy: number, rx: number, ry: number): string[] {
  return twice(() => {
    const start = -2 + jitter(0.4);
    const points = Array.from({ length: 15 }, (_, i): Point => {
      // Goes a little further than once around, as a hand does.
      const a = start + (i / 14) * (Math.PI * 2 + 0.35);
      const drift = 1 + (i / 14 - 0.5) * 0.05;
      return [cx + Math.cos(a) * rx * drift, cy + Math.sin(a) * ry * drift];
    });
    return stroke(points, Math.min(2.5, rx * 0.05));
  });
}

export function sketchCurve(from: Point, bend: Point, to: Point): string[] {
  const at = (t: number): Point => {
    const u = 1 - t;
    return [0, 1].map((i) => u * u * from[i] + 2 * u * t * bend[i] + t * t * to[i]) as Point;
  };
  return twice(() => stroke([0, 0.25, 0.5, 0.75, 1].map(at), 1.2));
}

/** The two strokes of an open arrowhead. */
export function sketchHead(from: Point, to: Point, size: number): string {
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const side = (turn: number): Point => [to[0] - size * Math.cos(angle + turn), to[1] - size * Math.sin(angle + turn)];
  return stroke([side(0.45), to], 0.8) + stroke([side(-0.45), to], 0.8);
}
