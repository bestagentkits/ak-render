import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';
import { compilePresenterDeck } from '../../src/deck/presenter/compile-presenter.js';

const source = readFileSync('fixtures/decks/motion.yaml', 'utf8');
const { html } = compileDeck(source);

async function open(page: Page): Promise<string[]> {
  const file = test.info().outputPath('motion.html');
  writeFileSync(file, html);
  const problems: string[] = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('request', (r) => {
    if (!/^(file|data):/.test(r.url())) problems.push(`request ${r.url()}`);
  });
  await page.goto(pathToFileURL(file).href);
  return problems;
}

const deck = (page: Page, call: string) =>
  page.evaluate((code) => new Function(`return window.akDeck.${code}`)(), call);
const finish = (page: Page) =>
  page.evaluate(() => {
    for (const animation of document.getAnimations()) animation.finish();
  });
const running = (page: Page) => page.evaluate(() => document.getAnimations().length);
const box = (page: Page, id: string) =>
  page.locator(`#ak-o-${id}`).evaluate((el) => {
    const { x, y, width } = el.getBoundingClientRect();
    return { x: Math.round(x), y: Math.round(y), width: Math.round(width) };
  });

test.describe('deck motion', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('morphs a split, plays builds in order and reverses them', async ({ page }) => {
    const problems = await open(page);
    const hero = await box(page, 'hero');
    await deck(page, 'next()');
    await expect(page.locator('.ak-slide.is-current')).toHaveAttribute('data-ak-slide', 'two');
    // The split starts where the hero was.
    await page.evaluate(() => {
      for (const animation of document.getAnimations()) animation.pause();
      for (const animation of document.getAnimations()) animation.currentTime = 0;
    });
    expect(await box(page, 'left')).toEqual(hero);
    // What has no partner fades out of the slide left behind; the hero is not drawn twice.
    await expect(page.locator('.ak-slide.is-leaving #ak-o-lone')).toBeVisible();
    await expect(page.locator('#ak-o-hero')).toBeHidden();
    await finish(page);
    await expect(page.locator('.is-leaving')).toHaveCount(0);

    const home = await box(page, 'left');
    await expect(page.locator('#ak-o-chart')).toBeHidden();
    await expect(page.locator('#ak-o-right')).toBeHidden();
    await deck(page, 'next()');
    await expect(page.locator('#ak-o-chart')).toBeVisible();
    await expect(page.locator('#ak-o-right')).toBeVisible();
    await finish(page);
    await deck(page, 'next()');
    await finish(page);
    expect((await box(page, 'left')).y).toBeGreaterThan(home.y + 250);
    await deck(page, 'next()');
    await finish(page);
    await expect(page.locator('#ak-o-left')).toBeHidden();

    // Backwards: the exit returns, then the path is undone.
    await deck(page, 'previous()');
    await finish(page);
    await expect(page.locator('#ak-o-left')).toBeVisible();
    await deck(page, 'previous()');
    await finish(page);
    expect(await box(page, 'left')).toEqual(home);
    await deck(page, 'previous()');
    await finish(page);
    await expect(page.locator('#ak-o-chart')).toBeHidden();
    await deck(page, 'previous()');
    await finish(page);
    await expect(page.locator('.ak-slide.is-current')).toHaveAttribute('data-ak-slide', 'one');
    await expect(page.locator('#ak-o-hero')).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('gives the same picture by jumping as by stepping', async ({ page }) => {
    await open(page);
    await deck(page, "goTo('two', 2)");
    await finish(page);
    const jumped = await box(page, 'left');
    await deck(page, "goTo('two', 0)");
    await deck(page, 'next()');
    await finish(page);
    await deck(page, 'next()');
    await finish(page);
    expect(await box(page, 'left')).toEqual(jumped);
  });

  test('shows every object at its frame for capture, overview and print', async ({ page }) => {
    await open(page);
    await deck(page, "goTo('two', 'final')");
    await finish(page);
    await expect(page.locator('#ak-o-left')).toBeHidden();
    for (const show of ['print', 'capture'] as const) {
      if (show === 'print') await page.emulateMedia({ media: 'print' });
      else await deck(page, "freeze({ slideId: 'two' })");
      await expect(page.locator('#ak-o-left')).toBeVisible();
      expect((await box(page, 'left')).width).toBeGreaterThan(0);
      await expect(page.locator('#ak-o-left')).toHaveCSS('translate', 'none');
      await page.emulateMedia({ media: 'screen' });
    }
    expect(await running(page)).toBe(0);
  });

  test('leaves exited objects out of a preview pinned to a step', async ({ page }) => {
    await open(page);
    await deck(page, "freeze({ slideId: 'two', step: 2 })");
    await expect(page.locator('#ak-o-left')).toBeVisible();
    await deck(page, "freeze({ slideId: 'two', step: 3 })");
    await expect(page.locator('#ak-o-left')).toBeHidden();
    await deck(page, "freeze({ slideId: 'two', step: 'final' })");
    await expect(page.locator('#ak-o-left')).toBeVisible();
  });

  test('plays in the presenter and its audience window', async ({ page, context }) => {
    const file = test.info().outputPath('presenter.html');
    writeFileSync(file, compilePresenterDeck(source).html);
    const problems: string[] = [];
    context.on('page', (p) => p.on('pageerror', (e) => problems.push(e.message)));
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
    await page.goto(pathToFileURL(file).href);
    await expect(page.locator('[data-apv-count]')).toHaveText('1 / 2');
    const opened = context.waitForEvent('page');
    await page.keyboard.press('w');
    const audience = await opened;
    await expect(page.locator('[data-apv-status]')).toContainText('connected');
    await page.keyboard.press('ArrowRight');
    await expect(audience.locator('.ak-slide.is-current')).toHaveAttribute('data-ak-slide', 'two');
    await expect(audience.locator('#ak-o-chart')).toBeHidden();
    await page.keyboard.press('ArrowRight');
    await expect(audience.locator('#ak-o-chart')).toBeVisible();
    await expect(audience.locator('#ak-o-chart')).toHaveAttribute('data-ak-cued', '');
    expect(problems).toEqual([]);
  });

  test('wipes a diagram in on its click', async ({ page }) => {
    const file = test.info().outputPath('diagram.html');
    writeFileSync(
      file,
      compileDeck({
        kind: 'deck',
        version: 1,
        meta: { title: 'Diagram reveal' },
        slides: [
          {
            id: 'flow',
            layout: 'title-content',
            objects: [
              { id: 'title', type: 'text', slot: 'title', text: 'Request path' },
              {
                id: 'path',
                type: 'block',
                frame: { x: 80, y: 200, w: 1120, h: 440 },
                block: {
                  type: 'diagram-panel',
                  title: 'Request path',
                  spec: {
                    meta: { title: 'Request path' },
                    components: [
                      { id: 'gateway', label: 'Gateway' },
                      { id: 'queue', label: 'Queue' },
                    ],
                    connections: [{ from: 'gateway', to: 'queue' }],
                  },
                },
                animation: [
                  {
                    id: 'd-in',
                    kind: 'entrance',
                    preset: 'wipe',
                    trigger: 'click',
                    delayMs: 0,
                    durationMs: 1000,
                    easing: 'standard',
                  },
                ],
              },
            ],
          },
        ],
      }).html,
    );
    await page.goto(pathToFileURL(file).href);
    const diagram = page.locator('#ak-o-path');
    await expect(diagram).toBeHidden();
    await deck(page, 'next()');
    await page.evaluate(() => {
      for (const animation of document.getAnimations()) {
        animation.pause();
        animation.currentTime = 500;
      }
    });
    await expect(diagram).toHaveCSS('clip-path', /^inset\(0px [1-9]/);
    await expect(diagram.getByRole('listitem')).toHaveCount(2);
    await finish(page);
    await expect(diagram).toHaveCSS('clip-path', /^inset\(0px( 0(px|%))?/);
  });

  test('moves nothing under reduced motion and still reveals and removes', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const problems = await open(page);
    await deck(page, 'next()');
    expect(await running(page)).toBe(0);
    await expect(page.locator('.is-leaving')).toHaveCount(0);
    await expect(page.locator('#ak-o-chart')).toBeHidden();
    await deck(page, 'next()');
    await expect(page.locator('#ak-o-chart')).toBeVisible();
    await deck(page, 'next()');
    await deck(page, 'next()');
    await expect(page.locator('#ak-o-left')).toBeHidden();
    expect(await running(page)).toBe(0);
    expect(problems).toEqual([]);
  });

  test('reads complete without script', async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await open(page);
    for (const id of ['hero', 'chart', 'left', 'right']) {
      await expect(page.locator(`#ak-o-${id}`)).toBeVisible();
    }
    await context.close();
  });
});

/** A morph from a slide left with a chart unrevealed, a shape moved and one gone. */
const leftSource = {
  kind: 'deck',
  version: 1,
  meta: { title: 'As it was left' },
  slides: [
    {
      id: 'one',
      layout: 'chart',
      objects: [
        { id: 'head', type: 'text', slot: 'title', text: 'Before' },
        {
          id: 'mover',
          type: 'shape',
          shape: 'rect',
          frame: { x: 100, y: 200, w: 200, h: 100 },
          animation: [
            {
              id: 'm-go',
              kind: 'emphasis',
              trigger: 'click',
              delayMs: 0,
              durationMs: 200,
              easing: 'standard',
              path: [
                { x: 100, y: 200 },
                { x: 100, y: 500 },
              ],
            },
          ],
        },
        {
          id: 'later',
          type: 'shape',
          shape: 'rect',
          step: 2,
          frame: { x: 500, y: 200, w: 150, h: 80 },
        },
      ],
    },
    {
      id: 'two',
      layout: 'chart',
      transition: {
        kind: 'morph',
        durationMs: 1000,
        easing: 'standard',
        map: [{ from: 'mover', to: ['landed'] }],
      },
      objects: [
        { id: 'head2', type: 'text', slot: 'title', text: 'After' },
        {
          id: 'landed',
          type: 'shape',
          shape: 'rect',
          frame: { x: 800, y: 200, w: 200, h: 100 },
          animation: [
            {
              id: 'l-go',
              kind: 'emphasis',
              trigger: 'click',
              delayMs: 0,
              durationMs: 200,
              easing: 'standard',
              path: [
                { x: 800, y: 200 },
                { x: 800, y: 450 },
              ],
            },
          ],
        },
        { id: 'tilted', type: 'shape', shape: 'rect', frame: { x: 500, y: 400, w: 200, h: 100 } },
      ],
    },
  ],
};

/** Holds every running animation at its first frame. */
const firstFrame = (page: Page) =>
  page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      animation.pause();
      animation.currentTime = 0;
    }
  });

