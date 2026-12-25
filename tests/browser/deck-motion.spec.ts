import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';

const { html } = compileDeck(readFileSync('fixtures/decks/motion.yaml', 'utf8'));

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
