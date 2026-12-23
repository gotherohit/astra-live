/** Turns "A -> B: label" lines into boxes and arrows with places on a sheet. */

export interface DiagramNode {
  name: string;
  detail: string;
}
export interface DiagramEdge {
  from: number;
  to: number;
  label: string;
}
export interface Diagram {
  nodes: DiagramNode[];
  edges: DiagramEdge[];
}
export interface Size {
  width: number;
  height: number;
}
export interface PlacedNode extends Size {
  /** Centre. */
  x: number;
  y: number;
  layer: number;
}
export interface PlacedEdge {
  from: [number, number];
  /** Control point of the curve. */
  bend: [number, number];
  to: [number, number];
  label: [number, number];
}
export interface DiagramLayout extends Size {
  nodes: PlacedNode[];
  edges: PlacedEdge[];
}

const MAX_NODES = 16;
const MAX_EDGES = 28;

const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

export function parseDiagram(nodeLines: string[], edgeLines: string[] = []): Diagram {
  const nodes: DiagramNode[] = [];
  const find = (name: string): number => {
    const k = key(name);
    const exact = nodes.findIndex((n) => key(n.name) === k);
    if (exact >= 0) return exact;
    const near = nodes.flatMap((n, i) => (key(n.name).startsWith(`${k} `) || k.startsWith(`${key(n.name)} `) ? [i] : []));
    return near.length === 1 ? near[0] : -1;
  };
  const add = (line: string): number => {
    const [name, ...rest] = line.split('|');
    if (!key(name) || nodes.length >= MAX_NODES) return -1;
    return nodes.push({ name: name.trim(), detail: rest.join('|').trim() }) - 1;
  };
  for (const line of nodeLines) {
    const same = nodes.some((n) => key(n.name) === key(line.split('|')[0]));
    if (!same) add(line);
  }
  const edges: DiagramEdge[] = [];
  const connect = (from: number, to: number, label: string) => {
    if (from < 0 || to < 0 || from === to || edges.length >= MAX_EDGES) return;
    if (!edges.some((e) => e.from === from && e.to === to)) edges.push({ from, to, label });
  };
  for (const line of edgeLines) {
    const parts = line.split(/\s*(<-+>|<=+>|↔|-+>|=+>|→)\s*/);
    for (let i = 0; i + 2 < parts.length; i += 2) {
      const last = i + 3 >= parts.length;
      const [, right, label] = /^([^:]*)(?::\s*(.*))?$/.exec(parts[i + 2]) ?? [];
      const at = (name: string) => (find(name) >= 0 ? find(name) : add(name));
      const from = at(i === 0 ? parts[0] : parts[i].split(':')[0]);
      const to = at(right ?? '');
      connect(from, to, last ? (label ?? '').trim() : '');
      if (/<|↔/.test(parts[i + 1])) connect(to, from, '');
    }
  }
  // Without arrows the order is the meaning.
  if (edges.length === 0) nodes.slice(1).forEach((_, i) => connect(i, i + 1, ''));
  return { nodes, edges };
}

/** Left to right (or top to bottom): each node one step after what points to it. */
function layersOf({ nodes, edges }: Diagram): { layers: number[][]; back: Set<DiagramEdge> } {
  const back = new Set<DiagramEdge>();
  const state = nodes.map(() => 0);
  const visit = (n: number) => {
    state[n] = 1;
    for (const e of edges) {
      if (e.from !== n) continue;
      if (state[e.to] === 1) back.add(e);
      else if (state[e.to] === 0) visit(e.to);
    }
    state[n] = 2;
  };
  const roots = nodes.map((_, i) => i).filter((i) => !edges.some((e) => e.to === i));
  for (const n of [...roots, ...nodes.keys()]) if (state[n] === 0) visit(n);
  const depth = nodes.map(() => 0);
  for (let pass = 0; pass < nodes.length; pass++) {
    for (const e of edges) if (!back.has(e)) depth[e.to] = Math.max(depth[e.to], depth[e.from] + 1);
  }
  const layers: number[][] = [];
  depth.forEach((d, n) => (layers[d] ??= []).push(n));
  // Neighbours next to each other, so that arrows cross less.
  const place = new Map<number, number>();
  const spread = (layer: number[]) => layer.forEach((n, i) => place.set(n, (i + 1) / (layer.length + 1)));
  layers.forEach(spread);
  for (let pass = 0; pass < 4; pass++) {
    for (const layer of pass % 2 === 0 ? layers : [...layers].reverse()) {
      const pull = (n: number) => {
        const near = edges.flatMap((e) => (e.to === n ? [e.from] : e.from === n ? [e.to] : []));
        return near.length ? near.reduce((sum, m) => sum + (place.get(m) ?? 0.5), 0) / near.length : (place.get(n) ?? 0.5);
      };
      const wanted = new Map(layer.map((n) => [n, pull(n)]));
      layer.sort((a, b) => (wanted.get(a) ?? 0) - (wanted.get(b) ?? 0));
      spread(layer);
    }
  }
  return { layers, back };
}

function curveAt(e: Pick<PlacedEdge, 'from' | 'bend' | 'to'>, t: number): [number, number] {
  const u = 1 - t;
  return [0, 1].map((i) => u * u * e.from[i] + 2 * u * t * e.bend[i] + t * t * e.to[i]) as [number, number];
}

