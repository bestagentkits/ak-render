import { describe, expect, it } from 'vitest';
import { breakLines, clamp, distribute, type Limits } from '../../src/canvas/layout/flex.js';
import { random } from './canvas-layout-support.js';

/** The freeze loop of CSS "resolving flexible lengths" for `flex: 1 1 0`, as an oracle. */
function cssFlex(free: number, items: Limits[]): number[] {
  const out = items.map(() => 0);
  const open = new Set(items.keys());
  while (open.size > 0) {
    let rest = free;
    out.forEach((size, i) => {
      if (!open.has(i)) rest -= size;
    });
    const share = Math.max(0, rest) / open.size;
    const clamped = new Map([...open].map((i) => [i, clamp(share, items[i] as Limits)]));
    const violation = [...clamped.values()].reduce((sum, v) => sum + v - share, 0);
    for (const [i, value] of clamped) {
      out[i] = value;
      if (
        Math.abs(violation) < 1e-9 ||
        (violation > 0 && value > share) ||
        (violation < 0 && value < share)
      )
        open.delete(i);
    }
  }
  return out;
}

describe('fill distribution', () => {
  it('matches the CSS algorithm on random limits', () => {
    const r = random(7);
    for (let run = 0; run < 3000; run += 1) {
      const items = Array.from({ length: r.int(1, 8) }, () => {
        const min = r.chance(0.5) ? r.int(0, 80) : 0;
        return { min, max: r.chance(0.5) ? r.int(min, 160) : Number.POSITIVE_INFINITY };
      });
      const free = r.int(-20, 600);
      const got = distribute(free, items);
      cssFlex(free, items).forEach((want, i) => {
        expect(got[i]).toBeCloseTo(want, 6);
      });
    }
  });

  it('handles empty, huge and many items quickly', () => {
    expect(distribute(10, [])).toEqual([]);
    expect(distribute(0, [{ min: 0, max: Number.POSITIVE_INFINITY }])).toEqual([0]);
    const many = Array.from({ length: 25_000 }, (_, i) => ({ min: i % 997, max: 2000 }));
    const sizes = distribute(1e9, many);
    expect(sizes.every((v) => v === 2000)).toBe(true);
  }, 5_000);
});

describe('line breaking', () => {
  it('keeps an exact fit on one line and never returns an empty line', () => {
    expect(breakLines([0.1, 0.2], 0, 0.3)).toEqual([[0, 2]]);
    expect(breakLines([50, 5, 5], 1, 10)).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
    ]);
    expect(breakLines([], 4, 0)).toEqual([]);
  });
});
