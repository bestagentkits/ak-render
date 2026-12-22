import { describe, expect, it, vi } from 'vitest';

const calls = { evaluate: 0, format: 0 };

vi.mock('../../src/canvas/vector/path.js', async (original) => {
  const real = await original<typeof import('../../src/canvas/vector/path.js')>();
  return {
    ...real,
    evaluate: (...args: Parameters<typeof real.evaluate>) => {
      calls.evaluate += 1;
      return real.evaluate(...args);
    },
  };
});
vi.mock('../../src/canvas/vector/path-data.js', async (original) => {
  const real = await original<typeof import('../../src/canvas/vector/path-data.js')>();
  return {
    ...real,
    formatPathData: (...args: Parameters<typeof real.formatPathData>) => {
      calls.format += 1;
      return real.formatPathData(...args);
    },
  };
});

const { vectorSvg } = await import('../../src/canvas/vector/index.js');

const count = (shadows: number, strokes: number) => {
  calls.evaluate = 0;
  calls.format = 0;
  const node = {
    id: 'p',
    type: 'path',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    subpaths: [
      {
        closed: true,
        points: [
          { x: 0, y: 0, out: { x: 40, y: -20 } },
          { x: 100, y: 0, out: { x: 120, y: 40 } },
          { x: 50, y: 100 },
        ],
      },
    ],
    strokes: Array.from({ length: strokes }, (_, i) => ({
      paint: { kind: 'solid', color: '#000000' },
      width: 4 + i,
      dash: [9, 40],
    })),
    shadows: Array.from({ length: shadows }, () => ({
      x: 0,
      y: 0,
      blur: 0,
      spread: 5,
      color: '#000000',
    })),
  };
  const doc = { format: 'akdesign', version: 1, id: 'd', children: ['p'], nodes: { p: node } };
  vectorSvg(doc as never, node as never, node, { idPrefix: 'p' });
  return { ...calls };
};

describe('the cost of shadows drawn from an outline', () => {
  it('measures and writes out the outline once, whatever uses it', () => {
    expect(count(16, 8)).toEqual(count(1, 1));
  });
});
