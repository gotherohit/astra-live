import { layoutDiagram, parseDiagram, type DiagramLayout, type Size } from '../../shared/diagram';
import type { NormalizedRect, WhiteboardDrawCommand } from '../../shared/types';
import { sketchBox, sketchCurve, sketchEllipse, sketchHead } from './sketch';

type Point = [number, number];
interface Box extends Size {
  x: number;
  y: number;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const HAND = "'Segoe Print', 'Ink Free', 'Nirmala UI', cursive";
const INK = '#1e1e1e';
/** Line colour and matching fill. Boxes at the same step share one. */
const COLORS: Array<[string, string]> = [
  ['#1971c2', '#d0ebff'],
  ['#e8590c', '#ffe8cc'],
  ['#2f9e44', '#d3f9d8'],
  ['#9c36b5', '#f3d9fa'],
  ['#c2255c', '#ffdeeb'],
  ['#0c8599', '#c5f6fa']
];
const EDGE = 12;

const svg = document.getElementById('whiteboard-svg') as unknown as SVGSVGElement;
const layer = document.getElementById('whiteboard-layer') as HTMLElement;
const pencil = document.createElement('canvas').getContext('2d')!;

/** When the hand is free again: things are drawn one after the other. */
let freeAt = 0;
let colorAt = 0;
let numbered: HTMLElement[] = [];
/** Places that are taken by targets and notes. */
let taken: Box[] = [];

export function isBoardEmpty(): boolean {
  return svg.childElementCount === 0 && layer.childElementCount === 0;
}

export function clearBoard(): void {
  svg.replaceChildren();
  layer.replaceChildren();
  freeAt = 0;
  colorAt = 0;
  numbered = [];
  taken = [];
}

function turn(ms: number): number {
  const now = performance.now();
  const start = Math.max(now, freeAt);
  freeAt = start + ms;
  return start - now;
}

function el<K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number>, parent: Element): SVGElementTagNameMap[K] {
  const made = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) made.setAttribute(k, String(v));
  parent.appendChild(made);
  return made;
}

function drawLine(parent: Element, d: string, color: string, width: number, delay: number, ms: number, halo = false): void {
  // Colour with a light rim, so that it shows on any window.
  for (const [stroke, w] of halo ? [['#ffffff', width + 4], [color, width]] as const : [[color, width]] as const) {
    const path = el('path', { d, stroke, 'stroke-width': w, class: 'sk-line', pathLength: 1 }, parent);
    path.style.animationDelay = `${delay}ms`;
    path.style.animationDuration = `${ms}ms`;
  }
}

function wrap(text: string, font: string, max: number): string[] {
  pencil.font = font;
  const lines: string[] = [];
  for (const part of text.split('\n')) {
    let current = '';
    for (const word of part.split(/\s+/).filter(Boolean)) {
      const next = current ? `${current} ${word}` : word;
      if (current && pencil.measureText(next).width > max) {
        lines.push(current);
        current = word;
      } else current = next;
    }
    if (current) lines.push(current);
  }
  return lines;
}

function widthOf(lines: string[], font: string): number {
  pencil.font = font;
  return Math.max(0, ...lines.map((l) => pencil.measureText(l).width));
}

