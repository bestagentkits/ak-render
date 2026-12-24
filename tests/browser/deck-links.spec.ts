/** A link written as `#<slide id>` moves the deck to that slide. */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';

const words = (id: string, content: unknown) => ({
  id,
  layout: 'title-content',
  objects: [
    { type: 'text', slot: 'title', text: `Slide ${id}` },
    { type: 'text', slot: 'body', text: content },
  ],
});

test('a link to a slide by its id moves the slide and the focus', async ({ page }) => {
  const deck = {
    kind: 'deck',
    version: 1,
    meta: { title: 'Links' },
    slides: [
      words('start', [{ text: 'See the plan', href: '#plan' }]),
      words('other', 'Between'),
      words('plan', [{ text: 'Back', href: '#s-start' }]),
    ],
  };
  const file = test.info().outputPath('links.html');
  writeFileSync(file, compileDeck(deck).html);
  await page.goto(pathToFileURL(file).href);
  for (const [name, slide] of [
    ['See the plan', 'plan'],
    ['Back', 'start'],
    ['See the plan', 'plan'],
  ]) {
    await page.getByRole('link', { name: name ?? '' }).click();
    await expect(page.locator('.ak-slide.is-current')).toHaveAttribute(
      'data-ak-slide',
      slide ?? '',
    );
    await expect(page.locator('.ak-slide.is-current')).toBeFocused();
  }
});
