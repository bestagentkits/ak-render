/** Auto layout handles and text edited where it is drawn. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { field, layer, row, type Studio, state, test } from './canvas-studio-support.js';

const saved = async (page: Page, studio: Studio) => {
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  return JSON.parse(readFileSync(join(studio.folder, 'demo.akdesign'), 'utf8')).nodes;
};

test.beforeEach(async ({ page, studio }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await studio.open(page);
});

test('gap and padding are set from the panel and by dragging a handle', async ({
  page,
  studio,
}) => {
  await row(page, 'row').click();
  await field(page, 'Gap').fill('20');
  await field(page, 'Gap').press('Enter');
  const before = (await layer(page, 'chip2').boundingBox()) as { x: number; width: number };
  const scale = before.width / 80;
  const handle = page.locator('.stage [data-layout="gap"]');
  const at = (await handle.boundingBox()) as {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  const from = { x: at.x + at.width / 2, y: at.y + at.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 12 * scale, from.y, { steps: 4 });
  const during = (await layer(page, 'chip2').boundingBox()) as { x: number };
  expect(during.x).toBeGreaterThan(before.x + 8 * scale);
  await page.mouse.up();
  await expect(field(page, 'Gap')).toHaveValue('32');
  // The drag was one undo step.
  await page.keyboard.press('Control+z');
  await expect(field(page, 'Gap')).toHaveValue('20');

  await field(page, 'Padding left').fill('24');
  await field(page, 'Padding left').press('Enter');
  const nodes = await saved(page, studio);
  expect(nodes.row.layout).toMatchObject({ gap: 20, padding: [16, 16, 16, 24] });
});

test('turning auto layout off leaves every layer where it was shown', async ({ page, studio }) => {
  await row(page, 'row').click();
  const before = await layer(page, 'chip3').boundingBox();
  await field(page, 'Direction').selectOption('');
  expect(await layer(page, 'chip3').boundingBox()).toEqual(before);
  const nodes = await saved(page, studio);
  expect(nodes.row.layout).toBeUndefined();
});

test('a layer in auto layout takes a sizing of its own', async ({ page, studio }) => {
  await row(page, 'row').click();
  await page.keyboard.press('ArrowRight');
  await row(page, 'chip1').click();
  await field(page, 'Width sizing').selectOption('fill');
  const nodes = await saved(page, studio);
  expect(nodes.chip1.layoutItem).toEqual({ width: 'fill' });
});

test('text is typed where it is drawn and each burst is one undo step', async ({
  page,
  studio,
}) => {
  const title = (await saved(page, studio)).title.text as string;
  await row(page, 'title').click();
  await page.getByRole('button', { name: 'Edit text' }).click();
  const area = page.locator('textarea.text-edit');
  await expect(area).toBeFocused();
  await expect(area).toHaveValue(title);
  // Everything is selected on opening, so typing replaces it.
  await page.keyboard.type('Xin chào');
  await expect(layer(page, 'title')).toContainText('Xin chào');
  await expect(page.locator('.stage .caret')).toHaveCount(1);
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('bạn');
  await expect(area).toHaveValue('Xin chào\nbạn');
  await page.keyboard.press('Escape');
  await expect(area).toHaveCount(0);
  expect((await saved(page, studio)).title.text).toBe('Xin chào\nbạn');
  for (let i = 0; i < 6; i += 1) await page.keyboard.press('Control+z');
  expect((await saved(page, studio)).title.text).toBe(title);
});

test('an input method composition is drawn and stored once', async ({ page, studio }) => {
  await row(page, 'title').click();
  await page.getByRole('button', { name: 'Edit text' }).click();
  await page.keyboard.type('a');
  // Moving the caret ends the typing burst, so the composition is its own step.
  await page.keyboard.press('Home');
  await page.keyboard.press('End');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', {
    text: 'ti\u1ebf',
    selectionStart: 3,
    selectionEnd: 3,
  });
  await expect(layer(page, 'title')).toContainText('atiế');
  await cdp.send('Input.insertText', { text: 'tiếng' });
  await expect(page.locator('textarea.text-edit')).toHaveValue('atiếng');
  await page.keyboard.press('Escape');
  expect((await saved(page, studio)).title.text).toBe('atiếng');
  await page.keyboard.press('Control+z');
  expect((await saved(page, studio)).title.text).toBe('a');
});

test('a selected range takes a style of its own', async ({ page, studio }) => {
  await row(page, 'title').click();
  await page.getByRole('button', { name: 'Edit text' }).click();
  await page.keyboard.type('mot hai');
  await page.keyboard.press('Home');
  for (let i = 0; i < 3; i += 1) await page.keyboard.press('Shift+ArrowRight');
  await expect(page.locator('.stage .text-selection')).not.toHaveCount(0);
  await page.keyboard.press('Control+b');
  const nodes = await saved(page, studio);
  expect(nodes.title.runs).toEqual([{ start: 0, end: 3, textStyle: { fontWeight: 700 } }]);
});

test('dragging over open text selects it', async ({ page }) => {
  await row(page, 'title').click();
  await page.getByRole('button', { name: 'Edit text' }).click();
  await page.keyboard.type('chon mot doan');
  const box = (await layer(page, 'title').locator('text').first().boundingBox()) as {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  await page.mouse.move(box.x + 1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width + 4, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  const range = await page
    .locator('textarea.text-edit')
    .evaluate((area: HTMLTextAreaElement) => [area.selectionStart, area.selectionEnd]);
  expect(range).toEqual([0, 13]);
});
