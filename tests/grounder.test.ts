import { describe, expect, it } from 'vitest';
import { parseGroundedBox } from '../src/brain/grounder';

describe('VisualGrounder bounding-box parser', () => {
  it('parses [ymin, xmin, ymax, xmax] JSON into exact click center and rect', () => {
    const res = parseGroundedBox('```json\n{"found": true, "box_2d": [200, 400, 260, 520]}\n```');
    expect(res).toEqual({
      found: true,
      point: { x: 460, y: 230 },
      rect: { x: 400, y: 200, width: 120, height: 60 }
    });
  });

  it('returns null when element is not found or JSON is invalid', () => {
    expect(parseGroundedBox('{"found": false}')).toBeNull();
    expect(parseGroundedBox('not json at all')).toBeNull();
  });
});