async function openDeck(page: Page, source: unknown): Promise<void> {
  const file = test.info().outputPath('deck.html');
  writeFileSync(file, compileDeck(source as Parameters<typeof compileDeck>[0]).html);
  await page.goto(pathToFileURL(file).href);
}

test.describe('the slide left behind', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  for (const matched of [false, true]) {
    test(`keeps a plain step mid-fade when leaving the slide ${matched ? 'with' : 'without'} a morph partner`, async ({
      page,
    }) => {
      const source = structuredClone(leftSource);
      if (matched) source.slides[1]?.transition?.map.push({ from: 'later', to: ['tilted'] });
      await openDeck(page, source);
      await deck(page, 'next()');
      await finish(page);
      const { before, after } = await page.locator('#ak-o-later').evaluate((el, paired) => {
        const player = (window as unknown as { akDeck: { next(): void } }).akDeck;
        player.next();
        for (const animation of el.getAnimations()) {
          animation.pause();
          animation.currentTime = Number(animation.effect?.getTiming().duration) / 2;
        }
        const before = Number(getComputedStyle(el).opacity);
        player.next();
        const target = paired ? document.getElementById('ak-o-tilted') : el;
        if (!target) throw new Error('Missing morph partner');
        for (const animation of target.getAnimations()) {
          animation.pause();
          animation.currentTime = 0;
        }
        return { before, after: Number(getComputedStyle(target).opacity) };
      }, matched);
      expect(before).toBeGreaterThan(0);
      expect(before).toBeLessThan(1);
      expect(after).toBeCloseTo(before, 4);
    });
  }

  test('is drawn as it was left, going forward', async ({ page }) => {
    await openDeck(page, leftSource);
    await deck(page, 'next()');
    await finish(page);
    const moved = await box(page, 'mover');
    await expect(page.locator('#ak-o-later')).toBeHidden();
    await deck(page, "goTo('two', 0)");
    await firstFrame(page);
    await expect(page.locator('#ak-o-later')).toBeHidden();
    // The morph grows out of where the path left the shape, not out of its frame.
    expect(await box(page, 'landed')).toEqual(moved);
  });

  test('is drawn as it was left, going back', async ({ page }) => {
    await openDeck(page, leftSource);
    await deck(page, "goTo('two', 1)");
    await finish(page);
    const moved = await box(page, 'landed');
    await deck(page, "goTo('two', 0)");
    await finish(page);
    await deck(page, "goTo('two', 1)");
    await finish(page);
    const home = await box(page, 'tilted');
    await deck(page, "goTo('one', 'final')");
    await firstFrame(page);
    expect(await box(page, 'mover')).toEqual(moved);
    expect(await box(page, 'tilted')).toEqual(home);
    // And it arrives at where the slide it returns to has its shape.
    await page.evaluate(() => {
      for (const animation of document.getAnimations()) animation.currentTime = 999.9;
    });
    const arriving = await box(page, 'mover');
    await finish(page);
    expect(arriving).toEqual(await box(page, 'mover'));
    expect(arriving.y).toBeGreaterThan(400);
  });

  test('keeps what was unrevealed or gone out of the fade', async ({ page }) => {
    await open(page);
    await deck(page, "goTo('two', 0)");
    await finish(page);
    await deck(page, "goTo('one', 'final')");
    await firstFrame(page);
    await expect(page.locator('#ak-o-chart')).toBeHidden();
    await expect(page.locator('#ak-o-right')).toBeHidden();
  });
});

