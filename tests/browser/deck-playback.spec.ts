import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';
import { changed, decodePng } from './deck-matrix-paint.js';

const { html } = compileDeck(readFileSync('fixtures/decks/keynote-en.yaml', 'utf8'));

type DeckWindow = Window & {
  akDeck: {
    goTo(slideId: string, step?: number): boolean;
    next(): boolean;
    ready: Promise<unknown>;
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

  test('keeps a chart caption clear of the controls on a short screen', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 432 });
    const problems = await open(page, '#s-chart');
    await page.locator('body > .ak-bar button').first().focus();
    await expect(current(page).locator('.ak-slot-caption')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('caption.png') });
    for (const [width, height] of [
      [768, 432],
      [1024, 576],
      [1280, 720],
      [768, 432],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect
        .poll(() =>
          page.evaluate(() => {
            const caption = document.querySelector('.is-current .ak-slot-caption');
            const bar = document.querySelector('body > .ak-bar');
            if (!caption || !bar) throw new Error('Missing caption or toolbar');
            return bar.getBoundingClientRect().top - caption.getBoundingClientRect().bottom;
          }),
        )
        .toBeGreaterThanOrEqual(0);
    }
    await page.keyboard.press('o');
    await expect(page.locator('.ak-slide:visible')).toHaveCount(15);
    await page.keyboard.press('Escape');
    await page.evaluate(() =>
      (window as unknown as DeckWindow).akDeck.freeze({ slideId: 'chart' }),
    );
    await expect
      .poll(async () => (await current(page).locator('.ak-stage').boundingBox())?.width)
      .toBeCloseTo(768, 0);
    expect(problems).toEqual([]);
  });

  for (const mode of ['direct load', 'resize'] as const) {
    test(`paints chart labels in their boxes at 768 after ${mode}`, async ({ page }) => {
      const small = { width: 768, height: 432 };
      const warnings: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'warning') warnings.push(message.text());
      });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      if (mode === 'direct load') await page.setViewportSize(small);
      const problems = await open(page, '#s-chart');
      await page.evaluate(() => (window as unknown as DeckWindow).akDeck.ready);
      if (mode === 'resize') await page.setViewportSize(small);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      // SVG layout reported the right boxes even while Chromium painted the
      // numbers at the old scale. Compare the actual ink in each box.
      const labels = current(page).locator('svg.ak-plot--wide text');
      const boxes = await labels.evaluateAll((nodes) =>
        nodes.map((node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return { x, y, width, height, text: node.textContent };
        }),
      );
      expect(boxes).toHaveLength(17);
      const painted = decodePng(
        await page.screenshot({ path: test.info().outputPath('labels.png') }),
      );
      await labels.evaluateAll((nodes) => {
        for (const node of nodes) (node as SVGTextElement).style.visibility = 'hidden';
      });
      const bare = decodePng(await page.screenshot());
      const missing = boxes.filter((box) => changed(painted, bare, [box]).length < 4);
      expect(missing.map((box) => box.text)).toEqual([]);
      expect([...problems, ...warnings]).toEqual([]);
    });
  }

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

