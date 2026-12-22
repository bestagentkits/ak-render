/** Saving, failing to save, meeting another writer, taking a draft back, new files. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { startCanvasStudio } from '../../src/canvas/studio/studio-server.js';
import { row, type Studio, state, test } from './canvas-studio-support.js';

const read = (studio: Studio, name = 'demo.akdesign') =>
  readFileSync(join(studio.folder, name), 'utf8');
const titleX = (studio: Studio, name?: string) => JSON.parse(read(studio, name)).nodes.title.x;

/** Move the title one point to the right. */
const nudge = async (page: Page) => {
  await row(page, 'title').click();
  await page.locator('.stage').focus();
  await page.keyboard.press('ArrowRight');
  await expect(state(page)).toHaveText('Unsaved changes');
};

/** Another program changes the file. */
const otherWriter = (studio: Studio) => {
  const doc = JSON.parse(read(studio));
  doc.nodes.title.x = 200;
  writeFileSync(join(studio.folder, 'demo.akdesign'), JSON.stringify(doc));
  return read(studio);
};

const nameFile = async (page: Page, action: 'newFile' | 'saveAs', name: string) => {
  await page.locator(`[data-action=${action}]`).click();
  const dialog = page.locator('dialog.ask');
  await dialog.getByRole('textbox').fill(name);
  await dialog.locator('button[type=submit]').click();
  return dialog;
};

test.beforeEach(async ({ page, studio }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  page.on('dialog', (dialog) => void dialog.accept());
  await studio.open(page);
});

test('a failed save keeps the work, says so and can be retried', async ({ page, studio }) => {
  const before = read(studio);
  await nudge(page);
  studio.disk.fail = true;
  await page.keyboard.press('Control+s');
  await expect(page.locator('.notice.bad')).toContainText('disk full');
  expect(read(studio)).toBe(before);
  // Editing goes on, and the failure stays in view.
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.notice.bad')).toBeVisible();
  studio.disk.fail = false;
  await page.locator('.notice.bad').getByRole('button', { name: 'Retry' }).click();
  await expect(state(page)).toHaveText('Saved');
  expect(titleX(studio)).toBe(42);
  await expect(page.locator('.notice.bad')).toHaveCount(0);
});

test('a file written elsewhere is never overwritten; save as keeps both', async ({
  page,
  studio,
}) => {
  await nudge(page);
  const theirs = otherWriter(studio);
  await page.keyboard.press('Control+s');
  await expect(page.locator('.notice.bad')).toContainText('changed');
  await page.keyboard.press('Control+s');
  expect(read(studio)).toBe(theirs);
  await nameFile(page, 'saveAs', 'mine');
  await expect(state(page)).toHaveText('Saved');
  expect(titleX(studio, 'mine.akdesign')).toBe(41);
  expect(read(studio)).toBe(theirs);
});

test('reloading after a conflict offers the unsaved work and still does not overwrite', async ({
  page,
  studio,
}) => {
  await nudge(page);
  const theirs = otherWriter(studio);
  await page.keyboard.press('Control+s');
  await page.locator('.notice.bad').getByRole('button', { name: 'Reload' }).click();
  const offer = page.locator('.notice.warn');
  await expect(offer).toContainText('has changed since that draft');
  await offer.getByRole('button', { name: 'Restore' }).click();
  await expect(page.locator('.notice.bad')).toContainText('changed');
  await page.keyboard.press('Control+s');
  await expect(page.locator('.notice.bad')).toContainText('changed');
  expect(read(studio)).toBe(theirs);
});

