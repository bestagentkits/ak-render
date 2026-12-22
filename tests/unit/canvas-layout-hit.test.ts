import { describe, expect, it } from 'vitest';
import { hitTest, marqueeSelect, resolveLayout } from '../../src/canvas/layout/index.js';
import { design, fakeMeasure, random } from './canvas-layout-support.js';

interface Turned {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  flipX: boolean;
}

/** The oracle: undo each ancestor's placement by hand, outermost first. */
function inside(chain: Turned[], x: number, y: number): boolean {
  let px = x;
  let py = y;
  for (const box of chain) {
    const angle = (-box.rotation * Math.PI) / 180;
    const dx = px - (box.x + box.width / 2);
    const dy = py - (box.y + box.height / 2);
    const ux = dx * Math.cos(angle) - dy * Math.sin(angle);
    const uy = dx * Math.sin(angle) + dy * Math.cos(angle);
    px = (box.flipX ? -ux : ux) + box.width / 2;
    py = uy + box.height / 2;
  }
  const last = chain[chain.length - 1] as Turned;
  return px >= 0 && py >= 0 && px <= last.width && py <= last.height;
}

describe('hit testing', () => {
  it('agrees with an independent point test under nested rotation and flips', () => {
    const r = random(11);
    const box = () => ({
      x: r.int(-100, 100),
      y: r.int(-100, 100),
      width: r.int(5, 120),
      height: r.int(5, 120),
      rotation: r.int(-180, 180),
      flipX: r.chance(0.3),
    });
    let hits = 0;
    for (let run = 0; run < 300; run += 1) {
      const [outer, middle, leaf] = [box(), box(), box()];
      const doc = design({
        id: 'o',
        type: 'group',
        ...outer,
        kids: [{ id: 'm', type: 'group', ...middle, kids: [{ id: 'leaf', ...leaf }] }],
      });
      const layout = resolveLayout(doc, fakeMeasure);
      for (let i = 0; i < 40; i += 1) {
        const x = r.int(-300, 300) + 0.37;
        const y = r.int(-300, 300) + 0.41;
        const got = hitTest(layout, { x, y }) !== undefined;
        expect(got).toBe(inside([outer, middle, leaf], x, y));
        hits += got ? 1 : 0;
      }
    }
    expect(hits).toBeGreaterThan(100);
  });

  const doc = design(
    {
      id: 'art',
      type: 'artboard',
      x: -500,
      y: -500,
      width: 300,
      height: 200,
      clip: true,
      kids: [
        {
          id: 'group',
          type: 'group',
          x: 10,
          y: 10,
          width: 100,
          height: 100,
          kids: [
            { id: 'low', width: 60, height: 60 },
            { id: 'high', width: 60, height: 60 },
          ],
        },
        { id: 'ghost', x: 10, y: 10, width: 60, height: 60, hidden: true },
        { id: 'pinned', x: 200, width: 50, height: 50, locks: { geometry: true } },
        { id: 'under', x: 200, width: 50, height: 50 },
        { id: 'spill', x: 280, y: 150, width: 50, height: 20 },
        { id: 'oval', type: 'shape', shape: 'ellipse', x: 100, y: 100, width: 80, height: 40 },
      ],
    },
    { id: 'card', type: 'component', width: 40, height: 40, kids: [{ id: 'dot' }] },
    { id: 'use', type: 'instance', component: 'card', x: 100, width: 40, height: 40 },
  );
  const layout = resolveLayout(doc, fakeMeasure);
  const at = (x: number, y: number, options = {}) => hitTest(layout, { x, y }, options)?.key;

  it('takes the topmost visible layer and follows the entered scope', () => {
    expect(at(-485, -485)).toBe('high');
    expect(at(-485, -485, { scope: null })).toBe('art');
    expect(at(-485, -485, { scope: 'art' })).toBe('group');
    expect(at(-485, -485, { scope: 'group' })).toBe('high');
    // Between the children of a group there is only the artboard.
    expect(at(-400, -400)).toBe('art');
  });

  it('skips locked and hidden layers, honours clipping and shapes', () => {
    expect(at(-290, -480)).toBe('under');
    expect(at(-290, -480, { includeLocked: true })).toBe('under');
    expect(at(-210, -345)).toBe('spill');
    expect(at(-190, -345)).toBeUndefined();
    expect(at(-360, -380)).toBe('oval');
    expect(at(-399, -399)).toBe('art');
    expect(at(-399, -399, { tolerance: 25 })).toBe('oval');
    expect(at(Number.NaN, 0)).toBeUndefined();
  });

  it('treats an instance as one layer until it is entered', () => {
    expect(at(105, 5)).toBe('use');
    expect(at(105, 5, { scope: 'use' })).toBe('use/dot');
  });

  it('selects by marquee, skipping locked and hidden', () => {
    const rect = { x: -600, y: -600, width: 500, height: 500 };
    expect(marqueeSelect(layout, rect, { scope: 'art' })).toEqual([
      'group',
      'under',
      'spill',
      'oval',
    ]);
    expect(marqueeSelect(layout, rect, { scope: 'art', includeLocked: true })).toContain('pinned');
    expect(
      marqueeSelect(layout, { x: -300, y: -500, width: 60, height: 60 }, { mode: 'contain' }),
    ).toEqual([]);
    expect(marqueeSelect(layout, { x: 200, y: 100, width: -200, height: -200 })).toEqual([
      'card',
      'use',
    ]);
    expect(marqueeSelect(layout, { x: Number.NaN, y: 0, width: 1, height: 1 })).toEqual([]);
  });

  it('separates a turned box from a marquee in its empty corner', () => {
    const turned = resolveLayout(
      design({ id: 'diamond', width: 100, height: 100, rotation: 45 }),
      fakeMeasure,
    );
    expect(marqueeSelect(turned, { x: -20, y: -20, width: 25, height: 25 })).toEqual([]);
    expect(marqueeSelect(turned, { x: -20, y: 40, width: 25, height: 25 })).toEqual(['diamond']);
  });
});
