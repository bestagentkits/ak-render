/**
 * The two fit estimates against a real browser: silent blocks are drawn whole,
 * refused blocks do not fit, and what lies between is reported as tight.
 * `DECK_FIT_CORPUS=full` runs every case; the default is a few for each type.
 */

import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { createModelResolver } from '../../src/assets/model-assets.js';
import { createPointCloudResolver } from '../../src/assets/point-cloud-assets.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { drawnFit } from '../helpers/deck-drawn.js';
import { SWEEP_TYPES, sweepDeck, sweepOf } from '../helpers/deck-sweep.js';

const full = process.env.DECK_FIT_CORPUS === 'full';

test.use({ viewport: { width: 1280, height: 720 } });

/**
 * How far past its frame a block that compiles with `deck/block-tight` was
 * measured to draw, in units, for the types where that is more than 8. Every one
 * comes from where the viewer's face breaks lines, which the lower estimate
 * takes at its narrowest; the warning names the most that may be cut.
 */
const MEASURED_GAP: Readonly<Record<string, number>> = {
  // A monospace face wraps one line of a panel later than counted.
  accordion: 10,
  // A serif system face wraps the paragraph one line later than counted.
  callout: 22,
  // The paragraph or the title wraps one line later than counted.
  card: 9,
  // One point of a column wraps one line later than counted.
  comparison: 30,
  // A note that may share its file's row takes its own.
  'file-tree': 19,
  // The title takes a second line, and the layer buttons a further row.
  'globe-3d': 20,
  // A name or a role wraps one line later than counted.
  people: 18,
  // Plan names, summaries and features wrap one line later than counted.
  pricing: 25,
  // The caption wraps one line later than counted.
  'product-3d': 14,
  // A cell wraps to one line more than its share of the width gives.
  table: 25,
  // Two suites, each with the padding under its cases that a page gives them.
  'test-results': 16,
  // The caption wraps one line later than counted.
  'terrain-3d': 10,
};

for (const [index, type] of SWEEP_TYPES.entries()) {
  test(`${type}: silent is whole and refused does not fit`, async ({ context }) => {
    test.setTimeout(600_000);
    const all = sweepOf(type, index);
    // The subset takes its few from the cases the schema accepts.
    const compiles = (item: (typeof all)[number]): boolean => {
      try {
        compileDeck(sweepDeck(item), {
          allowOverflow: true,
          modelResolver: createModelResolver('fixtures/3d'),
          pointCloudResolver: createPointCloudResolver('fixtures/3d'),
        });
        return true;
      } catch {
        return false;
      }
    };
    const cases = full ? all : all.filter(compiles).filter((_, i) => (i + index * 7) % 11 === 0);
    const tally = { silent: 0, tight: 0, refused: 0, invalid: 0 };
    const clipped: string[] = [];
    const falselyRefused: string[] = [];
    const overdrawn: string[] = [];
    const overstated: string[] = [];
    for (const item of cases) {
      let result: ReturnType<typeof compileDeck>;
      try {
        result = compileDeck(sweepDeck(item), {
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
      if (rules.includes('deck/block-overflow')) {
        tally.refused += 1;
        const message = result.diagnostics.find((d) => d.details?.rule === 'deck/block-overflow');
        const least = /at least (\d+)/u.exec(message?.message ?? '')?.[1];
        // A refusal names a height; the block is never drawn shorter than it.
        if (Number(least) > drawn.height + 8) {
          overstated.push(`${name} drawn ${drawn.height} least ${least}`);
        }
        if (!drawn.problem) {
          falselyRefused.push(`${name} drawn ${drawn.height} least ${least}`);
        }
      } else if (rules.includes('deck/block-tight')) {
        tally.tight += 1;
        if (drawn.height > item.frame[1] + (MEASURED_GAP[type] ?? 8)) {
          overdrawn.push(`${name} drawn ${drawn.height}`);
        }
      } else {
        tally.silent += 1;
        if (drawn.problem) clipped.push(`${name}: ${drawn.problem}`);
      }
    }
    if (process.env.DECK_FIT_TALLY) {
      writeFileSync(
        `${process.env.DECK_FIT_TALLY}/${type}.json`,
        JSON.stringify({ type, ...tally, clipped, falselyRefused, overdrawn, overstated }),
      );
    }
    expect(tally.silent + tally.tight + tally.refused).toBeGreaterThan(0);
    expect(clipped).toEqual([]);
    expect(falselyRefused).toEqual([]);
    expect(overstated).toEqual([]);
    expect(overdrawn).toEqual([]);
  });
}
