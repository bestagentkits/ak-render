/**
 * The status flags an author puts on a card stay as written while the deck
 * plays, and print with the card. The player keeps its own spoken status line.
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';

test.use({ viewport: { width: 1280, height: 720 } });

const card = (title: string, status: string) => ({
  title,
  text: 'Customers finish sign-up without contacting support.',
  status: [status],
});

const DECK = {
  kind: 'deck',
  version: 1,
  meta: { title: 'Notes on cards' },
  slides: [
    {
      id: 'cards',
      layout: 'title-content',
      objects: [
        { type: 'text', slot: 'title', text: 'Three decisions' },
        {
          type: 'block',
          slot: 'body',
          block: {
            type: 'card-grid',
            items: [card('First', 'unconfirmed'), card('Second', 'corrected')],
          },
        },
      ],
    },
    {
      id: 'more',
      layout: 'title-content',
      objects: [{ type: 'text', slot: 'title', text: 'Next week' }],
    },
  ],
};

test('card status flags keep their words on screen and in print', async ({ page }) => {
  const file = test.info().outputPath('status.html');
  writeFileSync(file, compileDeck(DECK).html);
  await page.goto(pathToFileURL(file).href);
  const flags = page.locator('.ak-status > span');
  const words = ['Unconfirmed', 'Corrected'];
  await expect(flags).toHaveText(words);
  // A slide is read across a room, so its flags keep the larger label size.
  const rem = await page.evaluate(() =>
    Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
  );
  const size = await flags
    .first()
    .evaluate((flag) => Number.parseFloat(getComputedStyle(flag).fontSize));
  expect(size).toBeCloseTo(rem * 0.85, 1);

  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('body > [role="status"].ak-sr')).toContainText('Three decisions');
  await expect(flags).toHaveText(words);

  await page.emulateMedia({ media: 'print' });
  for (const flag of await flags.all()) await expect(flag).toBeVisible();
});
