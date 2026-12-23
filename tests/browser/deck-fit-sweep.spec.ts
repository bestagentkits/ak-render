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
 * How far past its frame a block that only warned was drawn, per type, as the
 * full sweep measured it. The lower bound of these types is loose; a type that
 * is not listed stays within 8 units, and no entry may grow.
 */
const MEASURED_GAP: Readonly<Record<string, number>> = {
  accordion: 10,
  alert: 284,
  'api-endpoint': 35,
  callout: 190,
  card: 273,
  'card-grid': 91,
  carousel: 176,
  code: 70,
  comparison: 126,
  'data-table': 109,
  'diagram-panel': 140,
  'file-tree': 43,
  'globe-3d': 20,
  grid: 192,
  kanban: 236,
  kpi: 322,
  pricing: 36,
  'product-3d': 14,
  quote: 162,
  'rich-text': 264,
  'risk-matrix': 78,
  split: 216,
  table: 193,
  'terrain-3d': 10,
  testimonial: 44,
  text: 96,
  timeline: 51,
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
