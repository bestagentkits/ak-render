/**
 * The same promise as the sweep, for blocks inside blocks and for layouts that
 * follow the width of the slot: a silent slide is drawn whole, and a refused one
 * really does not fit.
 */
import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';
import { drawnFit } from '../helpers/deck-drawn.js';
import { NESTED, NESTED_FRAMES, nestedDeck } from '../helpers/deck-nested.js';
import { THEMES } from '../helpers/deck-sweep.js';

test.use({ viewport: { width: 1280, height: 720 } });

const full = process.env.DECK_FIT_CORPUS === 'full';

for (const [f, [frameName, frame]] of Object.entries(NESTED_FRAMES).entries()) {
  test(`nested blocks in a ${frameName} slot`, async ({ context }) => {
    test.setTimeout(1_200_000);
    const cases = NESTED.flatMap((item, i) =>
      THEMES.map((theme, t) => ({ ...item, theme, pick: i * THEMES.length + t + f })),
    ).filter((item) => full || item.pick % 11 === 0);
    const tally = { silent: 0, tight: 0, refused: 0 };
    const clipped: string[] = [];
    const falselyRefused: string[] = [];
    for (const item of cases) {
      const result = compileDeck(nestedDeck(item.block, frame, item.theme), {
        allowOverflow: true,
      });
      const rules = result.diagnostics.map((d) => d.details?.rule);
      const name = `${item.name} [${item.theme}]`;
      const drawn = await drawnFit(context, result.html);
      const refusal = result.diagnostics.find((d) => d.details?.rule === 'deck/block-overflow');
      if (refusal) {
        tally.refused += 1;
        const least = /at least (\d+)/u.exec(refusal.message)?.[1];
        // Two units over the frame is over it, though too little to be seen.
        const inside = !drawn.problem && drawn.height <= frame[1];
        if (inside || Number(least) > drawn.height + 8) {
          falselyRefused.push(`${name} drawn ${drawn.height} least ${least}`);
        }
      } else if (rules.includes('deck/block-tight') || rules.includes('deck/block-likely-cut')) {
        tally.tight += 1;
      } else {
        tally.silent += 1;
        if (drawn.problem) clipped.push(`${name}: ${drawn.problem}`);
      }
    }
    if (process.env.DECK_FIT_TALLY) {
      writeFileSync(
        `${process.env.DECK_FIT_TALLY}/nested-${frameName}.json`,
        JSON.stringify({ frameName, ...tally, clipped, falselyRefused }),
      );
    }
    console.log(frameName, JSON.stringify(tally));
    expect(clipped).toEqual([]);
    expect(falselyRefused).toEqual([]);
  });
}
