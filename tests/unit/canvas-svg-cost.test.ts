import { describe, expect, it } from 'vitest';
import { importSvg } from '../../src/canvas/image/index.js';

/** Files inside every limit that would be slow if work repeated per reference. */
const timed = (body: string) => {
  const started = performance.now();
  const result = importSvg(`<svg width="10" height="10">${body}</svg>`);
  return { result, ms: performance.now() - started };
};
const shapes = (n: number) => '<rect width="1" height="1" fill="url(#g0)"/>'.repeat(n);

describe('svg import cost', () => {
  it('reads a gradient with thousands of stops once per use, not once per stop', () => {
    const pad = ' '.repeat(400);
    const stops = `<stop offset="0" stop-color="red${pad}"/>`.repeat(2500);
    const { result, ms } = timed(
      `<linearGradient id="g0">${stops}</linearGradient>${shapes(2400)}`,
    );
    expect(result.ok).toBe(true);
    // With the stops read again at every use this took 9.8 s.
    expect(ms).toBeLessThan(6000);
  });

  it('follows a long chain of inherited gradients quickly', () => {
    const chain = Array.from(
      { length: 2500 },
      (_, i) => `<linearGradient id="g${i}" href="#g${i + 1}"/>`,
    ).join('');
    const end = '<linearGradient id="g2500"><stop stop-color="red"/></linearGradient>';
    const { result, ms } = timed(`${chain}${end}${shapes(2400)}`);
    expect(result.ok).toBe(true);
    expect(ms).toBeLessThan(4000);
  });
});
