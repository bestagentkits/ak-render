/**
 * On a phone the controls stay on one row, the less used ones open from "More",
 * and every slide is a card of the same height.
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';

const slide = (id: string, words: string) => ({
  id,
  layout: 'title-content',
  objects: [
    { type: 'text', slot: 'title', text: `Slide ${id}` },
    { type: 'text', slot: 'body', text: words },
  ],
});
const source = {
  kind: 'deck',
  version: 1,
  meta: { title: 'Controls' },
  slides: [
    slide('short', 'One line.'),
    slide('long', 'Every region ships the same build. '.repeat(12)),
    slide('last', 'Done.'),
  ],
};

async function open(page: Page): Promise<void> {
  const file = test.info().outputPath('controls.html');
  writeFileSync(file, compileDeck(source, { allowOverflow: true }).html);
  await page.goto(pathToFileURL(file).href);
}

const bar = (page: Page) => page.getByRole('navigation', { name: 'Presentation controls' });
const more = (page: Page) => page.getByRole('button', { name: 'More controls' });
const at = (page: Page, id: string) =>
  expect(page.locator('.ak-slide.is-current')).toHaveAttribute('data-ak-slide', id);

/** The visible toolbar buttons, as boxes. */
const buttons = (page: Page) =>
  page.locator('body > .ak-bar button').evaluateAll((list) =>
    list
      .map((button) => button.getBoundingClientRect())
      .filter((box) => box.width > 0)
      .map((box) => ({ x: box.x, y: box.y, w: box.width, h: box.height })),
  );

for (const width of [320, 390]) {
  test.describe(`controls on a phone ${width} wide`, () => {
    test.use({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true });

    test('are one row of 44px targets inside the screen', async ({ page }) => {
      await open(page);
      const shown = await buttons(page);
      expect(shown).toHaveLength(5);
      expect(new Set(shown.map((box) => Math.round(box.y))).size).toBe(1);
      for (const box of shown) {
        expect(Math.min(box.w, box.h)).toBeGreaterThanOrEqual(44);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.w).toBeLessThanOrEqual(width);
      }
    });

    test('open the rest from "More", and Escape gives focus back', async ({ page }) => {
      await open(page);
      const loop = bar(page).getByRole('button', { name: 'Loop (L)' });
      await expect(loop).toBeHidden();
      await more(page).focus();
      await page.keyboard.press('Enter');
      await expect(more(page)).toHaveAttribute('aria-expanded', 'true');
      await page.keyboard.press('Tab');
      await expect(bar(page).getByRole('button', { name: 'Autoplay (A)' })).toBeFocused();
      for (const box of await buttons(page)) {
        expect(box.h).toBeGreaterThanOrEqual(44);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.w).toBeLessThanOrEqual(width);
      }
      await loop.click();
      await expect(loop).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('Escape');
      await expect(loop).toBeHidden();
      await expect(more(page)).toBeFocused();
      await expect(more(page)).toHaveAttribute('aria-expanded', 'false');
    });
  });
}

test.describe('the controls panel', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('closes on a tap beside it without moving the deck', async ({ page }) => {
    await open(page);
    await more(page).tap();
    await page.touchscreen.tap(360, 100);
    await expect(more(page)).toHaveAttribute('aria-expanded', 'false');
    await at(page, 'short');
  });

  test('hands the key list its focus back to "More"', async ({ page }) => {
    await open(page);
    await more(page).click();
    await bar(page).getByRole('button', { name: 'Keyboard shortcuts (?)' }).click();
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(more(page)).toBeFocused();
    await expect(more(page)).toHaveAttribute('aria-expanded', 'false');
  });

  test('closes when the window grows wide enough to show every control', async ({ page }) => {
    await open(page);
    await more(page).click();
    await page.setViewportSize({ width: 900, height: 600 });
    await expect(more(page)).toBeHidden();
    await expect(page.locator('body > .ak-bar')).not.toHaveClass(/ak-more/);
    await expect(bar(page).getByRole('button', { name: 'Loop (L)' })).toBeVisible();
  });

  test('shows every slide as a card of the same height', async ({ page }) => {
    await open(page);
    const heights: number[] = [];
    for (const id of ['short', 'long', 'last']) {
      await page.evaluate(
        (slideId) =>
          (window as unknown as { akDeck: { goTo(id: string): void } }).akDeck.goTo(slideId),
        id,
      );
      const card = await page.locator('.ak-slide.is-current .ak-frame').boundingBox();
      heights.push(Math.round(card?.height ?? 0));
    }
    expect(new Set(heights).size).toBe(1);
    expect(heights[0]).toBeGreaterThan(600);
  });
});