test('a restored older draft stays in conflict over further reloads', async ({ page, studio }) => {
  await nudge(page);
  const theirs = otherWriter(studio);
  await page.keyboard.press('Control+s');
  await page.locator('.notice.bad').getByRole('button', { name: 'Reload' }).click();
  const offer = page.locator('.notice.warn');
  for (let round = 0; round < 2; round += 1) {
    await offer.getByRole('button', { name: 'Restore' }).click();
    await expect(page.locator('.notice.bad')).toContainText('changed');
    // Long enough for the restored work to be drafted again.
    await page.waitForTimeout(900);
    await page.reload();
    await expect(offer).toContainText('has changed since that draft');
  }
  await offer.getByRole('button', { name: 'Restore' }).click();
  await page.keyboard.press('Control+s');
  await expect(page.locator('.notice.bad')).toContainText('changed');
  expect(read(studio)).toBe(theirs);
});

test('unsaved work survives a reload of the page and is applied only when asked', async ({
  page,
  studio,
}) => {
  const before = read(studio);
  await nudge(page);
  // The draft is written shortly after the last change.
  await page.waitForTimeout(900);
  await page.reload();
  const offer = page.locator('.notice.warn');
  await expect(offer).toBeVisible();
  await expect(state(page)).toHaveText('Saved');
  expect(read(studio)).toBe(before);
  await offer.getByRole('button', { name: 'Restore' }).click();
  await expect(state(page)).toHaveText('Unsaved changes');
  // Long enough for the restored work to be drafted under this page.
  await page.waitForTimeout(900);
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  expect(titleX(studio)).toBe(41);
  // The file goes back to what it held: a leftover draft would be offered again.
  writeFileSync(join(studio.folder, 'demo.akdesign'), before);
  await page.reload();
  await expect(state(page)).toHaveText('Saved');
  await expect(page.locator('.notice')).toHaveCount(0);
});

test('work on a file is offered back after another file was opened', async ({ page, studio }) => {
  await nameFile(page, 'newFile', 'second');
  await page.locator('[data-action=file]').selectOption('demo.akdesign');
  await nudge(page);
  await page.locator('[data-action=file]').selectOption('second.akdesign');
  await expect(state(page)).toHaveText('Saved');
  await page.locator('[data-action=file]').selectOption('demo.akdesign');
  await expect(page.locator('.notice.warn')).toBeVisible();
  expect(titleX(studio)).toBe(40);
});

test('a copy of a file is offered its drafts by name and cannot take them away', async ({
  page,
  studio,
}) => {
  writeFileSync(join(studio.folder, 'two.akdesign'), read(studio));
  await page.reload();
  const pick = (name: string) => page.locator('[data-action=file]').selectOption(name);
  await nudge(page);
  await pick('two.akdesign');
  const offer = page.locator('.notice.warn');
  await expect(offer).toContainText('demo.akdesign');
  await expect(offer.getByRole('button', { name: 'Discard' })).toHaveCount(0);
  await offer.getByRole('button', { name: 'Copy them here' }).click();
  await expect(state(page)).toHaveText('Unsaved changes');
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  expect(titleX(studio, 'two.akdesign')).toBe(41);
  // The copy's own offer is gone; the original still has its work.
  await pick('demo.akdesign');
  await expect(offer).toContainText('were kept');
  await expect(offer).not.toContainText('demo.akdesign');
  await expect(offer.getByRole('button', { name: 'Discard' })).toBeVisible();
  writeFileSync(join(studio.folder, 'two.akdesign'), read(studio));
  await pick('two.akdesign');
  await expect(state(page)).toHaveText('Saved');
});

test('dismissing another file\'s draft on a copy keeps it for its own file', async ({
  page,
  studio,
}) => {
  writeFileSync(join(studio.folder, 'two.akdesign'), read(studio));
  await page.reload();
  const pick = (name: string) => page.locator('[data-action=file]').selectOption(name);
  await nudge(page);
  await pick('two.akdesign');
  const offer = page.locator('.notice.warn');
  await offer.getByRole('button', { name: 'Not for this file' }).click();
  await expect(offer).toHaveCount(0);
  await pick('demo.akdesign');
  await expect(offer).toContainText('were kept');
  await pick('two.akdesign');
  await expect(state(page)).toHaveText('Saved');
  await expect(offer).toHaveCount(0);
});

