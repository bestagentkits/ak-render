import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { buildDeckEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { DECK_EDITOR_RUNTIME } from '../../src/deck/editor/deck-runtime.generated.js';
import { compileDeck } from '../../src/deck/html/compile.js';

let html: string;
// The editor's slide frames are sandboxed without scripts; trace recording injects one.
test.use({ trace: 'off', viewport: { width: 1440, height: 900 } });

test.beforeAll(async () => {
  html = compileDeck(readFileSync('fixtures/decks/motion.yaml', 'utf8'), {
    editable: true,
    editorRuntime: DECK_EDITOR_RUNTIME,
    editorCompiler: await buildDeckEditorCompiler(),
  }).html;
});

async function open(page: Page): Promise<string[]> {
  const file = test.info().outputPath('editor.html');
  writeFileSync(file, html);
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('request', (r) => {
    if (!/^(file|data|blob|about):/.test(r.url())) problems.push(`request ${r.url()}`);
  });
  await page.goto(pathToFileURL(file).href);
  return problems;
}

/** How far the canvas has moved an object from its frame, as the preview drew it. */
const drawn = (page: Page, id: string) =>
  page
    .frameLocator('.ak-de-canvas iframe')
    .locator(`#ak-o-${id}`)
    .evaluate((el) => {
      const style = getComputedStyle(el);
      return { translate: style.translate, opacity: style.opacity };
    });
const scrub = (page: Page, value: number) =>
  page.locator('[data-key="motion-scrub"]').evaluate((el, to) => {
    (el as HTMLInputElement).value = String(to);
    el.dispatchEvent(new Event('input'));
  }, value);

test('previews, scrubs, reorders, locks and undoes tracks', async ({ page }) => {
  const problems = await open(page);
  await page.locator('[data-slide="two"], [data-thumb="two"]').first().click();
  await page.locator('[data-key="layer-left"]').click();
  const panel = page.locator('.ak-de-inspector');
  const go = panel.locator('[data-track="l-go"]');
  await expect(go).toContainText('3. Emphasis');

  await scrub(page, 0);
  // At the start the split still sits where the object it grows from was.
  expect((await drawn(page, 'left')).translate).not.toBe('none');
  await scrub(page, 1000);
  expect(Number((await drawn(page, 'left')).opacity)).toBeLessThan(0.01);
  await panel.locator('[data-action="motion-stop"]').click();
  expect((await drawn(page, 'left')).opacity).toBe('1');

  await go.locator('[data-action="track-earlier"]').click();
  await expect(go).toContainText('2. Emphasis');
  await page.keyboard.press('Control+z');
  await expect(go).toContainText('3. Emphasis');

  await panel.locator('[data-action="add-emphasis"]').click();
  await expect(panel.locator('[data-track]')).toHaveCount(3);
  await page.locator('[data-action="undo"]').click();
  await expect(panel.locator('[data-track]')).toHaveCount(2);

  await panel.locator('[data-lock="motion"]').check();
  await go.locator('[data-action="track-remove"]').click();
  await expect(page.locator('.ak-ed-status')).toContainText('Unlock Motion');
  await expect(panel.locator('[data-track]')).toHaveCount(2);
  expect(problems).toEqual([]);
});

async function chooseLeft(page: Page) {
  await page.locator('[data-slide="two"], [data-thumb="two"]').first().click();
  await page.locator('[data-key="layer-left"]').click();
  return page.locator('.ak-de-inspector');
}

test('puts the canvas back when a preview has played', async ({ page }) => {
  const problems = await open(page);
  const panel = await chooseLeft(page);
  await panel.locator('[data-action="motion-play"]').click();
  await expect.poll(async () => (await drawn(page, 'left')).translate).not.toBe('none');
  // The last frame has moved the shape and faded it out; a finished preview lets go.
  await expect
    .poll(() => drawn(page, 'left'), { timeout: 10_000 })
    .toEqual({ translate: 'none', opacity: '1' });
  expect(problems).toEqual([]);
});

test('scrubbing a clean preview leaves undo and redo for actual edits', async ({ page }) => {
  const problems = await open(page);
  const panel = await chooseLeft(page);
  const scrubber = panel.locator('[data-key="motion-scrub"]');
  const undo = page.locator('[data-action="undo"]');
  const redo = page.locator('[data-action="redo"]');
  const status = page.locator('.ak-ed-status');
  await expect(undo).toBeDisabled();
  await scrubber.press('ArrowLeft');
  await expect(scrubber).toHaveValue('999');
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  await expect(status).toHaveAttribute('data-state', 'clean');

  const duration = panel.locator('[data-key="track-l-go-duration"]');
  await duration.fill('950');
  await expect(undo).toBeEnabled();
  await duration.press('Tab');
  await expect(status).toHaveAttribute('data-state', 'dirty');
  await undo.click();
  await expect(duration).toHaveValue('800');
  await scrubber.press('ArrowLeft');
  await expect(undo).toBeDisabled();
  await expect(redo).toBeEnabled();
  await expect(status).toHaveAttribute('data-state', 'clean');
  expect(problems).toEqual([]);
});

test('clearing a motion number keeps the authored timing and path with no undo step', async ({
  page,
}) => {
  const problems = await open(page);
  const panel = await chooseLeft(page);
  for (const [key, previous] of [
    ['track-l-go-duration', '800'],
    ['track-l-go-x0', '900'],
    ['step', '0'],
  ] as const) {
    const number = panel.locator(`[data-key="${key}"]`);
    await number.fill('');
    await number.press('Tab');
    await expect(number).toHaveValue(previous);
    await expect(page.locator('[data-action="undo"]')).toBeDisabled();
  }
  expect(problems).toEqual([]);
});

test('moving beyond either end of the track list adds no undo step', async ({ page }) => {
  const problems = await open(page);
  const panel = await chooseLeft(page);
  const undo = page.locator('[data-action="undo"]');
  const later = panel.locator('[data-track="l-out"] [data-action="track-later"]');
  await expect(later).toBeDisabled();
  await later.evaluate((button: HTMLButtonElement) => button.click());
  await expect(undo).toBeDisabled();
  await page.locator('[data-key="layer-chart"]').click();
  const earlier = panel.locator('[data-track="c-in"] [data-action="track-earlier"]');
  await expect(earlier).toBeDisabled();
  await earlier.evaluate((button: HTMLButtonElement) => button.click());
  await expect(undo).toBeDisabled();
  expect(problems).toEqual([]);
});

test('keeps focus when a path is removed and added by keyboard', async ({ page }) => {
  const problems = await open(page);
  const panel = await chooseLeft(page);
  const go = panel.locator('[data-track="l-go"]');
  await go.locator('[data-action="path-remove"]').press('Enter');
  const add = go.locator('[data-action="path-new"]');
  await expect(add).toBeFocused();
  await add.press('Enter');
  await expect(go.locator('[data-key="track-l-go-x0"]')).toBeFocused();
  expect(problems).toEqual([]);
});

test('keeps focus in the tracks when one is removed', async ({ page }) => {
  const problems = await open(page);
  const panel = await chooseLeft(page);
  await panel.locator('[data-track="l-go"] [data-action="track-remove"]').press('Enter');
  await expect(panel.locator('[data-track="l-out"] [data-action="track-remove"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(panel.locator('[data-action="add-exit"]')).toBeFocused();
  expect(problems).toEqual([]);
});

test('acts on the deck as it is now after a redraw', async ({ page }) => {
  const problems = await open(page);
  const panel = page.locator('.ak-de-inspector');
  // Nothing selected shows the slide's own panel.
  await page.locator('[data-slide="two"], [data-thumb="two"]').first().click();
  const kind = panel.locator('[data-key="transition"]');
  await kind.selectOption('fade');
  const duration = panel.locator('[data-key="transition-duration"]');
  await duration.fill('800');
  await duration.press('Enter');
  await expect(kind).toHaveValue('fade');

  await page.locator('[data-key="layer-left"]').click();
  const go = panel.locator('[data-track="l-go"]');
  await go.locator('[data-action="track-earlier"]').click();
  await expect(go).toContainText('2. Emphasis');
  await go.locator('[data-action="track-earlier"]').click();
  await expect(go).toContainText('1. Emphasis');
  await expect(go.locator('[data-action="track-earlier"]')).toBeDisabled();
  await expect(go.locator('[data-action="track-later"]')).toBeFocused();

  const x = go.locator('[data-key="track-l-go-x0"]');
  await x.fill('910');
  await x.press('Enter');
  const y = go.locator('[data-key="track-l-go-y1"]');
  await y.fill('480');
  await y.press('Enter');
  await expect(x).toHaveValue('910');

  expect(problems).toEqual([]);
});

test('draws track controls as controls, in one column width', async ({ page }) => {
  await open(page);
  const panel = await chooseLeft(page);
  const go = panel.locator('[data-track="l-go"]');
  for (const action of ['track-earlier', 'track-remove', 'path-add']) {
    await expect(go.locator(`[data-action="${action}"]`)).not.toHaveCSS(
      'border-top-color',
      'rgba(0, 0, 0, 0)',
    );
  }
  const widths = await go
    .locator(':scope > .ak-de-field')
    .evaluateAll((fields) => fields.map((f) => Math.round(f.getBoundingClientRect().width)));
  expect(new Set(widths).size).toBe(1);
  await expect(go.locator('[data-key="track-l-go-easing"] option:checked')).toHaveText('Smooth');
  await go.screenshot({ path: test.info().outputPath('track.png') });
  await panel.screenshot({ path: test.info().outputPath('inspector.png') });
});
