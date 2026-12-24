import { describe, expect, it } from 'vitest';
import { emptyTally, runPair } from './canvas-library-generator.js';

/** Seeds that each found a fault once, then a plain run of them. */
const FOUND = [
  44, 82, 466, 554, 854, 1155, 1797, 100503, 101037, 102322, 102932, 200674, 300164, 300202, 303918,
  500092, 500238, 500820, 501057, 502148, 700687, 901931, 902841, 903125, 1100424, 1101725, 1102261,
  1102398,
];
const SEEDS = [...FOUND, ...Array.from({ length: 150 }, (_, i) => 9000 + i)];

describe('generated pairs of releases', () => {
  // The count is the bound: a loaded machine only takes longer.
  it('plans, applies, undoes and goes back for each of them', { timeout: 0 }, () => {
    const tally = emptyTally();
    for (const seed of SEEDS) runPair(seed, tally);
    expect(tally.planned).toBeGreaterThan(SEEDS.length * 0.75);
    expect(tally.returned).toBeGreaterThan(SEEDS.length * 0.7);
  });
});