/** A second design, so that there is something to switch to. */
const second = (studio: Studio) => {
  const doc = JSON.parse(read(studio));
  writeFileSync(join(studio.folder, 'two.akdesign'), JSON.stringify({ ...doc, id: 'two' }));
};

for (const [name, breakStorage] of [
  ['no browser storage', "Object.defineProperty(window, 'indexedDB', { value: undefined });"],
  [
    'a full browser storage',
    `const put = IDBObjectStore.prototype.put;
     IDBObjectStore.prototype.put = function (...args) {
       if (this.name === 'drafts') throw new DOMException('full', 'QuotaExceededError');
       return put.apply(this, args);
     };`,
  ],
] as const) {
  test(`with ${name}, unsaved work is never left without asking`, async ({ page, studio }) => {
    second(studio);
    await page.addInitScript(breakStorage);
    await page.reload();
    const files = page.locator('[data-action=file]');
    const ask = page.locator('dialog.lose');
    const choose = (label: string) => ask.getByRole('button', { name: label, exact: true }).click();
    await nudge(page);
    await files.selectOption('two.akdesign');
    await choose('Cancel');
    await expect(files).toHaveValue('demo.akdesign');
    await expect(state(page)).toHaveText('Unsaved changes');
    await page.locator('[data-action=newFile]').click();
    await choose('Cancel');
    await expect(page.locator('dialog.ask')).toBeHidden();
    // A conflict must not promise a draft that cannot be kept.
    const theirs = otherWriter(studio);
    await page.keyboard.press('Control+s');
    await expect(page.locator('.notice.bad')).toContainText('changed');
    await expect(page.locator('.notice.bad')).not.toContainText('draft');
    await page.locator('.notice.bad').getByRole('button', { name: 'Reload' }).click();
    const refused = page.waitForResponse('**/api/save');
    await choose('Save');
    await refused;
    // The save is refused, so nothing is reloaded.
    await expect(state(page)).not.toHaveText('Saved');
    expect(read(studio)).toBe(theirs);
    await files.selectOption('two.akdesign');
    await choose('Save as…');
    await page.locator('dialog.ask').getByRole('textbox').fill('mine');
    await page.locator('dialog.ask button[type=submit]').click();
    await expect(files).toHaveValue('two.akdesign');
    await expect.poll(() => titleX(studio, 'mine.akdesign')).toBe(41);
    await expect(state(page)).toHaveText('Saved');
    await nudge(page);
    await files.selectOption('demo.akdesign');
    await choose('Save');
    await expect(files).toHaveValue('demo.akdesign');
    await expect.poll(() => titleX(studio, 'two.akdesign')).toBe(41);
    await expect(state(page)).toHaveText('Saved');
    await nudge(page);
    await files.selectOption('two.akdesign');
    await choose('Discard');
    await expect(files).toHaveValue('two.akdesign');
    expect(read(studio)).toBe(theirs);
  });
}

test('nothing can be edited while another file is being read', async ({ page, studio }) => {
  second(studio);
  await page.reload();
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/doc?file=two*', async (route) => {
    await held;
    await route.continue();
  });
  await row(page, 'title').click();
  await page.locator('[data-action=file]').selectOption('two.akdesign');
  await page.locator('.stage').focus();
  await page.keyboard.press('ArrowRight');
  await expect(state(page)).toHaveText('Saved');
  release();
  await expect(page.locator('[data-action=file]')).toHaveValue('two.akdesign');
  await page.locator('[data-action=file]').selectOption('demo.akdesign');
  await expect(page.locator('.notice')).toHaveCount(0);
});