test.describe('deck focus and dialogs', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('holds focus in help and jump dialogs and gives it back', async ({ page }) => {
    await open(page);
    for (const name of ['help', 'jump']) {
      const help = page.locator(`.ak-bar [data-ak-do="${name}"]`);
      await help.focus();
      await page.keyboard.press('Enter');
      const dialog = page.locator(`[data-ak-panel="${name}"]`);
      await expect(dialog).toBeVisible();
      await expect(page.locator('body > .ak-bar')).toHaveAttribute('inert', '');
      for (let i = 0; i < 12; i += 1) {
        await page.keyboard.press(i < 6 ? 'Tab' : 'Shift+Tab');
        const outside = await dialog.evaluate(
          (el) => document.activeElement !== document.body && !el.contains(document.activeElement),
        );
        expect(outside).toBe(false);
      }
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(help).toBeFocused();
      await expect(page.locator('[inert]')).toHaveCount(0);
    }
  });

  test('leaves focus on the chosen slide, so Enter does not reopen the overview', async ({
    page,
  }) => {
    await open(page);
    await page.locator('.ak-bar [data-ak-do="overview"]').click();
    await page.getByRole('button', { name: /^Go to Slide 3 of/ }).click();
    await expect(page.locator('.ak-overview')).toHaveCount(0);
    await expect(current(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.ak-overview')).toHaveCount(0);
  });

  test('keeps the step across a reload', async ({ page }) => {
    await open(page);
    await page.evaluate(() => (window as unknown as DeckWindow).akDeck.goTo('process', 1));
    await page.reload();
    await at(page, 'process');
    await expect(current(page)).toHaveAttribute('data-ak-step', '1');
  });
});

test.describe('deck on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('only lifts a black screen on a swipe', async ({ page }) => {
    await open(page);
    await page.keyboard.press('b');
    const session = await page.context().newCDPSession(page);
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: 320, y: 420 }],
    });
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: 60, y: 420 }],
    });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(page.locator('.ak-veil')).toBeHidden();
    await at(page, 'cover');
  });

  test('keeps every shape with alt text, visible and in reading order', async ({ page }) => {
    const kinds = ['rect', 'round-rect', 'ellipse', 'triangle', 'line', 'arrow'] as const;
    const deck = compileDeck({
      kind: 'deck',
      version: 1,
      meta: { title: 'Shapes' },
      slides: [
        {
          id: 'a',
          layout: 'blank',
          objects: [
            ...kinds.map((shape, i) => ({
              type: 'shape',
              shape,
              alt: `Meaning of ${shape}`,
              frame: { x: 80 + (i % 3) * 400, y: 80 + Math.floor(i / 3) * 240, w: 320, h: 160 },
            })),
            { type: 'shape', shape: 'rect', frame: { x: 0, y: 600, w: 1280, h: 20 } },
            { type: 'shape', shape: 'arrow', frame: { x: 0, y: 660, w: 200, h: 40 } },
          ],
        },
      ],
    } as never);
    const file = test.info().outputPath('shapes.html');
    writeFileSync(file, deck.html);
    await page.goto(pathToFileURL(file).href);
    const tops: number[] = [];
    for (const shape of kinds) {
      const name = `Meaning of ${shape}`;
      await expect(page.getByRole('img', { name })).toHaveCount(1);
      const words = page.getByText(name, { exact: true });
      await expect(words).toBeVisible();
      tops.push((await words.boundingBox())?.y ?? -1);
      const box = await page.locator('.ak-obj-shape.ak-described', { has: words }).boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(40);
    }
    expect(tops).toEqual([...tops].sort((x, y) => x - y));
    const plain = page.locator('.ak-obj-shape:not(.ak-described)');
    // A plain box, or an arrow that joins nothing shown, is decoration.
    await expect(plain.first()).toBeHidden();
    await expect(plain.last()).toBeHidden();
  });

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

test.describe('focus and autoplay', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('a jump and an in-deck link leave focus on the chosen slide', async ({ page }) => {
    await open(page);
    await page.locator('.ak-bar [data-ak-do="jump"]').click();
    await page.locator('[data-ak-panel="jump"] input').fill('3');
    await page.keyboard.press('Enter');
    await expect(current(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-ak-panel="jump"]')).toBeHidden();
    await page.evaluate(() => {
      location.hash = document.querySelector('.ak-slide')?.id ?? '';
    });
    await at(page, 'cover');
    await expect(current(page)).toBeFocused();
    await page.locator('.ak-bar [data-ak-do="jump"]').click();
    await page.keyboard.press('Escape');
    await expect(page.locator('.ak-bar [data-ak-do="jump"]')).toBeFocused();
  });

  for (const [name, openKey, closeKey] of [
    ['the black screen', 'b', 'b'],
    ['help', '?', 'Escape'],
    ['the overview', 'o', 'Escape'],
  ] as const) {
    test(`autoplay waits while ${name} is open`, async ({ page }) => {
      await page.clock.install();
      await open(page);
      await page.keyboard.press('a');
      await page.keyboard.press(openKey);
      await page.clock.runFor(60_000);
      await at(page, 'cover');
      await page.keyboard.press(closeKey);
      await page.clock.runFor(60_000);
      await expect(current(page)).not.toHaveAttribute('data-ak-slide', 'cover');
    });
  }
});

test.describe('printing decks of several lengths', () => {
  for (const count of [1, 3, 100]) {
    test(`${count} slides make ${count} pages`, async ({ page }) => {
      const slides = Array.from({ length: count }, (_, i) => ({
        id: `s${i}`,
        layout: 'title-content',
        objects: [{ type: 'text', slot: 'title', text: `Slide ${i + 1}` }],
      }));
      const file = test.info().outputPath('print.html');
      writeFileSync(
        file,
        compileDeck({ kind: 'deck', version: 1, meta: { title: 'Print' }, slides }).html,
      );
      await page.goto(pathToFileURL(file).href);
      const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
      expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(count);
    });
  }
});
