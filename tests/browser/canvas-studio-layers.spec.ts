/** Groups, selection across artboards, locked and hidden layers, order and keyboard. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { field, layer, row, type Studio, state, test } from './canvas-studio-support.js';

const selected = (page: Page) =>
  page
    .locator('.tree [aria-selected="true"]')
    .evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset.id).sort());

const saved = async (page: Page, studio: Studio) => {
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  return JSON.parse(readFileSync(join(studio.folder, 'demo.akdesign'), 'utf8'));
};

const box = async (page: Page, id: string) => {
  const found = await layer(page, id).boundingBox();
  if (!found) throw new Error(`not shown: ${id}`);
  return found;
};

const press = async (page: Page, id: string, options: { fx?: number; fy?: number } = {}) => {
  const b = await box(page, id);
  await page.mouse.click(b.x + b.width * (options.fx ?? 0.5), b.y + b.height * (options.fy ?? 0.5));
};

test.beforeEach(async ({ page, studio }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await studio.open(page);
});

test('nested groups are entered one level at a time and left with escape', async ({ page }) => {
  await press(page, 'bar');
  expect(await selected(page)).toEqual(['outer']);
  const at = await box(page, 'bar');
  await page.mouse.dblclick(at.x + at.width / 2, at.y + at.height / 2);
  await expect(row(page, 'inner')).toHaveAttribute('aria-selected', 'true');
  await page.mouse.dblclick(at.x + at.width / 2, at.y + at.height / 2);
  await expect(row(page, 'bar')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  expect(await selected(page)).toEqual(['inner']);
  await page.keyboard.press('Escape');
  expect(await selected(page)).toEqual(['outer']);
  // The same by keyboard.
  await page.keyboard.press('Enter');
  expect(await selected(page)).toHaveLength(1);
  expect(await selected(page)).not.toEqual(['outer']);
  await page.keyboard.press('Escape');
  expect(await selected(page)).toEqual(['outer']);
});

test('hidden layers are never hit and locked ones are picked only in the panel', async ({
  page,
  studio,
}) => {
  await expect(layer(page, 'hidden')).toHaveCount(0);
  const locked = await box(page, 'locked');
  await page.mouse.click(locked.x + locked.width / 2, locked.y + locked.height / 2);
  expect(await selected(page)).not.toContain('locked');
  // The press selected the screen under it, which a drag would then move.
  await page.keyboard.press('Escape');
  // A marquee over both takes neither.
  const screen = await box(page, 'screen');
  await page.mouse.move(locked.x - 12, locked.y - 12);
  await page.mouse.down();
  await page.mouse.move(screen.x + screen.width - 4, locked.y + locked.height + 8, { steps: 4 });
  await page.mouse.up();
  expect(await selected(page)).toEqual([]);

  await row(page, 'locked').click();
  expect(await selected(page)).toEqual(['locked']);
  await expect(field(page, 'X')).toBeDisabled();
  await page.locator('.stage').focus();
  await page.keyboard.press('ArrowRight');
  await page.mouse.move(locked.x + 20, locked.y + 20);
  await page.mouse.down();
  await page.mouse.move(locked.x + 80, locked.y + 40, { steps: 4 });
  await page.mouse.up();
  expect((await saved(page, studio)).nodes.locked).toMatchObject({ x: 40, y: 420 });
});

test('layers of two artboards are selected together and move as one step', async ({
  page,
  studio,
}) => {
  await row(page, 'title').click();
  await row(page, 'note').click({ modifiers: ['Shift'] });
  expect(await selected(page)).toEqual(['note', 'title']);
  await page.locator('.stage').focus();
  await page.keyboard.press('Shift+ArrowLeft');
  const moved = (await saved(page, studio)).nodes;
  expect([moved.title.x, moved.note.x]).toEqual([30, 14]);
  await page.keyboard.press('Control+z');
  const back = (await saved(page, studio)).nodes;
  expect([back.title.x, back.note.x]).toEqual([40, 24]);
});

test('artboards at negative coordinates are picked and dragged', async ({ page, studio }) => {
  await press(page, 'note', { fx: 0.05 });
  expect(await selected(page)).toEqual(['note']);
  await row(page, 'card').click();
  await expect(field(page, 'X')).toHaveValue('-440');
  await field(page, 'X').fill('-1000.5');
  await field(page, 'X').press('Enter');
  expect((await saved(page, studio)).nodes.card).toMatchObject({ x: -1000.5, y: -120 });
});

test('align and distribute work on the selection', async ({ page, studio }) => {
  await row(page, 'title').click();
  await row(page, 'mirrored').click({ modifiers: ['Shift'] });
  await row(page, 'tilted').click({ modifiers: ['Shift'] });
  // The turned layer is aligned by the box around it, which reaches 13.12 left and
  // 28.97 above its own x and y.
  await page.getByRole('button', { name: 'Align left' }).click();
  let nodes = (await saved(page, studio)).nodes;
  expect([nodes.title.x, nodes.mirrored.x]).toEqual([40, 40]);
  expect(nodes.tilted.x).toBeCloseTo(53.12, 1);
  await page.keyboard.press('Control+z');
  await page.getByRole('button', { name: 'Align top' }).click();
  nodes = (await saved(page, studio)).nodes;
  expect(nodes.title.y).toBeCloseTo(231.03, 1);
  expect(nodes.mirrored.y).toBeCloseTo(231.03, 1);
  expect(nodes.tilted.y).toBe(260);
  await page.keyboard.press('Control+z');
  await row(page, 'mirrored').click({ modifiers: ['Shift'] });
  await row(page, 'outer').click({ modifiers: ['Shift'] });
  await page.getByRole('button', { name: 'Distribute vertically' }).click();
  nodes = (await saved(page, studio)).nodes;
  // The gap above the middle layer equals the gap below it.
  expect(nodes.tilted.y).toBeCloseTo(310, 1);
  expect([nodes.outer.y, nodes.title.y]).toEqual([60, 510]);
});

test('grouping and ungrouping leave every layer where it was', async ({ page, studio }) => {
  const ids = ['mirrored', 'title'];
  const before = await Promise.all(ids.map((id) => box(page, id)));
  await row(page, 'title').click();
  await row(page, 'mirrored').click({ modifiers: ['Shift'] });
  await page.locator('.stage').focus();
  await page.keyboard.press('Control+g');
  expect(await Promise.all(ids.map((id) => box(page, id)))).toEqual(before);
  const grouped = await saved(page, studio);
  const group = Object.values(
    grouped.nodes as Record<string, { type: string; children?: string[] }>,
  )
    .filter((node) => node.type === 'group')
    .find((node) => node.children?.includes('title'));
  expect(group?.children?.sort()).toEqual(ids);
  await page.locator('.stage').focus();
  await page.keyboard.press('Control+Shift+g');
  expect(await selected(page)).toEqual(ids);
  expect(await Promise.all(ids.map((id) => box(page, id)))).toEqual(before);
});

test('layers are renamed, reordered, hidden and locked from the panels', async ({
  page,
  studio,
}) => {
  await row(page, 'mirrored').click();
  const name = page.locator('.inspector input[aria-label="Name"]');
  await name.fill('Đa giác');
  await name.press('Enter');
  await expect(row(page, 'mirrored')).toContainText('Đa giác');
  await page.locator('.stage').focus();
  await page.keyboard.press('Shift+]');
  // Passing a locked layer would change its place in the order, which its lock forbids.
  await expect(page.locator('.notices')).toContainText('A lock does not allow this change.');
  await row(page, 'outer').click();
  await page.locator('.stage').focus();
  await page.keyboard.press(']');
  await row(page, 'mirrored').getByRole('button', { name: /^Hide/ }).click();
  await row(page, 'title').getByRole('button', { name: /^Lock/ }).click();
  const doc = await saved(page, studio);
  expect(doc.nodes.screen.children.slice(0, 3)).toEqual(['tilted', 'outer', 'mirrored']);
  expect(doc.nodes.mirrored).toMatchObject({ name: 'Đa giác', hidden: true });
  expect(doc.nodes.title.locks).toEqual({ geometry: true });
});

test('the layer tree is used from the keyboard and shows where focus is', async ({ page }) => {
  const first = page.locator('.tree [role="treeitem"]').first();
  await first.focus();
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  expect(await selected(page)).toHaveLength(1);
  const outline = await page.evaluate(
    () => getComputedStyle(document.activeElement as Element).outlineStyle,
  );
  expect(outline).not.toBe('none');
});

test('no accessibility violations in either colour scheme', async ({ page }) => {
  await row(page, 'title').click();
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const report = await new AxeBuilder({ page }).analyze();
    expect(report.violations.map((v) => `${v.id}: ${v.nodes[0]?.target}`)).toEqual([]);
  }
  await page.getByRole('button', { name: 'Edit text' }).click();
  const editing = await new AxeBuilder({ page }).analyze();
  expect(editing.violations.map((v) => v.id)).toEqual([]);
});