test('a reload that cannot read the file keeps the work, the name and the warning', async ({
  page,
  studio,
}) => {
  await nudge(page);
  otherWriter(studio);
  await page.keyboard.press('Control+s');
  writeFileSync(join(studio.folder, 'demo.akdesign'), '{ half');
  await page.locator('.notice.bad').getByRole('button', { name: 'Reload' }).click();
  await expect(page.locator('.notice.bad', { hasText: 'demo.akdesign cannot be opened' })).toBeVisible();
  await expect(page.locator('[data-action=file]')).toHaveValue('demo.akdesign');
  await expect(state(page)).not.toBeEmpty();
  await expect(page.locator('.notice.bad').getByRole('button', { name: 'Reload' })).toBeVisible();
  const warned = await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(warned).toBe(true);
  await nameFile(page, 'saveAs', 'mine');
  await expect(state(page)).toHaveText('Saved');
  expect(titleX(studio, 'mine.akdesign')).toBe(41);
});

test('after the Studio stops, the page says so and how to start it again', async ({
  page,
  studio,
}) => {
  await nudge(page);
  const { port } = studio.server;
  await studio.server.close();
  await page.keyboard.press('Control+s');
  const notice = page.locator('.notice.bad');
  await expect(notice).toContainText('was stopped');
  await expect(notice.locator('code')).toHaveText(
    `ak-render canvas studio ${studio.folder} --port ${port}`,
  );
  // A Studio started again on that port does not know this page.
  const again = await startCanvasStudio({ root: studio.folder, port });
  try {
    await notice.getByRole('button', { name: 'Retry' }).click();
    await expect(notice).toContainText('was stopped');
    await page.goto(again.url);
    await expect(page.locator('.notice.warn')).toBeVisible();
  } finally {
    await page.close();
    await again.close();
  }
});

test('a new name never replaces a file and never leaves the folder', async ({ page, studio }) => {
  const before = read(studio);
  let dialog = await nameFile(page, 'newFile', 'demo');
  await expect(dialog.getByRole('alert')).not.toBeEmpty();
  expect(read(studio)).toBe(before);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  dialog = await nameFile(page, 'saveAs', '../outside');
  await expect(dialog.getByRole('alert')).not.toBeEmpty();
  expect(existsSync(join(studio.folder, '..', 'outside.akdesign'))).toBe(false);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await nameFile(page, 'newFile', 'second');
  await expect(state(page)).toHaveText('Saved');
  expect(JSON.parse(read(studio, 'second.akdesign')).children).toEqual([]);
  await page.locator('[data-action=file]').selectOption('demo.akdesign');
  await expect(row(page, 'title')).toBeVisible();
});

test('guides are kept for the file over a reload and can be removed', async ({ page, studio }) => {
  const before = read(studio);
  await page.locator('.guides [data-field=guideX]').fill('123');
  await page.locator('.guides [data-field=guideX]').press('Enter');
  const remove = page.getByRole('button', { name: 'Remove guide X 123' });
  await expect(remove).toBeVisible();
  await expect(page.locator('.stage .guide')).toHaveCount(1);
  await page.reload();
  await expect(remove).toBeVisible();
  await remove.click();
  await expect(page.locator('.stage .guide')).toHaveCount(0);
  expect(read(studio)).toBe(before);
});

for (const width of [768, 375]) {
  test(`at ${width} wide both panels open over the canvas, inside the window`, async ({
    page,
    studio,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await studio.open(page);
    const stage = await page.locator('.stage').boundingBox();
    if (!stage) throw new Error('no stage');
    for (const [action, panel] of [
      ['showLayers', '.panel.left'],
      ['showProperties', '.panel.right'],
    ] as const) {
      await page.locator(`[data-action=${action}]`).click();
      const box = await page.locator(panel).boundingBox();
      if (!box) throw new Error(`${panel} is not shown`);
      expect(box.y).toBeCloseTo(stage.y, 0);
      expect(box.height).toBeCloseTo(stage.height, 0);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5);
      // The canvas keeps its size under the drawer.
      expect(await page.locator('.stage').boundingBox()).toEqual(stage);
      await page.locator(`[data-action=${action}]`).click();
    }
  });
}
