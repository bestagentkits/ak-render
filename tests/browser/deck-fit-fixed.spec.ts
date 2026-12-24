/**
 * Slides that were once cut without a word, or refused although all of them
 * shows. Each must compile, and be drawn whole.
 */

import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';
import { drawnFit, slideSpills } from '../helpers/deck-drawn.js';

test.use({ viewport: { width: 1280, height: 720 } });

interface Case {
  name: string;
  deck: { slides: { objects: { block?: { type: string } }[] }[] };
}

const cases = JSON.parse(
  readFileSync(new URL('../helpers/deck-fit-cases.json', import.meta.url), 'utf8'),
) as Case[];

for (const { name, deck } of cases) {
  test(`is accepted and drawn whole: ${name}`, async ({ context }) => {
    // Without `allowOverflow` a refusal throws.
    const { html } = compileDeck(deck);
    expect(await slideSpills(context, html)).toEqual([]);
    // A table block can also run off sideways, which the paragraphs do not show.
    if (deck.slides[0]?.objects.some((object) => object.block?.type === 'table')) {
      expect((await drawnFit(context, html)).problem).toBeUndefined();
    }
  });
}
