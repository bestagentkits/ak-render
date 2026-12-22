import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';

const { html } = compileDeck(readFileSync('fixtures/decks/keynote-en.yaml', 'utf8'));

type DeckWindow = Window & {
  akDeck: {
    goTo(slideId: string, step?: number): boolean;
    next(): boolean;
    freeze(target: { slideId: string }): unknown;
  };
};

async function open(page: Page, hash = ''): Promise<string[]> {
  const file = test.info().outputPath('deck.html');
  writeFileSync(file, html);
  const problems: string[] = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('request', (r) => {
    if (!/^(file|data):/.test(r.url())) problems.push(`request ${r.url()}`);
  });
  await page.goto(pathToFileURL(file).href + hash);
  return problems;
}

const current = (page: Page) => page.locator('.ak-slide.is-current');
const at = (page: Page, id: string) => expect(current(page)).toHaveAttribute('data-ak-slide', id);

test.describe('deck playback', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('steps through reveals with keys, clicker and clicks, offline', async ({ page }) => {
    const problems = await open(page);
    await at(page, 'cover');
    await page.keyboard.press('PageDown');
    await at(page, 'agenda');
    await page.keyboard.press('PageUp');
    await at(page, 'cover');
    await page.evaluate(() => (window as unknown as DeckWindow).akDeck.goTo('process', 0));
    const reveals = current(page).locator('[data-step="1"]').first();
    await expect(reveals).toBeHidden();
    await page.keyboard.press('ArrowRight');
    await expect(reveals).toBeVisible();
    await page.keyboard.press('Backspace');
    await expect(reveals).toBeHidden();
    await page.keyboard.press('End');
    await at(page, 'closing');
    await page.keyboard.press('ArrowRight');
    await at(page, 'closing');
    await page.keyboard.press('Home');
    await page.mouse.click(1000, 300);
    await at(page, 'agenda');
    await page.mouse.click(100, 300);
    await at(page, 'cover');
    expect(problems).toEqual([]);
  });

  test('jumps, shows an overview, blacks out and loops', async ({ page }) => {
    await open(page);
    await page.keyboard.press('5');
    await page.keyboard.press('Enter');
    await at(page, 'chart');
    await page.keyboard.press('o');
    await expect(page.locator('.ak-slide:visible')).toHaveCount(15);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await at(page, 'mix');
    await page.keyboard.press('b');
    await expect(page.locator('.ak-veil')).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('.ak-veil')).toBeHidden();
    await at(page, 'mix');
    await page.keyboard.press('l');
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowRight');
    await at(page, 'cover');
  });

  test('autoplays and stops on the same control', async ({ page }) => {
    await page.clock.install();
    await open(page);
    await page.keyboard.press('a');
    await page.clock.runFor(8100);
    await at(page, 'agenda');
    await page.keyboard.press('a');
    await page.clock.runFor(16_000);
    await at(page, 'agenda');
  });

  test('restores the position after reopening and can start over', async ({ page }) => {
    await open(page);
    await page.keyboard.press('5');
    await page.keyboard.press('Enter');
    await page.reload();
    await at(page, 'chart');
    await page.getByRole('button', { name: 'Start over' }).click();
    await at(page, 'cover');
  });

  test('leaves keys alone while someone is typing', async ({ page }) => {
    await open(page);
    await page.evaluate(() => {
      const box = document.createElement('div');
      box.contentEditable = 'true';
      box.id = 'typing';
      box.textContent = 'note';
      document.body.append(box);
      box.focus();
    });
    for (const key of ['ArrowRight', 'Space', 'b', 'o', 'End']) await page.keyboard.press(key);
    await at(page, 'cover');
    await expect(page.locator('.ak-veil')).toBeHidden();
  });

  test('tucks the chrome away when fullscreen is refused, and Escape leaves', async ({ page }) => {
    await open(page);
    await page.evaluate(() => {
      document.documentElement.requestFullscreen = () => Promise.reject(new Error('denied'));
    });
    await page.keyboard.press('f');
    await expect(page.locator('html')).toHaveClass(/ak-immersive/);
    await expect(page.locator('.ak-toast')).toContainText('not available');
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).not.toHaveClass(/ak-immersive/);
  });

  test('names controls and slides and keeps focus visible', async ({ page }) => {
    await open(page);
    await expect(page.getByRole('navigation', { name: 'Presentation controls' })).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('[data-ak-status]')).toContainText('Slide 2 of 15');
    await page.keyboard.press('Tab');
    const focused = page.locator(':focus');
    await expect(focused).toHaveAccessibleName(/.+/);
    expect(await focused.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none');
    await page.keyboard.press('?');
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
  });

  test('freezes on a clean final state', async ({ page }) => {
    await open(page);
    await page.evaluate(() =>
      (window as unknown as DeckWindow).akDeck.freeze({ slideId: 'process' }),
    );
    await expect(page.locator('.ak-bar')).toBeHidden();
    await expect(current(page).locator('[data-step="3"]').first()).toBeVisible();
    await page.keyboard.press('ArrowLeft');
    await at(page, 'process');
  });

  test('scales the stage with the window', async ({ page }) => {
    await open(page, '#s-chart');
    for (const [width, height] of [
      [1280, 720],
      [1920, 1080],
      [3840, 2160],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect
        .poll(async () => (await current(page).locator('.ak-stage').boundingBox())?.width)
        .toBeCloseTo(width, 0);
    }
  });

  test('reduced motion shows changes at once', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    await page.keyboard.press('ArrowRight');
    const animation = await current(page)
      .locator('.ak-frame')
      .evaluate((el) => getComputedStyle(el).animationName);
    expect(animation).toBe('none');
  });
});

test.describe('deck on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('reflows without sideways scrolling and follows swipes', async ({ page }) => {
    await open(page);
    const session = await page.context().newCDPSession(page);
    const swipe = async (from: number, to: number) => {
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: from, y: 420 }],
      });
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: to, y: 420 }],
      });
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await swipe(320, 60);
    await at(page, 'agenda');
    await swipe(60, 320);
    await at(page, 'cover');
    for (let i = 0; i < 15; i += 1) {
      const over = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(over).toBeLessThanOrEqual(0);
      await page.evaluate(() => (window as unknown as DeckWindow).akDeck.next());
    }
  });
});

test.describe('deck without script and on paper', () => {
  test.use({ javaScriptEnabled: false, viewport: { width: 1280, height: 720 } });

  test('shows every visible slide in its final state', async ({ page }) => {
    await open(page);
    await expect(page.locator('.ak-slide:visible')).toHaveCount(15);
    await expect(page.locator('[data-step]').filter({ visible: false })).toHaveCount(0);
    await expect(page.locator('.ak-bar')).toBeHidden();
  });

  test('prints one page per slide', async ({ page }) => {
    await open(page);
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    const text = pdf.toString('latin1');
    expect(text.match(/\/Type\s*\/Page\b/g)).toHaveLength(15);
  });
});