test.describe('printing a deck with motion', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  const turning = {
    kind: 'deck',
    version: 1,
    meta: { title: 'Turned' },
    slides: [
      leftSource.slides[0],
      {
        ...leftSource.slides[1],
        objects: [
          ...(leftSource.slides[1]?.objects.slice(0, 2) ?? []),
          {
            id: 'tilted',
            type: 'shape',
            shape: 'rect',
            frame: { x: 500, y: 400, w: 200, h: 100, rotation: 10 },
            animation: [
              {
                id: 't-turn',
                kind: 'emphasis',
                trigger: 'click',
                delayMs: 0,
                durationMs: 200,
                easing: 'standard',
                keyframes: [
                  { offset: 0, rotation: 0 },
                  { offset: 1, rotation: 45 },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
  const drawn = (page: Page, id: string) =>
    page.locator(`#ak-o-${id}`).evaluate((el) => {
      const style = getComputedStyle(el);
      return [style.rotate, style.translate, style.scale, style.opacity, style.visibility];
    });

  test('puts a turned object at the angle of its frame', async ({ page }) => {
    await openDeck(page, turning);
    await deck(page, "goTo('two', 2)");
    await finish(page);
    await expect(page.locator('#ak-o-tilted')).toHaveCSS('rotate', '55deg');
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('#ak-o-tilted')).toHaveCSS('rotate', '10deg');
  });

  test('prints every object at its frame in the middle of a transition', async ({ page }) => {
    await openDeck(page, turning);
    await deck(page, 'next()');
    await finish(page);
    await deck(page, "goTo('two', 0)");
    await page.evaluate(() => {
      for (const animation of document.getAnimations()) {
        animation.pause();
        animation.currentTime = 500;
      }
    });
    await page.emulateMedia({ media: 'print' });
    for (const id of ['head', 'mover', 'later', 'head2', 'landed']) {
      expect(await drawn(page, id), id).toEqual(['none', 'none', 'none', '1', 'visible']);
    }
    for (const frame of await page.locator('.ak-slide, .ak-frame').all()) {
      await expect(frame).toHaveCSS('opacity', '1');
    }
  });
});
