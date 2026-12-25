/**
 * After a control is used, the advance keys keep advancing; a revealed step is
 * on screen, and a newly shown slide starts at its top.
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';

const long = Array.from(
  { length: 9 },
  (_, i) => `Point ${i + 1}: every region ships the same build in the same week.`,
);
const deck = {
  kind: 'deck',
  version: 1,
  meta: { title: 'Focus' },
  slides: [
    ...['one', 'two'].map((id) => ({
      id,
      layout: 'title-content',
      objects: [{ type: 'text', slot: 'title', text: id }],
    })),
    {
      id: 'long',
      layout: 'title-content',
      objects: [
        { type: 'text', slot: 'title', text: 'Nine points, one at a time' },
        ...long.map((text, i) => ({
          type: 'text',
          slot: 'body',
          text,
          fontSize: 16,
          step: i + 1,
        })),
      ],
    },
  ],
};

async function open(page: Page): Promise<void> {
  const file = test.info().outputPath('focus.html');
  writeFileSync(file, compileDeck(deck, { allowOverflow: true }).html);
  await page.goto(pathToFileURL(file).href);
}

const current = (page: Page) =>
  page.evaluate(
    () => (window as never as { akDeck: { state(): { slideId: string } } }).akDeck.state().slideId,
  );

test.describe('advancing after a control', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  for (const close of ['o', 'Escape']) {
    for (const key of ['Space', 'Enter']) {
      test(`${key} advances after the overview is closed with ${close}`, async ({ page }) => {
        await open(page);
        await page.keyboard.press('o');
        await page.keyboard.press(close);
        await page.keyboard.press(key);
        expect(await current(page)).toBe('two');
      });
    }
  }

  test('Space advances after the black screen is closed', async ({ page }) => {
    await open(page);
    await page.locator('.ak-bar [data-ak-do="blackout"]').click();
    await page.keyboard.press('Escape');
    await expect(page.locator('.ak-slide.is-current')).toBeFocused();
    await page.keyboard.press('Space');
    expect(await current(page)).toBe('two');
  });

  test('Space advances after a toolbar button is clicked with the mouse', async ({ page }) => {
    await open(page);
    const theme = page.locator('.ak-bar [data-ak-do="theme"]');
    await theme.click();
    const chosen = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    await page.keyboard.press('Space');
    expect(await current(page)).toBe('two');
    expect(await page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe(
      chosen,
    );
  });

  test('Space still presses a button reached with the keyboard', async ({ page }) => {
    await open(page);
    await page.locator('.ak-bar [data-ak-do="theme"]').focus();
    await page.keyboard.press('Space');
    expect(await current(page)).toBe('one');
    expect(
      await page.evaluate(() => document.documentElement.getAttribute('data-theme')),
    ).not.toBeNull();
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 360, height: 640 }, hasTouch: true });

  test('a revealed step is scrolled into view and a new slide starts at the top', async ({
    page,
  }) => {
    await open(page);
    const api = 'window.akDeck';
    await page.evaluate(`${api}.goTo('long', 0)`);
    for (let step = 1; step <= long.length; step += 1) {
      await page.evaluate(`${api}.next()`);
      const box = await page.locator(`.ak-slide.is-current [data-step="${step}"]`).boundingBox();
      // Above the toolbar, which covers the foot of the screen.
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(640 - 60);
      expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
    }
    const scroll = () =>
      page.evaluate(() => document.querySelector('.ak-slide.is-current')?.scrollTop);
    expect(await scroll()).toBeGreaterThan(0);
    await page.evaluate(`${api}.goTo('one')`);
    await page.evaluate(`${api}.goTo('long')`);
    expect(await scroll()).toBe(0);
  });
});
