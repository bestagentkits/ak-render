import { describe, expect, it } from 'vitest';
import { smallestText } from '../../src/canvas/bridge/reading-order.js';
import type { PreparedFrame } from '../../src/canvas/io/export-frame.js';

describe('the smallest text of a drawing', () => {
  it('is found among more fragments than a call takes arguments', () => {
    const fragments = Array.from({ length: 250_000 }, (_, i) => ({
      start: i,
      end: i + 1,
      shaped: 'a',
      style: { fontSize: i === 200_000 ? 6 : 20 },
    }));
    const layers = new Map([['long', { item: { text: { lines: [{ fragments }] } } }]]);
    const found = smallestText({ layers } as unknown as PreparedFrame, [
      { layer: 'long', kind: 'text', text: 'a'.repeat(250_000) },
    ]);
    expect(found).toEqual({ size: 6, text: 'a' });
  });
});
