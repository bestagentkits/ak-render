import { describe, expect, it } from 'vitest';
import { checkCovers } from '../../src/canvas/agent/covering.js';
import { nearby } from '../../src/canvas/render/nearby.js';
import { resolveScene } from '../../src/canvas/render/resolved.js';
import { createFontRegistry } from '../../src/canvas/text/fonts.js';
import { board } from './canvas-export-fixtures.js';

describe('cover checks on a large selection', () => {
  it('keeps even touching boxes, in paint order, through both axes of the index', () => {
    const boxes = Array.from({ length: 500 }, (_, i) => ({
      x: ((i * 313) % 197) - 97,
      y: ((i * 67) % 237) - 108,
      width: i % 51,
      height: i % 32,
    }));
    const scan = nearby(boxes, (b) => b);
    for (const q of boxes) {
      const all = boxes.filter(
        (b) =>
          b.x <= q.x + q.width &&
          b.y <= q.y + q.height &&
          b.x + b.width >= q.x &&
          b.y + b.height >= q.y,
      );
      expect(scan(q)).toEqual(all);
    }
  });

  it('respects the same half-unit edge on locked targets and reports each contact in paint order', () => {
    const grid = (prefix: string, offset: number) =>
      Array.from({ length: 160 }, (_, i) => ({
        id: prefix + i,
        type: 'shape',
        shape: 'rectangle',
        x: ((i * 37) % 160) * 20 + offset,
        y: 5,
        width: 5,
        height: 5,
        fills: [{ kind: 'solid', color: '#336699' }],
        ...(prefix === 'fixed' ? { locks: { geometry: true } } : {}),
      }));
    const fixed = grid('fixed', 0);
    const moved = grid('moved', 10);
    const size = { width: 3200, height: 20 };
    const before = board(
      [
        ...fixed,
        { id: 'selection', type: 'frame', x: 0, y: 0, ...size, children: moved.map((m) => m.id) },
        ...moved,
      ],
      {},
      size,
    );
    const fonts = createFontRegistry();
    const was = resolveScene(before, fonts);
    const check = (x: number) => {
      const after = structuredClone(before);
      Object.assign(after.nodes.selection as object, { x });
      return checkCovers(
        before,
        {
          id: 'geometry',
          file: 'grid.akdesign',
          documentId: before.id,
          classes: ['geometry'],
          sharedDefinitions: [],
          objectIds: ['selection'],
        },
        { made: new Set(), sources: new Map() },
        { was, now: resolveScene(after, fonts) },
      );
    };
    expect(check(-5.5)).toEqual({ rejected: [], hidden: [], named: [], covered: [] });
    const refused = check(-5.51);
    expect(refused.rejected[0]).toMatchObject({ objectId: 'moved0', reason: 'covers' });
    expect(refused.covered).toEqual(fixed.map((f) => f.id));
  });
});
