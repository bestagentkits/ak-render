/** Keys, addresses, framing and system colours around the player. */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';

const title = (text: string) => ({ type: 'text', slot: 'title', text });
const slide = (id: string, objects: unknown[] = []) => ({
  id,
  layout: 'title-content',
  objects: [title(`Slide ${id}`), ...objects],
});

const deck = {
  kind: 'deck',
  version: 1,
  meta: { title: 'Input' },
  slides: [
    slide('start', [
      { type: 'text', slot: 'body', text: [{ text: 'See the plan', href: '#plan' }] },
    ]),
    slide('middle'),
    slide('plan'),
    slide(
      'steps',
      Array.from({ length: 9 }, (_, i) => ({
        type: 'text',
        slot: 'body',
        text: `Point ${i + 1}: every region ships the same build in one week.`,
        step: i + 1,
      })),
    ),
    {
      id: 'bars',
      layout: 'blank',
      objects: [
        {
          id: 'share',
          type: 'chart',
          chart: 'bar',
          frame: { x: 80, y: 80, w: 800, h: 400 },
          categories: ['Q1', 'Q2'],
          series: [
            { name: 'North', values: [5, 3] },
            { name: 'South', values: [2, 4] },
            { name: 'West', values: [1, 6] },
          ],
        },
      ],
    },
  ],
};

const html = () => compileDeck(deck, { allowOverflow: true }).html;

function write(): string {
  const file = test.info().outputPath('input.html');
  writeFileSync(file, html());
  return pathToFileURL(file).href;
}

const at = (page: Page) =>
  page.evaluate(() => {
    const api = (window as never as { akDeck: { state(): { slideId: string; step: number } } })
      .akDeck;
    const { slideId, step } = api.state();
    return `${slideId}:${step}`;
  });

test('Shift+Space moves back, and never presses the button clicked before', async ({ page }) => {
  await page.goto(write());
  await page.keyboard.press('ArrowRight');
  const loop = page.locator('body>.ak-bar [data-ak-do="loop"]');
  await loop.click();
  await expect(loop).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Shift+Space');
  expect(await at(page)).toBe('start:0');
  await page.keyboard.press('Space');
  expect(await at(page)).toBe('middle:0');
  await expect(loop).toHaveAttribute('aria-pressed', 'true');
});

test('typed digits expire, and any other move drops them', async ({ page }) => {
  await page.clock.install();
  await page.goto(write());
  await page.keyboard.press('3');
  await page.clock.fastForward(2500);
  await page.keyboard.press('Enter');
  expect(await at(page)).toBe('middle:0');
  // Let the toolbar hide, then wake it as a mouse user would. Keep time
  // still so only the click can clear the next digit, even on a busy runner.
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.mouse.move(1, 1);
  await page.keyboard.press('3');
  await page.locator('body>.ak-bar [data-ak-do="prev"]').click();
  await page.locator('.ak-slide.is-current').focus();
  await page.keyboard.press('Enter');
  expect(await at(page)).toBe('middle:0');
  await page.keyboard.press('3');
  await page.keyboard.press('Enter');
  expect(await at(page)).toBe('plan:0');
});

test('a slide id in the address opens that slide, over the saved position', async ({ page }) => {
  const url = write();
  await page.goto(url);
  await page.keyboard.press('End');
  await page.goto('about:blank');
  await page.goto(`${url}#plan`);
  expect(await at(page)).toBe('plan:0');
  await page.evaluate(() => {
    location.hash = '#middle';
  });
  await expect.poll(() => at(page)).toBe('middle:0');
});

test('a link inside a srcdoc frame moves the deck instead of the frame', async ({ page }) => {
  await page.setContent('<iframe style="width:960px;height:540px"></iframe>');
  await page.evaluate((source) => {
    (document.querySelector('iframe') as HTMLIFrameElement).srcdoc = source;
  }, html());
  const frame = page.frameLocator('iframe');
  await frame.getByRole('link', { name: 'See the plan' }).click();
  await expect(frame.locator('.ak-slide.is-current')).toHaveAttribute('data-ak-slide', 'plan');
  await expect(frame.locator('.ak-slide.is-current')).toBeFocused();
});

for (const width of [320, 360]) {
  test.describe(`a phone ${width} wide`, () => {
    test.use({ viewport: { width, height: 640 }, hasTouch: true, isMobile: true });

    test('every revealed step ends above the toolbar', async ({ page }) => {
      await page.goto(`${write()}#steps`);
      for (let step = 1; step <= 9; step += 1) {
        await page.keyboard.press('ArrowRight');
        const clear = await page.evaluate((n) => {
          const shown = document.querySelector(`.ak-slide.is-current [data-step="${n}"]`);
          const bar = document.querySelector('body>.ak-bar');
          if (!shown || !bar) return Number.NEGATIVE_INFINITY;
          return bar.getBoundingClientRect().top - shown.getBoundingClientRect().bottom;
        }, step);
        expect(clear, `step ${step}`).toBeGreaterThanOrEqual(0);
      }
    });
  });
}

for (const scheme of ['light', 'dark'] as const) {
  test(`forced ${scheme} colours keep the swatches apart and the blackout black`, async ({
    page,
  }) => {
    await page.emulateMedia({ forcedColors: 'active', colorScheme: scheme });
    await page.goto(`${write()}#bars`);
    const swatches = await page.evaluate(() =>
      [...document.querySelectorAll('.ak-slide.is-current .ak-plot-legend li')].map(
        (item) => getComputedStyle(item, '::before').backgroundColor,
      ),
    );
    expect(swatches.length).toBe(3);
    expect(new Set(swatches).size).toBe(3);
    await page.keyboard.press('b');
    await expect(page.locator('.ak-veil')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  });
}

test('forced colours still show which toggle is on', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await page.goto(write());
  const toggle = page.locator('body>.ak-bar button[aria-pressed]').first();
  const look = () =>
    toggle.evaluate((button) => {
      button.blur();
      const style = getComputedStyle(button);
      return `${style.backgroundColor} ${style.color}`;
    });
  await page.mouse.move(0, 0);
  const off = await look();
  await toggle.evaluate((button: HTMLButtonElement) => button.click());
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(0, 0);
  expect(await look()).not.toBe(off);
});
