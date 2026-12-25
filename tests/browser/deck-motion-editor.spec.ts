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
  await expect(page.locator('.ak-ed-status')).toContainText('motion lock');
  await expect(panel.locator('[data-track]')).toHaveCount(2);
  expect(problems).toEqual([]);
});
