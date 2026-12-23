/** Editing as a person does it: where focus stays and what a gesture leaves behind. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { field, layer, row, type Studio, state, test } from './canvas-studio-support.js';

const box = async (page: Page, selector: string) => {
  const found = await page.locator(selector).first().boundingBox();
  if (!found) throw new Error(`not shown: ${selector}`);
  return found;
};
const drawn = (page: Page, id: string) => box(page, `.stage .world [data-key="${id}"]`);
const centre = (b: { x: number; y: number; width: number; height: number }) => ({
  x: b.x + b.width / 2,
  y: b.y + b.height / 2,
});

const saved = async (page: Page, studio: Studio) => {
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  return JSON.parse(readFileSync(join(studio.folder, 'demo.akdesign'), 'utf8'));
};

/** Select a layer through the panel, opening what holds it. */
const pick = async (page: Page, ...path: string[]) => {
  for (const id of path.slice(0, -1)) {
    await row(page, id).click();
    if ((await row(page, id).getAttribute('aria-expanded')) === 'false')
      await row(page, id).press('ArrowRight');
  }
  await row(page, path.at(-1) as string).click();
};

const drag = async (page: Page, from: { x: number; y: number }, to: { x: number; y: number }) => {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
};

const flipOuter = async (page: Page) => {
  await pick(page, 'screen', 'outer');
  await page.locator('.inspector').getByRole('button', { name: 'Flip horizontal' }).click();
};

test.beforeEach(async ({ page, studio }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await studio.open(page);
});

test('typing a value and tabbing on keeps typing in the next field', async ({ page }) => {
  await row(page, 'screen').click();
  await row(page, 'screen').press('ArrowRight');
  await row(page, 'tilted').click();
  await field(page, 'X').fill('90');
  await page.keyboard.press('Tab');
  await expect(field(page, 'Y')).toBeFocused();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('270');
  await page.keyboard.press('Tab');
  await expect(field(page, 'X')).toHaveValue('90');
  await expect(field(page, 'Y')).toHaveValue('270');
  await expect(field(page, 'Width')).toBeFocused();
});

test('clicking another field after typing deletes no layer', async ({ page }) => {
  await row(page, 'screen').click();
  await row(page, 'screen').press('ArrowRight');
  await row(page, 'tilted').click();
  await field(page, 'X').fill('100');
  await field(page, 'Width').click();
  await expect(field(page, 'Width')).toBeFocused();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await expect(field(page, 'Width')).toHaveValue('');
  await expect(row(page, 'tilted')).toBeVisible();
});

test('a button used from the keyboard keeps focus', async ({ page }) => {
  await row(page, 'screen').click();
  await row(page, 'screen').press('ArrowRight');
  await row(page, 'tilted').click();
  const flip = page.locator('.inspector').getByRole('button', { name: 'Flip horizontal' });
  await flip.focus();
  await flip.press('Enter');
  await expect(flip).toHaveAttribute('aria-pressed', 'true');
  await expect(flip).toBeFocused();
});

test('the box of a group follows a layer moved inside it, outer groups too', async ({ page }) => {
  await row(page, 'screen').click();
  await row(page, 'screen').press('ArrowRight');
  for (const id of ['outer', 'inner']) {
    await row(page, id).click();
    await row(page, id).press('ArrowRight');
  }
  await row(page, 'bar').click();
  await field(page, 'X').fill('300');
  await field(page, 'X').press('Enter');
  await row(page, 'outer').click();
  // bar is 120 wide at 300 in a group at 20 in a group that starts at 40.
  await expect(field(page, 'Width')).toHaveValue('440');
  await row(page, 'inner').click();
  await expect(field(page, 'Width')).toHaveValue('420');
  const outline = await page.locator('.stage .overlay .selected').first().boundingBox();
  const drawn = await layer(page, 'bar').boundingBox();
  // The outline is stroked, so its edge sits a few pixels outside the layer.
  const right = (box: typeof outline) => (box?.x ?? 0) + (box?.width ?? 0);
  expect(Math.abs(right(outline) - right(drawn))).toBeLessThan(5);
  await page.locator('[role=application]').first().focus();
  await page.keyboard.press('Control+z');
  await expect(field(page, 'Width')).toHaveValue('180');
});

