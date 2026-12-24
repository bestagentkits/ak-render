import { describe, expect, it } from 'vitest';
import { resolveDeck } from '../../src/deck/geometry.js';

const sizes = (layout: string, slot: string, texts: object[]): number[] => {
  const slide = resolveDeck({
    kind: 'deck',
    version: 1,
    meta: { title: 'Tiếng Việt' },
    slides: [
      {
        id: 'a',
        layout,
        objects: [
          { type: 'text', slot: 'title', text: 'Quý này' },
          ...texts.map((text) => ({ type: 'text', slot, ...text })),
        ],
      },
    ],
  } as never).slides[0]!;
  return slide.objects.filter((o) => o.slot === slot).map((o) => o.text!.fontSize);
};

const METRICS = [
  { text: '128 tỷ' },
  { text: '4.320' },
  { text: `92%\n${'khách hàng '.repeat(24)}` },
];

describe('objects that share a repeated slot', () => {
  it('take the smallest size any of them needs', () => {
    const found = sizes('kpi', 'metrics', METRICS);
    expect(new Set(found).size).toBe(1);
    const alone = sizes('kpi', 'metrics', [METRICS[0]!, METRICS[1]!, { text: '92%' }]);
    expect(found[0]!).toBeLessThan(alone[0]!);
  });

  it('leave a size the author chose as it is', () => {
    const found = sizes('kpi', 'metrics', [{ ...METRICS[0]!, fontSize: 30 }, ...METRICS.slice(1)]);
    expect(found[0]).toBe(30);
    expect(found[1]).toBe(found[2]);
  });
});
