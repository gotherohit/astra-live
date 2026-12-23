import { describe, expect, it } from 'vitest';
import { layoutDiagram, parseDiagram } from '../src/shared/diagram';

const size = { width: 120, height: 50 };
function lay(nodes: string[], edges: string[], sideways = true) {
  const d = parseDiagram(nodes, edges);
  return { d, l: layoutDiagram(d, d.nodes.map(() => size), d.edges.map((e) => ({ width: e.label ? 50 : 0, height: 20 })), sideways) };
}

describe('diagrams', () => {
  it('reads boxes and arrows, also ones only named in an arrow', () => {
    const { nodes, edges } = parseDiagram(['Client', 'Load balancer | picks a server'], [
      'client -> Load Balancer: request',
      'Load balancer → Server 1',
      'Load balancer -> Server 2: next: one',
      'nonsense'
    ]);
    expect(nodes.map((n) => n.name)).toEqual(['Client', 'Load balancer', 'Server 1', 'Server 2']);
    expect(nodes[1].detail).toBe('picks a server');
    expect(edges).toEqual([
      { from: 0, to: 1, label: 'request' },
      { from: 1, to: 2, label: '' },
      { from: 1, to: 3, label: 'next: one' }
    ]);
  });

  it('reads chains, two-way arrows and names with a hyphen', () => {
    const { nodes, edges } = parseDiagram([], ['Front-end -> API -> DB', 'API <-> Cache']);
    expect(nodes.map((n) => n.name)).toEqual(['Front-end', 'API', 'DB', 'Cache']);
    expect(edges.map((e) => [e.from, e.to])).toEqual([[0, 1], [1, 2], [1, 3], [3, 1]]);
  });

  it('joins boxes in order when no arrows are given', () => {
    expect(parseDiagram(['A', 'B', 'C']).edges.map((e) => [e.from, e.to])).toEqual([[0, 1], [1, 2]]);
  });

  it.each([true, false])('puts servers side by side and overlaps nothing (sideways %s)', (sideways) => {
    const { l } = lay(
      ['Users', 'LB', 'S1', 'S2', 'S3', 'DB'],
      ['Users -> LB: request', 'LB -> S1', 'LB -> S2', 'LB -> S3', 'S1 -> DB', 'S2 -> DB', 'S3 -> DB', 'DB -> Users: answer', 'LB -> Users: reply'],
      sideways
    );
    const [, , s1, s2, s3] = l.nodes;
    expect(new Set([s1.layer, s2.layer, s3.layer]).size).toBe(1);
    for (const [i, a] of l.nodes.entries()) {
      expect(a.x - a.width / 2).toBeGreaterThanOrEqual(-0.01);
      expect(a.x + a.width / 2).toBeLessThanOrEqual(l.width + 0.01);
      expect(a.y + a.height / 2).toBeLessThanOrEqual(l.height + 0.01);
      for (const b of l.nodes.slice(i + 1)) {
        expect(Math.abs(a.x - b.x) >= size.width || Math.abs(a.y - b.y) >= size.height).toBe(true);
      }
    }
  });

  it('survives circles and a single box', () => {
    expect(lay([], ['A -> B', 'B -> C', 'C -> A']).l.edges).toHaveLength(3);
    expect(lay(['Only'], []).l.nodes).toHaveLength(1);
  });
});