function write(parent: Element, lines: string[], x: number, y: number, size: number, lead: number, delay: number, attrs: Record<string, string | number> = {}): void {
  const text = el('text', { x, y, 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-family': HAND, 'font-size': size, fill: INK, class: 'sk-text', ...attrs }, parent);
  lines.forEach((line, i) => {
    el('tspan', { x, y: y + (i - (lines.length - 1) / 2) * lead }, text).textContent = line;
  });
  text.style.animationDelay = `${delay}ms`;
}

function renderDiagram(cmd: WhiteboardDrawCommand): void {
  const diagram = parseDiagram(cmd.nodes ?? [], cmd.edges ?? []);
  if (diagram.nodes.length === 0) return;
  // One sheet of paper: a new diagram replaces the old one.
  clearBoard();

  const nameFont = `700 17px ${HAND}`;
  const smallFont = `400 13px ${HAND}`;
  // Many boxes: narrower ones keep the writing large.
  const wide = diagram.nodes.length > 6 ? 112 : 170;
  const words = diagram.nodes.map((n) => ({
    name: wrap(n.name, nameFont, wide),
    detail: n.detail ? wrap(n.detail, smallFont, wide + 10) : []
  }));
  const sizes = words.map((w): Size => ({
    width: Math.max(90, widthOf(w.name, nameFont) + 36, widthOf(w.detail, smallFont) + 32),
    height: 28 + w.name.length * 25 + w.detail.length * 20
  }));
  const edgeWords = diagram.edges.map((e) => (e.label ? wrap(e.label, smallFont, 130) : []));
  const labels = edgeWords.map((w): Size => ({ width: w.length ? widthOf(w, smallFont) + 12 : 0, height: w.length * 18 + 4 }));

  const lines = (cmd.text ?? '')
    .split('\n')
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 6);
  const room = {
    width: innerWidth * 0.86 - 72,
    height: innerHeight - 96 - 110 - (cmd.title ? 62 : 24) - (lines.length ? lines.length * 30 + 22 : 0) - 40
  };
  const fit = (l: DiagramLayout) => Math.min(1.25, room.width / l.width, room.height / l.height);
  const sideways = layoutDiagram(diagram, sizes, labels, true);
  const down = layoutDiagram(diagram, sizes, labels, false);
  const layout = fit(sideways) >= Math.min(1, fit(down)) * 0.9 ? sideways : down;
  const scale = Math.max(0.4, fit(layout));

  const paper = document.createElement('div');
  paper.className = 'sk-paper';
  if (cmd.title) {
    const title = document.createElement('div');
    title.className = 'sk-title';
    title.textContent = cmd.title;
    paper.appendChild(title);
  }
  const pad = 14;
  const [w, h] = [layout.width + pad * 2, layout.height + pad * 2];
  const sheet = document.createElementNS(SVG_NS, 'svg');
  sheet.setAttribute('viewBox', `${-pad} ${-pad} ${w} ${h}`);
  sheet.setAttribute('width', String(w * scale));
  sheet.setAttribute('height', String(h * scale));
  sheet.setAttribute('class', 'sk-sheet');
  paper.appendChild(sheet);
  layer.appendChild(paper);

  // Box, then the arrows that can now be drawn, then the next box: the order one would explain it in.
  const order = [...layout.nodes.keys()].sort((a, b) => layout.nodes[a].layer - layout.nodes[b].layer || layout.nodes[a].y - layout.nodes[b].y);
  const total = order.length * 420 + diagram.edges.length * 340;
  const pace = Math.min(1, 6500 / total);
  const drawn = new Set<number>();
  const drawnEdges = new Set<number>();
  const arrows = el('g', {}, sheet);
  const boxes = el('g', {}, sheet);
  const notes = el('g', {}, sheet);
  const drawEdge = (i: number) => {
    drawnEdges.add(i);
    const e = layout.edges[i];
    const [color] = COLORS[layout.nodes[diagram.edges[i].from].layer % COLORS.length];
    const ms = 300 * pace;
    const delay = turn(340 * pace);
    for (const d of sketchCurve(e.from, e.bend, e.to)) drawLine(arrows, d, color, 1.8, delay, ms);
    drawLine(arrows, sketchHead(e.bend, e.to, 13), color, 2.2, delay + ms * 0.85, 140);
    if (edgeWords[i].length) {
      const size = labels[i];
      const back = el('rect', { x: e.label[0] - size.width / 2, y: e.label[1] - size.height / 2, width: size.width, height: size.height, rx: 5, class: 'sk-label-back' }, notes);
      back.style.animationDelay = `${delay + ms * 0.5}ms`;
      write(notes, edgeWords[i], e.label[0], e.label[1], 13, 18, delay + ms * 0.5, { fill: color });
    }
  };
  for (const n of order) {
    const box = layout.nodes[n];
    const [line, fill] = COLORS[box.layer % COLORS.length];
    const delay = turn(420 * pace);
    const [x, y] = [box.x - box.width / 2, box.y - box.height / 2];
    const inside = el('rect', { x: x + 1, y: y + 1, width: box.width - 2, height: box.height - 2, rx: 5, fill, class: 'sk-fill' }, boxes);
    inside.style.animationDelay = `${delay + 200 * pace}ms`;
    for (const d of sketchBox(x, y, box.width, box.height)) drawLine(boxes, d, line, 1.8, delay, 340 * pace);
    const { name, detail } = words[n];
    const top = box.y - (name.length * 25 + detail.length * 20) / 2;
    write(boxes, name, box.x, top + (name.length * 25) / 2, 17, 25, delay + 160 * pace, { 'font-weight': 700 });
    if (detail.length) write(boxes, detail, box.x, top + name.length * 25 + (detail.length * 20) / 2, 13, 20, delay + 240 * pace, { fill: '#495057' });
    drawn.add(n);
    diagram.edges.forEach((e, i) => {
      if (!drawnEdges.has(i) && drawn.has(e.from) && drawn.has(e.to)) drawEdge(i);
    });
  }

  if (lines.length) {
    const list = document.createElement('ol');
    list.className = 'sk-steps';
    for (const text of lines) {
      const item = document.createElement('li');
      item.textContent = text;
      item.style.animationDelay = `${turn(650)}ms`;
      list.appendChild(item);
    }
    paper.appendChild(list);
  }

  // Dots travel along the arrows a few times, to show which way things flow.
  const flowAt = freeAt - performance.now() + 200;
  const steps = Math.max(...layout.nodes.map((n) => n.layer)) + 1;
  layout.edges.forEach((e, i) => {
    const dot = el('circle', { r: 5, fill: COLORS[layout.nodes[diagram.edges[i].from].layer % COLORS.length][0], opacity: 0 }, arrows);
    const path = `path('M${e.from[0]} ${e.from[1]}Q${e.bend[0]} ${e.bend[1]} ${e.to[0]} ${e.to[1]}')`;
    dot.style.offsetPath = path;
    const from = layout.nodes[diagram.edges[i].from].layer / steps;
    const to = from + 1 / steps;
    dot.animate(
      [
        { offsetDistance: '0%', opacity: 0, offset: 0 },
        { offsetDistance: '0%', opacity: 0, offset: from },
        { offsetDistance: '4%', opacity: 1, offset: from + 0.02 / steps },
        { offsetDistance: '96%', opacity: 1, offset: to - 0.02 / steps },
        { offsetDistance: '100%', opacity: 0, offset: to },
        { offsetDistance: '100%', opacity: 0, offset: 1 }
      ],
      { duration: steps * 900, delay: flowAt, iterations: 3 }
    );
  });
}

function toBox(r: NormalizedRect): Box {
  return { x: (r.x / 1000) * innerWidth, y: (r.y / 1000) * innerHeight, width: (r.width / 1000) * innerWidth, height: (r.height / 1000) * innerHeight };
}

function overlap(a: Box, b: Box): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** The place nearest to its wish that covers no target or other note. */
function freePlace(size: Size, wishes: Point[]): Box {
  let best: { box: Box; cost: number } | null = null;
  wishes.forEach(([cx, cy], i) => {
    const box = {
      x: Math.max(EDGE, Math.min(innerWidth - size.width - EDGE, cx - size.width / 2)),
      y: Math.max(EDGE, Math.min(innerHeight - size.height - EDGE, cy - size.height / 2)),
      ...size
    };
    const moved = Math.hypot(box.x + size.width / 2 - cx, box.y + size.height / 2 - cy);
    const cost = taken.reduce((sum, t) => sum + overlap(box, t), 0) * 4 + moved * 12 + i * 60;
    if (!best || cost < best.cost) best = { box, cost };
  });
  return best!.box;
}

function makeNote(cmd: WhiteboardDrawCommand, color: string): { note: HTMLElement; size: Size } | null {
  const text = [cmd.title, cmd.text].filter(Boolean).join('\n');
  if (!text) return null;
  const note = document.createElement('div');
  note.className = 'sk-note';
  note.style.setProperty('--sk-color', color);
  if (cmd.title && cmd.text) {
    const head = document.createElement('strong');
    head.textContent = cmd.title;
    note.append(head, cmd.text);
  } else note.textContent = text;
  layer.appendChild(note);
  numbered.push(note);
  // Numbers give the order, but one note alone needs none.
  if (numbered.length > 1) numbered.forEach((n, i) => (n.dataset.step = String(i + 1)));
  return { note, size: { width: note.offsetWidth, height: note.offsetHeight } };
}

function putNote(note: HTMLElement, box: Box, delay: number): void {
  note.style.left = `${box.x}px`;
  note.style.top = `${box.y}px`;
  note.style.animationDelay = `${delay}ms`;
  taken.push(box);
}

function around(b: Box, size: Size, gap: number): Point[] {
  const [cx, cy] = [b.x + b.width / 2, b.y + b.height / 2];
  const [dx, dy] = [(b.width + size.width) / 2 + gap, (b.height + size.height) / 2 + gap];
  return [
    [cx, cy - dy], [cx, cy + dy], [cx + dx, cy], [cx - dx, cy],
    [cx + dx, cy - dy], [cx - dx, cy - dy], [cx + dx, cy + dy], [cx - dx, cy + dy],
    [cx, cy - dy - 70], [cx, cy + dy + 70], [cx + dx + 90, cy], [cx - dx - 90, cy]
  ];
}

function edgeTowards(b: Box, [x, y]: Point, gap: number): Point {
  const [cx, cy] = [b.x + b.width / 2, b.y + b.height / 2];
  const [dx, dy] = [x - cx, y - cy];
  if (!dx && !dy) return [cx, cy];
  const reach = Math.min(dx ? (b.width / 2 + gap) / Math.abs(dx) : Infinity, dy ? (b.height / 2 + gap) / Math.abs(dy) : Infinity);
  return [cx + dx * reach, cy + dy * reach];
}

function renderMark(cmd: WhiteboardDrawCommand): void {
  const color = /^#[0-9a-f]{6}$/i.test(cmd.color ?? '') ? cmd.color! : COLORS[[4, 0, 2, 1, 3, 5][colorAt % 6]][0];
  colorAt++;
  const at = (x = 500, y = 500): Point => [(x / 1000) * innerWidth, (y / 1000) * innerHeight];
  const target = cmd.rect ? toBox(cmd.rect) : null;

  if (cmd.action === 'note' && !target) {
    const made = makeNote(cmd, color);
    if (!made) return;
    const [x, y] = at(cmd.x, cmd.y);
    putNote(made.note, freePlace(made.size, [[x, y], ...around({ x, y, width: 1, height: 1 }, made.size, 10)]), turn(500));
    return;
  }

  if (cmd.action === 'arrow' || cmd.action === 'note') {
    const [tx, ty] = at(cmd.toX ?? cmd.x, cmd.toY ?? cmd.y);
    const goal = target ?? { x: tx - 3, y: ty - 3, width: 6, height: 6 };
    taken.push(goal);
    const made = makeNote(cmd, color);
    const size = made?.size ?? { width: 10, height: 10 };
    const given = cmd.toX !== undefined && cmd.x !== undefined && cmd.y !== undefined ? [at(cmd.x, cmd.y)] : [];
    const box = freePlace(size, [...given, ...around(goal, size, 64)]);
    const middle: Point = [box.x + box.width / 2, box.y + box.height / 2];
    const goalMiddle: Point = [goal.x + goal.width / 2, goal.y + goal.height / 2];
    const from = edgeTowards(box, goalMiddle, 6);
    const to = edgeTowards(goal, middle, 7);
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
    const lift = Math.min(38, length * 0.18);
    const bend: Point = [(from[0] + to[0]) / 2 + ((to[1] - from[1]) / length) * lift, (from[1] + to[1]) / 2 - ((to[0] - from[0]) / length) * lift];
    const delay = turn(900);
    if (made) putNote(made.note, box, delay);
    drawLine(svg, sketchCurve(from, bend, to)[0], color, 3.4, delay + 220, 420, true);
    drawLine(svg, sketchHead(bend, to, 18), color, 3.6, delay + 600, 160, true);
    return;
  }

  // Circle or box
  const [cx, cy] = at(cmd.x, cmd.y);
  const w = ((cmd.width ?? 90) / 1000) * innerWidth;
  const h = ((cmd.height ?? 90) / 1000) * innerHeight;
  const shape = target
    ? { x: target.x - 7, y: target.y - 6, width: target.width + 14, height: target.height + 12 }
    : cmd.action === 'circle'
      ? { x: cx - w / 2, y: cy - h / 2, width: w, height: h }
      : { x: cx, y: cy, width: w, height: h };
  const delay = turn(900);
  if (cmd.action === 'circle') {
    // Around the target, not across it.
    const grow = target ? 1.22 : 1;
    const [rx, ry] = [Math.max(18, (shape.width / 2) * grow), Math.max(16, (shape.height / 2) * (target ? 1.35 : 1))];
    const [mx, my] = [shape.x + shape.width / 2, shape.y + shape.height / 2];
    drawLine(svg, sketchEllipse(mx, my, rx, ry)[0], color, 3.4, delay, 560, true);
    Object.assign(shape, { x: mx - rx, y: my - ry, width: rx * 2, height: ry * 2 });
  } else {
    drawLine(svg, sketchBox(shape.x, shape.y, shape.width, shape.height)[0], color, 3.4, delay, 560, true);
  }
  taken.push(shape);
  const made = makeNote(cmd, color);
  if (made) putNote(made.note, freePlace(made.size, around(shape, made.size, 12)), delay + 480);
}

export function renderOnBoard(cmd: WhiteboardDrawCommand): void {
  svg.setAttribute('viewBox', `0 0 ${innerWidth} ${innerHeight}`);
  if (cmd.action === 'clear') clearBoard();
  else if (cmd.action === 'diagram') renderDiagram(cmd);
  else renderMark(cmd);
}