/** Where the line from the centre towards a point leaves the box. */
function border(box: PlacedNode, [x, y]: [number, number], gap: number): [number, number] {
  const dx = x - box.x;
  const dy = y - box.y;
  if (dx === 0 && dy === 0) return [box.x, box.y];
  const reach = Math.min(
    dx === 0 ? Infinity : (box.width / 2 + gap) / Math.abs(dx),
    dy === 0 ? Infinity : (box.height / 2 + gap) / Math.abs(dy)
  );
  return [box.x + dx * reach, box.y + dy * reach];
}

export function layoutDiagram(diagram: Diagram, sizes: Size[], labels: Size[], sideways = true): DiagramLayout {
  const { layers, back } = layersOf(diagram);
  const along = (s: Size) => (sideways ? s.width : s.height);
  const across = (s: Size) => (sideways ? s.height : s.width);
  const acrossGap = sideways ? 34 : 44;
  const layerOf = new Map(layers.flatMap((layer, l) => layer.map((n): [number, number] => [n, l])));
  const breadth = layers.map((l) => l.reduce((sum, n) => sum + across(sizes[n]) + acrossGap, -acrossGap));
  const widest = Math.max(...breadth);

  const nodes: PlacedNode[] = [];
  let at = 0;
  layers.forEach((layer, l) => {
    const depth = Math.max(...layer.map((n) => along(sizes[n])));
    let pos = (widest - breadth[l]) / 2;
    for (const n of layer) {
      const mid = pos + across(sizes[n]) / 2;
      const [x, y] = sideways ? [at + depth / 2, mid] : [mid, at + depth / 2];
      nodes[n] = { ...sizes[n], x, y, layer: l };
      pos += across(sizes[n]) + acrossGap;
    }
    const crossing = diagram.edges.flatMap((e, i) => {
      const [a, b] = [layerOf.get(e.from) ?? 0, layerOf.get(e.to) ?? 0].sort((x, y) => x - y);
      return a <= l && b > l && labels[i].width > 0 ? [along(labels[i])] : [];
    });
    at += depth + Math.max(layers.length > 5 ? 54 : 76, ...crossing.map((c) => c + 52));
  });

  const boxes = [...nodes.map((n) => ({ ...n }))];
  const labelBoxes: Array<Size & { x: number; y: number }> = [];
  const edges = diagram.edges.map((e, i): PlacedEdge => {
    const a = nodes[e.from];
    const b = nodes[e.to];
    const twoWay = diagram.edges.some((o) => o.from === e.to && o.to === e.from);
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const normal: [number, number] = [-(b.y - a.y) / length, (b.x - a.x) / length];
    let best: { edge: PlacedEdge; cost: number } | null = null;
    for (const bend of [0, 34, -34, 70, -70, 120, -120, 190, -190, 270, -270, 360, -360]) {
      // Request and answer between the same two boxes each get their own side.
      if (twoWay && Math.abs(bend) < 34) continue;
      const mid: [number, number] = [(a.x + b.x) / 2 + normal[0] * bend, (a.y + b.y) / 2 + normal[1] * bend];
      const shape = { from: border(a, mid, 5), bend: mid, to: border(b, mid, 9) };
      let cost = Math.abs(bend) / 60 + (back.has(e) && bend < 0 === sideways ? 1 : 0);
      for (let t = 0; t <= 1; t += 0.05) {
        const [x, y] = curveAt(shape, t);
        for (const [n, box] of boxes.entries()) {
          if (n === e.from || n === e.to) continue;
          if (Math.abs(x - box.x) < box.width / 2 + 8 && Math.abs(y - box.y) < box.height / 2 + 8) cost += 4;
        }
        for (const l of labelBoxes) {
          if (Math.abs(x - l.x) < l.width / 2 && Math.abs(y - l.y) < l.height / 2) cost += 1;
        }
      }
      let label = curveAt(shape, 0.5);
      if (labels[i].width > 0) {
        const hits = ([x, y]: [number, number]) =>
          [...boxes, ...labelBoxes].filter(
            (o) =>
              Math.abs(x - o.x) < (o.width + labels[i].width) / 2 + 4 &&
              Math.abs(y - o.y) < (o.height + labels[i].height) / 2 + 2
          ).length;
        const spots = [0.5, 0.42, 0.58, 0.34, 0.66].map((t) => curveAt(shape, t));
        label = spots.reduce((x, y) => (hits(y) < hits(x) ? y : x));
        cost += hits(label) * 6;
      }
      if (!best || cost < best.cost) best = { edge: { ...shape, label }, cost };
    }
    const { edge } = best!;
    if (labels[i].width > 0) labelBoxes.push({ ...labels[i], x: edge.label[0], y: edge.label[1] });
    return edge;
  });

  // Everything, bent arrows included, starts at 0,0.
  const points = [
    ...[...nodes, ...labelBoxes].flatMap((n) => [
      [n.x - n.width / 2, n.y - n.height / 2],
      [n.x + n.width / 2, n.y + n.height / 2]
    ]),
    ...edges.flatMap((e) => [0.25, 0.5, 0.75].map((t) => curveAt(e, t)))
  ];
  const left = Math.min(...points.map((p) => p[0]));
  const top = Math.min(...points.map((p) => p[1]));
  const move = ([x, y]: [number, number]): [number, number] => [x - left, y - top];
  return {
    width: Math.max(...points.map((p) => p[0])) - left,
    height: Math.max(...points.map((p) => p[1])) - top,
    nodes: nodes.map((n) => ({ ...n, x: n.x - left, y: n.y - top })),
    edges: edges.map((e) => ({ from: move(e.from), bend: move(e.bend), to: move(e.to), label: move(e.label) }))
  };
}