test('in a flipped parent the rotate knob goes where the pointer goes', async ({ page }) => {
  await flipOuter(page);
  await pick(page, 'screen', 'outer', 'inner');
  const middle = centre(await drawn(page, 'inner'));
  const knob = centre(await box(page, '.stage [data-handle="rotate"]'));
  const radius = Math.hypot(knob.x - middle.x, knob.y - middle.y);
  // Thirty degrees clockwise from straight above.
  const to = { x: middle.x + radius * 0.5, y: middle.y - radius * Math.cos(Math.PI / 6) };
  await drag(page, knob, to);
  const after = centre(await box(page, '.stage [data-handle="rotate"]'));
  expect(Math.abs(after.x - to.x)).toBeLessThan(2);
  expect(Math.abs(after.y - to.y)).toBeLessThan(2);
});

test('arrows move a layer the way they point, in a flipped parent too', async ({ page }) => {
  await flipOuter(page);
  await pick(page, 'screen', 'outer', 'inner');
  const before = await drawn(page, 'bar');
  await page.locator('[role=application]').focus();
  await page.keyboard.press('Shift+ArrowRight');
  expect((await drawn(page, 'bar')).x).toBeGreaterThan(before.x + 5);
});

test('a layer dropped on another artboard moves into it and stays where it was put', async ({
  page,
  studio,
}) => {
  await pick(page, 'screen', 'tilted');
  const before = await drawn(page, 'tilted');
  const card = await drawn(page, 'card');
  const from = centre(before);
  const to = { x: card.x + card.width / 2, y: card.y + card.height * 0.85 };
  await drag(page, from, to);
  const after = await drawn(page, 'tilted');
  expect(Math.abs(centre(after).x - to.x)).toBeLessThan(8);
  expect(Math.abs(centre(after).y - to.y)).toBeLessThan(8);
  const doc = await saved(page, studio);
  expect(doc.nodes.card.children).toContain('tilted');
  expect(doc.nodes.screen.children).not.toContain('tilted');
  await page.locator('[role=application]').focus();
  await page.keyboard.press('Control+z');
  expect((await saved(page, studio)).nodes.screen.children).toContain('tilted');
});

test('a drop into auto layout on another artboard joins its flow', async ({ page, studio }) => {
  await pick(page, 'screen', 'tilted');
  const before = await drawn(page, 'tilted');
  await drag(page, centre(before), centre(await drawn(page, 'chip2')));
  const doc = await saved(page, studio);
  expect(doc.nodes.screen.children).not.toContain('tilted');
  const holder = Object.values(doc.nodes as Record<string, { children?: string[] }>).find((node) =>
    node.children?.includes('tilted'),
  );
  expect(holder?.children).toContain('chip2');
});

test('a new parent chosen in the layers panel leaves the layer where it was shown', async ({
  page,
  studio,
}) => {
  await flipOuter(page);
  await pick(page, 'screen', 'tilted');
  const before = await drawn(page, 'tilted');
  await row(page, 'tilted').dragTo(row(page, 'card'));
  const after = await drawn(page, 'tilted');
  expect(after.x).toBeCloseTo(before.x, 0);
  expect(after.y).toBeCloseTo(before.y, 0);
  expect(after.width).toBeCloseTo(before.width, 0);
  expect((await saved(page, studio)).nodes.card.children).toContain('tilted');
  // Into a turned, flipped group.
  await pick(page, 'screen', 'title');
  const title = await drawn(page, 'title');
  await row(page, 'title').dragTo(row(page, 'outer'));
  expect((await drawn(page, 'title')).x).toBeCloseTo(title.x, 0);
  expect((await saved(page, studio)).nodes.outer.children).toContain('title');
});

test('dragging one side handle changes neither the other axis nor the opposite side', async ({
  page,
  studio,
}) => {
  await pick(page, 'screen', 'title');
  for (const [label, value] of [
    ['X', '40.4'],
    ['Y', '510.5'],
    ['Height', '40.4'],
  ]) {
    await field(page, label as string).fill(value as string);
    await field(page, label as string).press('Enter');
  }
  const handle = centre(await box(page, '.stage [data-handle="e"]'));
  // Control holds snapping off.
  await page.keyboard.down('Control');
  await drag(page, handle, { x: handle.x - 40, y: handle.y + 12 });
  await page.keyboard.up('Control');
  const title = (await saved(page, studio)).nodes.title;
  expect([title.x, title.y, title.height]).toEqual([40.4, 510.5, 40.4]);
  expect(title.width).toBeLessThan(300);
  expect(Number.isInteger(title.width)).toBe(true);
});

