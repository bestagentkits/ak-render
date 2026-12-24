/**
 * Ordinary slides compile without a word and draw inside their frame. The upper
 * estimate is never under the drawn height, and no more than 15% above it, except
 * for the types whose wider recorded ratio must not grow.
 */
import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';
import { estimateHeight } from '../../src/deck/html/fit.js';
import { ORDINARY, ordinaryDeck } from '../helpers/deck-ordinary.js';

test.use({ viewport: { width: 1280, height: 720 } });

/** Highest estimate over drawn height recorded for a type; the rest stay within 1.15. */
const CEILING: Readonly<Record<string, number>> = {
  'card-grid': 1.2,
  'diagram-panel': 1.85,
  people: 1.25,
  'risk-matrix': 1.3,
  testimonial: 1.2,
};

test('ordinary slides are accepted and estimated closely', async ({ context }) => {
  const wrong: string[] = [];
  const table: string[] = [];
  for (const item of ORDINARY) {
    const deck = ordinaryDeck(item);
    let refused = false;
    try {
      // Silent: not even a warning that the block may be tight.
      refused = compileDeck(deck).diagnostics.length > 0;
    } catch {
      refused = true;
    }
    const page = await context.newPage();
    await page.emulateMedia({ media: 'print' });
    await page.setContent(compileDeck(deck, { allowOverflow: true }).html);
    const drawn = await page.evaluate(() => {
      const frame = document.querySelector('.ak-obj-block') as HTMLElement;
      const widget = frame.querySelector('.ak-widget') as HTMLElement;
      // The height the content takes when nothing stretches it to the frame.
      // Set through the CSSOM: the page's policy drops an added style element.
      for (const element of [widget, ...widget.querySelectorAll(':scope > :only-child')]) {
        (element as HTMLElement).style.setProperty('height', 'auto', 'important');
      }
      return {
        zoom: Number(getComputedStyle(widget).zoom),
        height: widget.getBoundingClientRect().height,
        frame: { w: frame.clientWidth, h: frame.clientHeight },
        markup: widget.innerHTML,
      };
    });
    await page.close();
    const estimate = estimateHeight(item.block, drawn.markup, drawn.frame.w, drawn.zoom);
    const line = `${item.name}: zoom ${drawn.zoom}, drawn ${Math.round(drawn.height)}, estimate ${estimate}, frame ${drawn.frame.w}x${drawn.frame.h}${refused ? ', REFUSED' : ''}`;
    table.push(line);
    const ceiling = CEILING[String(item.block.type)] ?? 1.15;
    const within = estimate >= drawn.height - 1 && estimate <= drawn.height * ceiling;
    if (refused || drawn.height > drawn.frame.h + 3 || !within) wrong.push(line);
  }
  if (process.env.DECK_FIT_LIST) writeFileSync(process.env.DECK_FIT_LIST, table.join('\n'));
  expect(wrong).toEqual([]);
});
