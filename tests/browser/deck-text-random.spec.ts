/**
 * Slides from a seed against a real browser: what compiles without a finding is
 * drawn whole. `DECK_SEEDS=1,2,3` and `DECK_SLIDES=600` widen the run; the
 * rates are printed, refusals that would have fitted included.
 */
import { expect, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';
import { slideSpills } from '../helpers/deck-drawn.js';
import { randomSlides } from '../helpers/deck-random.js';

test.use({ viewport: { width: 1280, height: 720 } });

const seeds = (process.env.DECK_SEEDS ?? '20261023').split(',').map(Number);
const count = Number(process.env.DECK_SLIDES ?? 120);

for (const seed of seeds) {
  test(`seed ${seed}: nothing is clipped without a finding`, async ({ context }) => {
    test.setTimeout(1_800_000);
    const silent: string[] = [];
    const needless: string[] = [];
    const rates = {
      silent: 0,
      warned: 0,
      warnedFitting: 0,
      likely: 0,
      likelyFitting: 0,
      cutOnlyTight: 0,
      refused: 0,
      invalid: 0,
    };
    const plain = { fitting: 0, warned: 0 };
    for (const item of randomSlides(seed, count)) {
      let result: ReturnType<typeof compileDeck>;
      try {
        result = compileDeck(item.deck, { allowOverflow: true });
      } catch {
        rates.invalid += 1;
        continue;
      }
      const rules = result.diagnostics.map((d) => String(d.details?.rule));
      const refused = rules.some((rule) => /^deck\/.*overflow$/u.test(rule));
      const likely = rules.some((rule) => rule.endsWith('likely-cut'));
      const warned = likely || rules.some((rule) => rule.endsWith('tight'));
      const spills = await slideSpills(context, result.html);
      if (refused) {
        rates.refused += 1;
        if (spills.length === 0) needless.push(item.name);
      } else if (warned) {
        rates.warned += 1;
        if (spills.length === 0) rates.warnedFitting += 1;
        if (likely) rates.likely += 1;
        if (likely && spills.length === 0) rates.likelyFitting += 1;
        if (!likely && spills.length > 0) rates.cutOnlyTight += 1;
      } else {
        rates.silent += 1;
        if (spills.length > 0) silent.push(`${item.name}: ${spills[0]}`);
      }
      if (item.plain && !refused && spills.length === 0) {
        plain.fitting += 1;
        if (warned) plain.warned += 1;
      }
    }
    console.log(
      `seed ${seed}: ${JSON.stringify(rates)} silent-but-clipped ${silent.length}, refused-but-fits ${needless.length}, English content that fits: ${plain.warned} of ${plain.fitting} warned`,
    );
    for (const name of needless.slice(0, 25)) console.log(`  refused but fits: ${name}`);
    expect(silent).toEqual([]);
    expect(needless).toEqual([]);
  });
}
