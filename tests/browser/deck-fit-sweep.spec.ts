/**
 * The two fit estimates against a real browser, with no allowance: a silent
 * block is drawn whole, the certain height is never more than the drawn one,
 * and a refused block does not fit. `DECK_FIT_SEEDS=1,2` and
 * `DECK_FIT_CASES=200` widen the run; `DECK_FIT_TALLY=<dir>` writes each type's
 * counts, warnings on content that fitted among them.
 */

import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { createModelResolver } from '../../src/assets/model-assets.js';
import { createPointCloudResolver } from '../../src/assets/point-cloud-assets.js';
import { resolveDeckTheme } from '../../src/deck/geometry.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { useFaces } from '../../src/deck/html/face-widths.js';
import { fitBlock } from '../../src/deck/html/fit.js';
import { DiagnosticBag } from '../../src/diagnostics.js';
import { drawnFit } from '../helpers/deck-drawn.js';
import { SWEEP_TYPES, sweepDeck, sweepOf } from '../helpers/deck-sweep.js';

const seeds = (process.env.DECK_FIT_SEEDS ?? '20261223').split(',').map(Number);
const count = Number(process.env.DECK_FIT_CASES ?? 18);

test.use({ viewport: { width: 1280, height: 720 } });

for (const type of SWEEP_TYPES) {
  test(`${type}: silent is whole, the certain height is drawn, refused does not fit`, async ({
    context,
  }) => {
    test.setTimeout(1_800_000);
    const tally = { silent: 0, warned: 0, warnedFitting: 0, refused: 0, invalid: 0 };
    const clipped: string[] = [];
    const falselyRefused: string[] = [];
    const overstated: string[] = [];
    for (const item of seeds.flatMap((seed) => sweepOf(type, seed, count))) {
      const deck = sweepDeck(item);
      let result: ReturnType<typeof compileDeck>;
      try {
        result = compileDeck(deck, {
          allowOverflow: true,
          modelResolver: createModelResolver('fixtures/3d'),
          pointCloudResolver: createPointCloudResolver('fixtures/3d'),
        });
      } catch {
        // The page schema caps some lists and strings below the long case.
        tally.invalid += 1;
        continue;
      }
      const rules = result.diagnostics.map((d) => d.details?.rule);
      const drawn = await drawnFit(context, result.html);
      const name = `${item.theme} ${item.length} ${item.language} ${item.frame.join('x')}`;
      const slides = deck.slides as { objects: { block?: Record<string, unknown> }[] }[];
      const block = slides[0]?.objects[1]?.block as Record<string, unknown>;
      const tokens = resolveDeckTheme(deck as never, new DiagnosticBag()).light;
      useFaces(
        {
          heading: tokens['font-heading'] ?? '',
          body: tokens['font-body'] ?? '',
          mono: tokens['font-mono'] ?? '',
        },
        tokens.measure,
        tokens['font-scale'],
      );
      // A frame of no height, so that the certain height is always worked out.
      const least = fitBlock(block, drawn.markup, { w: item.frame[0], h: 0 }).least;
      // Drawn again as it is when nothing is promised, at the page's own size
      // and with the columns of its full width: what `least` speaks about.
      if (Number.isFinite(least) && least > 0) {
        const cramped = structuredClone(deck) as typeof deck;
        const object = (cramped.slides as { objects: { frame?: { h: number } }[] }[])[0]
          ?.objects[1];
        if (object?.frame) object.frame.h = 1;
        const plain = await drawnFit(
          context,
          compileDeck(cramped, {
            allowOverflow: true,
            modelResolver: createModelResolver('fixtures/3d'),
            pointCloudResolver: createPointCloudResolver('fixtures/3d'),
          }).html,
        );
        if (least > plain.height) overstated.push(`${name} drawn ${plain.height} least ${least}`);
      }
      if (rules.includes('deck/block-overflow')) {
        tally.refused += 1;
        if (!drawn.problem) falselyRefused.push(`${name} drawn ${drawn.height}`);
      } else if (rules.includes('deck/block-tight')) {
        tally.warned += 1;
        if (!drawn.problem) tally.warnedFitting += 1;
      } else {
        tally.silent += 1;
        if (drawn.problem) clipped.push(`${name}: ${drawn.problem}`);
      }
    }
    if (process.env.DECK_FIT_TALLY) {
      writeFileSync(
        `${process.env.DECK_FIT_TALLY}/${type}.json`,
        JSON.stringify({ type, ...tally, clipped, falselyRefused, overstated }),
      );
    }
    expect(tally.silent + tally.warned + tally.refused).toBeGreaterThan(0);
    expect(clipped).toEqual([]);
    expect(overstated).toEqual([]);
    expect(falselyRefused).toEqual([]);
  });
}
