/**
 * Full slides a person would write, around and past what a frame holds: whatever
 * compiles without an error is never drawn far past its frame.
 */
import { expect, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';
import { HEAVY, heavyDeck } from '../helpers/deck-heavy.js';

test.use({ viewport: { width: 1280, height: 720 } });

/** The most a slide that compiles may be drawn past its frame: one line of text. */
const SLACK = 24;

test('a slide that compiles is not visibly cut', async ({ context }) => {
  test.setTimeout(240_000);
  const cut: string[] = [];
  let drawn = 0;
  for (const item of HEAVY) {
    let html: string;
    try {
      html = compileDeck(heavyDeck(item)).html;
    } catch (error) {
      // Refused with an error: nothing ships.
      expect(String(error)).toContain('would be clipped on the slide');
      continue;
    }
    const page = await context.newPage();
    await page.emulateMedia({ media: 'print' });
    await page.setContent(html);
    const past = await page.evaluate(() => {
      const frame = document.querySelector('.ak-obj-block') as HTMLElement;
      const widget = frame.querySelector('.ak-widget') as HTMLElement;
      // The height the content takes when nothing stretches it to the frame.
      widget.style.setProperty('height', 'max-content', 'important');
      return widget.getBoundingClientRect().height - frame.clientHeight;
    });
    await page.close();
    drawn += 1;
    if (past > SLACK) cut.push(`${item.name}: ${Math.round(past)} units past its frame`);
  }
  expect(cut).toEqual([]);
  expect(drawn).toBeGreaterThan(HEAVY.length / 3);
});