test('a handle taken off centre resizes by the movement only, zoomed far out', async ({
  page,
  studio,
}) => {
  await pick(page, 'screen', 'title');
  await page.locator('[role=application]').focus();
  for (let i = 0; i < 12; i += 1) await page.keyboard.press('-');
  const zoom = (await drawn(page, 'screen')).width / 390;
  expect(zoom).toBeLessThan(0.12);
  const handle = centre(await box(page, '.stage [data-handle="se"]'));
  const from = { x: handle.x - 3, y: handle.y };
  await page.keyboard.down('Control');
  await drag(page, from, { x: from.x + 6, y: from.y });
  await page.keyboard.up('Control');
  const width = (await saved(page, studio)).nodes.title.width;
  expect(Math.abs(width - (300 + 6 / zoom))).toBeLessThan(2);
});

test('a drag whose pointer capture is lost is given up', async ({ page }) => {
  await pick(page, 'screen', 'tilted');
  const before = await drawn(page, 'tilted');
  const from = centre(before);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 30, from.y + 30, { steps: 3 });
  await page.locator('[role=application]').evaluate((stage) => stage.releasePointerCapture(1));
  await page.mouse.move(from.x + 90, from.y + 90, { steps: 3 });
  await page.mouse.up();
  await page.mouse.click(from.x + 200, from.y + 200);
  expect((await drawn(page, 'tilted')).x).toBeCloseTo(before.x, 0);
  await expect(state(page)).toHaveText('Saved');
});

test('the keyboard hides and locks the selection, and the panel says so', async ({
  page,
  studio,
}) => {
  await pick(page, 'screen', 'title');
  await page.keyboard.press('Control+Shift+H');
  await expect(page.locator('.stage .world [data-key="title"]')).toHaveCount(0);
  await expect(page.locator('.notices')).toContainText('Hidden');
  const hide = page.locator('.inspector').getByRole('button', { name: 'Hide' });
  await expect(hide).toHaveAttribute('aria-pressed', 'true');
  await hide.press('Enter');
  await expect(page.locator('.stage .world [data-key="title"]')).toHaveCount(1);
  await page.keyboard.press('Control+Shift+L');
  const lock = page.locator('.inspector').getByRole('button', { name: 'Lock position' });
  await expect(lock).toHaveAttribute('aria-pressed', 'true');
  expect((await saved(page, studio)).nodes.title.locks).toEqual({ geometry: true });
  await lock.press('Enter');
  expect((await saved(page, studio)).nodes.title.locks?.geometry).toBeUndefined();
});

test('style controls with only a caret set what is typed next, not the whole layer', async ({
  page,
  studio,
}) => {
  await pick(page, 'screen', 'title');
  await page.locator('[role=application]').focus();
  await page.keyboard.press('Enter');
  const area = page.locator('textarea.text-edit');
  await expect(area).toBeFocused();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('End');
  const italic = page.locator('.inspector').getByRole('button', { name: 'Italic' });
  await italic.click();
  await expect(italic).toHaveAttribute('aria-pressed', 'true');
  await expect(area).toBeFocused();
  await page.keyboard.type('zz');
  const title = (await saved(page, studio)).nodes.title;
  expect(title.textStyle?.italic).toBeUndefined();
  expect(
    title.runs.filter((run: { textStyle?: { italic?: boolean } }) => run.textStyle?.italic),
  ).toHaveLength(1);
});

const typeIn = async (page: Page) => {
  await row(page, 'title').click();
  await page.getByRole('button', { name: 'Edit text' }).click();
  await page.keyboard.press('Control+a');
};

test('a text size field keeps the focus after Tab and the text is not typed over', async ({
  page,
  studio,
}) => {
  const text = 'Xin chào, thiết kế đẹp';
  await typeIn(page);
  await field(page, 'Size').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('30');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('600');
  await page.keyboard.press('Tab');
  const doc = await saved(page, studio);
  expect(doc.nodes.title.text).toBe(text);
});

for (const caret of ['a selection', 'a caret'] as const)
  test(`with ${caret}, typing moves to the field that was clicked`, async ({ page, studio }) => {
    await typeIn(page);
    if (caret === 'a caret') await page.keyboard.press('End');
    await field(page, 'Size').click();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('30');
    await field(page, 'Width').click();
    await expect(field(page, 'Width')).toBeFocused();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('500');
    await page.keyboard.press('Enter');
    const doc = await saved(page, studio);
    expect(doc.nodes.title.text).toBe('Xin chào, thiết kế đẹp');
    expect(doc.nodes.title.width).toBe(500);
  });

test('a text style button gives the keyboard back to the text', async ({ page, studio }) => {
  await typeIn(page);
  await page.keyboard.press('End');
  await page.locator('.inspector').getByRole('button', { name: 'Italic' }).click();
  await page.keyboard.type('!');
  const doc = await saved(page, studio);
  expect(JSON.stringify(doc.nodes.title)).toContain('!');
});
