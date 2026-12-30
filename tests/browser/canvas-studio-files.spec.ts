/** Saving, failing to save, meeting another writer, taking a draft back, new files. */
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Locator, type Page, type Route } from '@playwright/test';
import { startCanvasStudio } from '../../src/canvas/studio/studio-server.js';
import {
  holdFailure,
  holdRequest,
  layer,
  ready,
  row,
  type Studio,
  state,
  test,
} from './canvas-studio-support.js';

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

const fileButton = (page: Page) => page.locator('[data-action=file]');
const fromMenu = async (page: Page, action: string) => {
  await fileButton(page).click();
  await page.locator(`.menu [data-action="${action}"]`).click();
};
const choosing = (page: Page, file: string) => fromMenu(page, file);
const shows = (page: Page, file: string) =>
  expect(fileButton(page)).toHaveAttribute('data-value', file);

const nameFile = async (page: Page, action: 'newFile' | 'saveAs', name: string) => {
  await fromMenu(page, action);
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
  await choosing(page, 'demo.akdesign');
  await nudge(page);
  await choosing(page, 'second.akdesign');
  await expect(state(page)).toHaveText('Saved');
  await choosing(page, 'demo.akdesign');
  await expect(page.locator('.notice.warn')).toBeVisible();
  expect(titleX(studio)).toBe(40);
});

test('a copy of a file is offered its drafts by name and cannot take them away', async ({
  page,
  studio,
}) => {
  writeFileSync(join(studio.folder, 'two.akdesign'), read(studio));
  await page.reload();
  const pick = (name: string) => choosing(page, name);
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

test("dismissing another file's draft on a copy keeps it for its own file", async ({
  page,
  studio,
}) => {
  writeFileSync(join(studio.folder, 'two.akdesign'), read(studio));
  await page.reload();
  const pick = (name: string) => choosing(page, name);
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
    const ask = page.locator('dialog.lose');
    const choose = (label: string) => ask.getByRole('button', { name: label, exact: true }).click();
    await nudge(page);
    await choosing(page, 'two.akdesign');
    await choose('Cancel');
    await shows(page, 'demo.akdesign');
    await expect(state(page)).toHaveText('Unsaved changes');
    await fromMenu(page, 'newFile');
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
    await choosing(page, 'two.akdesign');
    await choose('Save as…');
    await page.locator('dialog.ask').getByRole('textbox').fill('mine');
    await page.locator('dialog.ask button[type=submit]').click();
    await shows(page, 'two.akdesign');
    await expect.poll(() => titleX(studio, 'mine.akdesign')).toBe(41);
    await expect(state(page)).toHaveText('Saved');
    await nudge(page);
    await choosing(page, 'demo.akdesign');
    await choose('Save');
    await shows(page, 'demo.akdesign');
    await expect.poll(() => titleX(studio, 'two.akdesign')).toBe(41);
    await expect(state(page)).toHaveText('Saved');
    await nudge(page);
    await choosing(page, 'two.akdesign');
    await choose('Discard');
    await shows(page, 'two.akdesign');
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
  await choosing(page, 'two.akdesign');
  await page.locator('.stage').focus();
  await page.keyboard.press('ArrowRight');
  await expect(state(page)).toHaveText('Saved');
  release();
  await shows(page, 'two.akdesign');
  await choosing(page, 'demo.akdesign');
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
  await expect(
    page.locator('.notice.bad', { hasText: 'demo.akdesign cannot be opened' }),
  ).toBeVisible();
  await shows(page, 'demo.akdesign');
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
    // The command names the real folder, which a temporary directory may link to.
    `ak-render canvas studio ${realpathSync(studio.folder)} --port ${port}`,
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

test('Retry after a stop checks the Studio again when nothing is unsaved', async ({ page }) => {
  await nudge(page);
  await page.route('**/api/**', (route) => route.abort());
  await page.keyboard.press('Control+s');
  const notice = page.locator('.notice.bad', { hasText: 'was stopped' });
  await expect(notice).toBeVisible();
  await page.keyboard.press('Control+z');
  await notice.getByRole('button', { name: 'Retry' }).click();
  const told = page.locator('.notice', { hasText: 'still stopped' });
  await expect(told).toHaveText('The Studio is still stopped.');
  // A second failure says something new, to be seen and read out.
  await notice.getByRole('button', { name: 'Retry' }).click();
  await expect(told).toHaveText('The Studio is still stopped (try 2).');
  await page.unroute('**/api/**');
  await notice.getByRole('button', { name: 'Retry' }).click();
  await expect(notice).toHaveCount(0);
  // Gone with the success, not when its five seconds are up.
  await expect(told).toHaveCount(0, { timeout: 1_000 });
  await expect(page.locator('.notice.bad')).toHaveCount(0);
  await expect(state(page)).toHaveText('Saved');
});

test('a save that Retry gets through takes back that the Studio is stopped', async ({ page }) => {
  await nudge(page);
  await page.route('**/api/**', (route) => route.abort());
  await page.keyboard.press('Control+s');
  const retry = page.locator('.notice.bad').getByRole('button', { name: 'Retry' });
  await retry.click();
  const told = page.locator('.notice', { hasText: 'still stopped' });
  await expect(told).toBeVisible();
  await page.unroute('**/api/**');
  await retry.click();
  await expect(state(page)).toHaveText('Saved');
  await expect(told).toHaveCount(0, { timeout: 1_000 });
});

test('Retry with no design open yet opens the one the address asks for, fitted', async ({
  page,
  studio,
}) => {
  writeFileSync(join(studio.folder, 'zed.akdesign'), read(studio));
  const address = `${studio.server.url}#zed.akdesign`;
  const view = () => page.locator('.stage .world').getAttribute('style');
  const visit = async () => {
    await page.goto('about:blank');
    await page.goto(address);
    await ready(page);
  };
  await visit();
  const fitted = await view();
  await page.route('**/api/doc?**', (route) => route.abort());
  await visit();
  const retry = page.locator('.notice.bad').getByRole('button', { name: 'Retry' });
  await expect(retry).toBeVisible();
  await page.unroute('**/api/doc?**');
  await retry.click();
  await shows(page, 'zed.akdesign');
  expect(page.url()).toBe(address);
  await expect.poll(view).toBe(fitted);
});

test('a notice rebuild returns focus to the details it was on', async ({ page, studio }) => {
  writeFileSync(join(studio.folder, 'zz.akdesign'), '{ half');
  await page.reload();
  await ready(page);
  studio.disk.fail = true;
  await nudge(page);
  await page.keyboard.press('Control+s');
  await expect(page.locator('.notice.bad', { hasText: 'disk full' })).toBeVisible();
  // Both failures are in view, and each folds its account under "Details".
  await choosing(page, 'zz.akdesign');
  const unread = page.locator('.notice.bad', { hasText: 'zz.akdesign cannot be opened' });
  await expect(unread).toBeVisible();
  await expect(page.locator('.notice.bad summary')).toHaveCount(2);
  await unread.locator('summary').focus();
  // A refused file adds a notice, which builds them all again.
  await page.locator('main.canvas').evaluate((canvas) => {
    const data = new DataTransfer();
    data.items.add(new File(['no'], 'broken.png', { type: 'image/png' }));
    canvas.dispatchEvent(
      new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }),
    );
  });
  await expect(page.locator('.notice.refused')).toBeVisible();
  await expect(unread.locator('summary')).toBeFocused();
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
  await choosing(page, 'demo.akdesign');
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

/** Keep the browser's draft store busy, as a slow disk would, until released. */
const holdStorage = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((held) => {
        void navigator.locks.request('ak-render-media', () => {
          held();
          return new Promise<void>((release) => {
            Object.assign(window, { releaseStorage: release });
          });
        });
      }),
  );
const releaseStorage = (page: Page) =>
  page.evaluate(() => (window as unknown as { releaseStorage(): void }).releaseStorage());

/** Hold the next matching request until released. */
/** Long enough for the work to be drafted. */
const drafted = (page: Page) => page.waitForTimeout(900);
const offered = (page: Page) => page.locator('.notice.warn');

for (const changed of [false, true])
  test(`restored ${changed ? 'older ' : ''}work that is undone is still offered later`, async ({
    page,
    studio,
  }) => {
    await nudge(page);
    await drafted(page);
    if (changed) otherWriter(studio);
    await page.reload();
    await offered(page).getByRole('button', { name: 'Restore' }).click();
    await drafted(page);
    await page.locator('.stage').focus();
    await page.keyboard.press('Control+z');
    await expect(state(page)).toHaveText('Saved');
    await drafted(page);
    await page.reload();
    await expect(offered(page)).toContainText('were kept');
  });

test('an offer left on screen is judged against the file as it is now', async ({
  page,
  studio,
}) => {
  await nudge(page);
  await drafted(page);
  await page.reload();
  await expect(offered(page)).toContainText('were kept');
  await nudge(page);
  for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  await expect(offered(page)).toContainText('has changed since that draft');
  await offered(page).getByRole('button', { name: 'Restore' }).click();
  await expect(page.locator('.notice.bad')).toContainText('changed');
  await page.keyboard.press('Control+s');
  await expect(page.locator('.notice.bad')).toContainText('changed');
  expect(titleX(studio)).toBe(45);
  // Taking the restore back leaves the saved work, with nothing to refuse.
  await page.locator('.stage').focus();
  await page.keyboard.press('Control+z');
  await expect(state(page)).toHaveText('Saved');
});

for (const end of ['fails', 'meets another writer', 'succeeds'] as const)
  test(`switching waits for a save that ${end}`, async ({ page, studio }) => {
    second(studio);
    await page.reload();
    const release = await holdRequest(page, '**/api/save');
    await nudge(page);
    if (end === 'fails') studio.disk.fail = true;
    if (end === 'meets another writer') otherWriter(studio);
    const answered = page.waitForResponse('**/api/save');
    await page.keyboard.press('Control+s');
    await choosing(page, 'two.akdesign');
    await page.waitForTimeout(300);
    await shows(page, 'demo.akdesign');
    release();
    await answered;
    if (end === 'succeeds') {
      await shows(page, 'two.akdesign');
      await expect(state(page)).toHaveText('Saved');
      await expect(page.locator('.notice')).toHaveCount(0);
      expect(titleX(studio)).toBe(41);
      return;
    }
    // The file that was not saved stays open to say so.
    await expect(page.locator('.notice.bad')).toBeVisible();
    await shows(page, 'demo.akdesign');
    await expect(state(page)).toContainText(end === 'fails' ? 'Not saved' : 'file changed');
    // Asked again, it is left: the work is kept as a draft.
    await choosing(page, 'two.akdesign');
    await shows(page, 'two.akdesign');
    await expect(state(page)).toHaveText('Saved');
    await expect(page.locator('.notice.bad')).toHaveCount(0);
  });

test('a draft written slowly across a switch keeps the file it was for', async ({
  page,
  studio,
}) => {
  second(studio);
  await page.reload();
  const release = await holdRequest(page, '**/api/doc?file=two*');
  await nudge(page);
  await drafted(page);
  await choosing(page, 'two.akdesign');
  await holdStorage(page);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  release();
  await shows(page, 'two.akdesign');
  await releaseStorage(page);
  await drafted(page);
  await choosing(page, 'demo.akdesign');
  await expect(offered(page)).toContainText('were kept');
});

test('edits made while the draft is being written are not dropped', async ({ page, studio }) => {
  second(studio);
  await page.reload();
  await nudge(page);
  await holdStorage(page);
  await choosing(page, 'two.akdesign');
  await page.locator('.stage').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await releaseStorage(page);
  await shows(page, 'two.akdesign');
  await choosing(page, 'demo.akdesign');
  await offered(page).getByRole('button', { name: 'Restore' }).click();
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  expect(titleX(studio)).toBe(43);
});

test('the notice for a file that cannot be opened can be closed and ends with an edit', async ({
  page,
  studio,
}) => {
  writeFileSync(join(studio.folder, 'zz.akdesign'), '{ half');
  await page.reload();
  const notice = page.locator('.notice.bad');
  await choosing(page, 'zz.akdesign');
  await expect(notice).toContainText('zz.akdesign');
  await notice.getByRole('button', { name: 'Close' }).click();
  await expect(notice).toHaveCount(0);
  await choosing(page, 'zz.akdesign');
  await expect(notice).toContainText('zz.akdesign');
  await nudge(page);
  await expect(notice).toHaveCount(0);
});

test('a first design that cannot be opened gives way to the next one', async ({ page, studio }) => {
  writeFileSync(join(studio.folder, 'aaa.akdesign'), '{half');
  await page.goto(studio.server.url);
  await ready(page);
  await shows(page, 'demo.akdesign');
  await expect(row(page, 'title')).toBeVisible();
  await expect(page.locator('.notice.bad')).toContainText('aaa.akdesign cannot be opened');
});

/** Make every write of a draft wait, as a slow or busy browser store does. */
const slowDrafts = (page: Page) =>
  page.evaluate(() => {
    const request = navigator.locks.request.bind(navigator.locks) as (
      ...args: unknown[]
    ) => Promise<unknown>;
    navigator.locks.request = (async (...args: unknown[]) => {
      await new Promise((done) => setTimeout(done, 1_500));
      return request(...args);
    }) as typeof navigator.locks.request;
  });

test('one click on Reload is enough while the draft is slow', async ({ page, studio }) => {
  await nudge(page);
  otherWriter(studio);
  await slowDrafts(page);
  await page.keyboard.press('Control+s');
  await page.locator('.notice.bad').getByRole('button', { name: 'Reload' }).click();
  await expect(page.locator('.notice.warn')).toContainText('has changed since that draft');
});

test('one click on Retry is enough while the draft is slow', async ({ page, studio }) => {
  await nudge(page);
  studio.disk.fail = true;
  await slowDrafts(page);
  await page.keyboard.press('Control+s');
  const retry = page.locator('.notice.bad').getByRole('button', { name: 'Retry' });
  await expect(retry).toBeVisible();
  studio.disk.fail = false;
  await retry.click();
  await expect(state(page)).toHaveText('Saved');
  expect(titleX(studio)).toBe(41);
});

/** Load the page again while no design can be read, so none is open. */
const visitWithNothingRead = async (page: Page, studio: Studio) => {
  await page.route('**/api/doc?**', (route) => route.abort());
  await page.goto('about:blank');
  await page.goto(studio.server.url);
  await ready(page);
};

test('each failed Retry is told anew while the design cannot be read', async ({ page, studio }) => {
  await visitWithNothingRead(page, studio);
  const retry = page.locator('.notice.bad').getByRole('button', { name: 'Retry' });
  const told = page.locator('.notice', { hasText: 'still stopped' });
  await retry.click();
  await expect(told).toHaveText('The Studio is still stopped.');
  await retry.click();
  await expect(told).toHaveText('The Studio is still stopped (try 2).');
});

test('Retry keeps a way on when the list of designs cannot be read', async ({ page, studio }) => {
  await visitWithNothingRead(page, studio);
  await page.route('**/api/files', (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'IO', message: 'the disk is gone' } } }),
  );
  const notice = page.locator('.notice.bad');
  const retry = notice.getByRole('button', { name: 'Retry' });
  await retry.click();
  await expect(notice).toContainText('The list of designs could not be read.');
  await expect(notice.locator('details')).toContainText('the disk is gone');
  await retry.click();
  await expect(page.locator('.notice.warn')).toHaveText(
    'The list of designs still cannot be read (try 2).',
  );
  await page.unroute('**/api/files');
  await page.unroute('**/api/doc?**');
  await retry.click();
  await shows(page, 'demo.akdesign');
  await expect(page.locator('.notice')).toHaveCount(0);
});

test('focus stays on a notice button when the notice changes its wording', async ({
  page,
  studio,
}) => {
  await nudge(page);
  otherWriter(studio);
  await page.keyboard.press('Control+s');
  const notice = page.locator('.notice.bad');
  const reload = notice.getByRole('button', { name: 'Reload' });
  await expect(reload).toBeVisible();
  // The next draft cannot be kept, which the notice then says.
  await slowDrafts(page);
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
  });
  await page.locator('.stage').focus();
  await page.keyboard.press('ArrowRight');
  await reload.focus();
  await expect(notice).toContainText('cannot keep a copy');
  await expect(reload).toBeFocused();
});

const FIRST_LOAD = {
  en: {
    list: 'The list of designs could not be read.',
    once: 'The list of designs still cannot be read.',
    again: 'The list of designs still cannot be read (try 2).',
    design: 'demo.akdesign cannot be opened.',
    still: 'demo.akdesign still cannot be opened.',
    retry: 'Retry',
    empty: 'This folder has no design files yet.',
    create: 'New design',
    working: 'Reaching the Studio',
    stopped: 'The Studio was stopped or restarted.',
    stillStopped: 'The Studio is still stopped.',
  },
  vi: {
    list: 'Không đọc được danh sách bản thiết kế.',
    once: 'Vẫn chưa đọc được danh sách bản thiết kế.',
    again: 'Vẫn chưa đọc được danh sách bản thiết kế (lần thử 2).',
    design: 'Không mở được demo.akdesign.',
    still: 'Vẫn không mở được demo.akdesign.',
    retry: 'Thử lại',
    empty: 'Thư mục này chưa có tệp thiết kế nào.',
    create: 'Thiết kế mới',
    working: 'Đang kết nối với Studio',
    stopped: 'Studio đã dừng hoặc được khởi động lại.',
    stillStopped: 'Studio vẫn đang dừng.',
  },
} as const;

/** How the Studio's answer to `api/files` can fail before anything is shown. */
const UNLISTED = {
  'a server error': (route: Route) =>
    route.fulfill({ status: 500, json: { error: { code: 'IO', message: 'the disk is gone' } } }),
  'a dropped connection': (route: Route) => route.abort(),
};

const view = (page: Page) => page.locator('.stage .world').getAttribute('style');

const loadAgain = async (page: Page, address: string, language: string) => {
  await page.evaluate((value) => localStorage.setItem('ak-canvas-language', value), language);
  await page.goto('about:blank');
  await page.goto(address);
  await ready(page);
};

for (const language of ['en', 'vi'] as const) {
  const said = FIRST_LOAD[language];

  for (const [how, fail] of Object.entries(UNLISTED))
    test(`the first load says ${how} and Retry opens the asked design (${language})`, async ({
      page,
      studio,
    }) => {
      writeFileSync(join(studio.folder, 'zed.akdesign'), read(studio));
      const address = `${studio.server.url}#zed.akdesign`;
      await loadAgain(page, address, language);
      const fitted = await view(page);
      await page.route('**/api/files', fail);
      await loadAgain(page, address, language);
      const notice = page.locator('.notice.bad');
      await expect(notice).toContainText(said.list);
      await expect(notice.locator('details')).toBeAttached();
      // Nothing is known of the folder, so the page must not call it empty.
      await expect(page.locator('[data-action=startNew]')).toHaveCount(0);
      const retry = notice.getByRole('button', { name: said.retry });
      await retry.click();
      await expect(page.locator('.notice.warn')).toHaveText(said.once);
      await retry.click();
      await expect(page.locator('.notice.warn')).toHaveText(said.again);
      await expect(notice).toContainText(said.list);
      await page.unroute('**/api/files');
      await retry.click();
      await shows(page, 'zed.akdesign');
      expect(page.url()).toBe(address);
      await expect.poll(() => view(page)).toBe(fitted);
      await expect(page.locator('.notice')).toHaveCount(0);
    });

  test(`an unreadable first design keeps Retry at hand (${language})`, async ({ page, studio }) => {
    const good = read(studio);
    await loadAgain(page, studio.server.url, language);
    const fitted = await view(page);
    writeFileSync(join(studio.folder, 'demo.akdesign'), '{ half');
    await loadAgain(page, studio.server.url, language);
    const notice = page.locator('.notice.bad');
    await expect(notice).toContainText(said.design);
    await expect(notice.locator('details')).toBeAttached();
    const retry = notice.getByRole('button', { name: said.retry });
    await retry.click();
    await expect(page.locator('.notice.warn')).toHaveText(said.still);
    await expect(retry).toBeFocused();
    writeFileSync(join(studio.folder, 'demo.akdesign'), good);
    await retry.click();
    await shows(page, 'demo.akdesign');
    await expect.poll(() => view(page)).toBe(fitted);
    await expect(page.locator('.notice')).toHaveCount(0);
  });
}

/** Load a folder whose only design cannot be read. */
const loadBroken = async (page: Page, studio: Studio, language: string) => {
  writeFileSync(join(studio.folder, 'demo.akdesign'), '{ half');
  await loadAgain(page, studio.server.url, language);
};

for (const language of ['en', 'vi'] as const) {
  const said = FIRST_LOAD[language];
  const bad = (page: Page) => page.locator('.notice.bad');
  const retryOf = (page: Page) => bad(page).getByRole('button', { name: said.retry });
  /** One notice says what failed, and its Retry has the focus. */
  const onlyNotice = async (page: Page, text: string) => {
    await expect(bad(page)).toHaveCount(1);
    await expect(bad(page)).toContainText(text);
    await expect(retryOf(page)).toBeFocused();
  };

  test(`Retry into an emptied folder leaves only the empty card (${language})`, async ({
    page,
    studio,
  }) => {
    await loadBroken(page, studio, language);
    await expect(bad(page)).toContainText(said.design);
    rmSync(join(studio.folder, 'demo.akdesign'));
    await retryOf(page).click();
    await expect(page.locator('.start')).toContainText(said.empty);
    await expect(page.locator('.notice')).toHaveCount(0);
    await expect(page.locator('[data-live=done]')).toHaveText(said.empty);
  });

  test(`another kind of failure takes the notice and the focus (${language})`, async ({
    page,
    studio,
  }) => {
    writeFileSync(join(studio.folder, 'demo.akdesign'), '{ half');
    await page.route('**/api/files', UNLISTED['a server error']);
    await loadAgain(page, studio.server.url, language);
    await page.unroute('**/api/files');
    // From the list to the first design: nothing about it is "still" so.
    await retryOf(page).press('Enter');
    await onlyNotice(page, said.design);
    await expect(page.locator('.notice')).toHaveCount(1);
    await page.route('**/api/files', UNLISTED['a server error']);
    await retryOf(page).press('Enter');
    await onlyNotice(page, said.list);
    await expect(page.locator('.notice')).toHaveCount(1);
    await page.unroute('**/api/files');
    await retryOf(page).press('Enter');
    await onlyNotice(page, said.design);
    await page.route('**/api/**', (route) => route.abort());
    await retryOf(page).press('Enter');
    await onlyNotice(page, said.stopped);
    await expect(page.locator('.notice')).toHaveCount(1);
    await page.unroute('**/api/**');
    await retryOf(page).press('Enter');
    await onlyNotice(page, said.design);
    await expect(page.locator('.notice')).toHaveCount(1);
  });

  test(`a stopped Studio with no known command says so (${language})`, async ({ page, studio }) => {
    await page.route('**/api/files', UNLISTED['a server error']);
    await loadAgain(page, studio.server.url, language);
    await retryOf(page).click();
    await expect(page.locator('.notice.warn')).toHaveCount(1);
    await page.route('**/api/**', (route) => route.abort());
    const dialog = await nameFile(page, 'newFile', 'fresh');
    await dialog.getByRole('button').first().click();
    await expect(bad(page)).toHaveCount(1);
    await expect(bad(page)).toContainText(said.stopped);
    await expect(bad(page).locator('code')).toHaveCount(0);
    await expect(bad(page)).not.toContainText(':');
    await expect(page.locator('.notice.warn')).toHaveCount(0);
    await retryOf(page).click();
    await expect(page.locator('.notice.warn')).toHaveText(said.stillStopped);
    await expect(bad(page)).toContainText(said.stopped);
  });

  for (const [width, height, wide] of [
    [844, 390, false],
    [844, 390, true],
    [768, 500, false],
    [320, 568, false],
  ] as const)
    test(`the start card stays within reach at ${width}x${height}${wide ? ' in a wide font' : ''} (${language})`, async ({
      page,
      studio,
    }) => {
      writeFileSync(join(studio.folder, 'demo.akdesign'), '{ half');
      await page.setViewportSize({ width, height });
      await loadAgain(page, studio.server.url, language);
      // The tallest the foot gets: the technical account open, and a Retry answered.
      await retryOf(page).click();
      await expect(page.locator('.notice.warn')).toBeVisible();
      await bad(page).locator('summary').click();
      // A machine's own font may be wider and wrap the messages onto more lines.
      if (wide) await page.evaluate(() => document.body.style.setProperty('letter-spacing', '2px'));
      const buttons = page.locator('.start .card button');
      await expect(buttons).toHaveCount(2);
      for (const button of await buttons.all()) {
        await button.click({ trial: true, timeout: 3000 });
        // No part of it lies under what is said. The card and the messages each
        // scroll in their own area, so only the parts in view can cover each other.
        const covered = await button.evaluate((node) => {
          const shown = (element: Element, area: string) => {
            const own = element.getBoundingClientRect();
            const clip = (element.closest(area) as Element).getBoundingClientRect();
            return {
              top: Math.max(own.top, clip.top),
              bottom: Math.min(own.bottom, clip.bottom),
              left: Math.max(own.left, clip.left),
              right: Math.min(own.right, clip.right),
            };
          };
          const own = shown(node, '.start');
          return [...document.querySelectorAll('.notice')].filter((notice) => {
            const box = shown(notice, '.foot');
            return (
              box.top < own.bottom - 1 &&
              box.bottom > own.top + 1 &&
              box.left < own.right - 1 &&
              box.right > own.left + 1
            );
          }).length;
        });
        expect(covered).toBe(0);
      }
      await retryOf(page).click({ trial: true, timeout: 3000 });
    });

  test(`a slow first load and a slow Retry say they are working (${language})`, async ({
    page,
    studio,
  }) => {
    const working = page.locator('.notice', { hasText: said.working });
    await page.evaluate((value) => localStorage.setItem('ak-canvas-language', value), language);
    let release = await holdRequest(page, '**/api/files');
    await page.goto('about:blank');
    await page.goto(studio.server.url);
    await expect(working).toBeVisible();
    // Said in the region that is read out.
    await expect(page.locator('.notices[aria-live] .notice')).toContainText(said.working);
    release();
    await ready(page);
    await expect(working).toHaveCount(0);
    await page.unroute('**/api/files');

    await page.route('**/api/files', UNLISTED['a server error']);
    await loadAgain(page, studio.server.url, language);
    await page.unroute('**/api/files');
    release = await holdRequest(page, '**/api/files');
    await retryOf(page).press('Enter');
    await expect(working).toBeVisible();
    await expect(retryOf(page)).toBeFocused();
    release();
    await shows(page, 'demo.akdesign');
    await expect(page.locator('.notice')).toHaveCount(0);
  });
}

test('a fast load and a fast Retry do not flash that they are working', async ({
  page,
  studio,
}) => {
  await page.addInitScript(() => {
    new MutationObserver(() => {
      if (document.querySelector('[data-about=working]')) document.title = 'flashed';
    }).observe(document, { childList: true, subtree: true });
  });
  await page.route('**/api/files', UNLISTED['a server error']);
  await loadAgain(page, studio.server.url, 'en');
  await page.unroute('**/api/files');
  await page.locator('.notice.bad').getByRole('button', { name: 'Retry' }).click();
  await shows(page, 'demo.akdesign');
  expect(await page.title()).not.toBe('flashed');
});

const LATER = {
  en: {
    failed: 'Not saved.',
    saveAs: 'Save as…',
    design: 'demo.akdesign cannot be opened.',
  },
  vi: {
    failed: 'Chưa lưu được.',
    saveAs: 'Lưu thành…',
    design: 'Không mở được demo.akdesign.',
  },
} as const;

/** Past the longest a read is waited for. */
const TOO_LONG = 31_000;

/** Load a page whose first listing failed. */
const loadUnlisted = async (page: Page, studio: Studio, language: string) => {
  await page.route('**/api/files', UNLISTED['a server error']);
  await loadAgain(page, studio.server.url, language);
  await page.unroute('**/api/files');
};

for (const language of ['en', 'vi'] as const) {
  const said = FIRST_LOAD[language];
  const then = LATER[language];
  const retryOf = (page: Page) =>
    page.locator('.notice.bad').getByRole('button', { name: said.retry });

  test(`a list that was read is not called unread while a design is made (${language})`, async ({
    page,
    studio,
  }) => {
    await loadUnlisted(page, studio, language);
    const listed = await holdRequest(page, '**/api/files');
    const made = await holdRequest(page, '**/api/save-as');
    await retryOf(page).click();
    await nameFile(page, 'newFile', 'fresh');
    const answered = page.waitForResponse('**/api/files');
    listed();
    await answered;
    await expect(page.locator('.notice')).toHaveCount(0);
    made();
    await shows(page, 'fresh.akdesign');
    await expect(page.locator('.notice')).toHaveCount(0);
  });

  for (const how of ['fails', 'answers with the list from before it'] as const)
    test(`a new file stays listed when a Retry listing ${how} (${language})`, async ({
      page,
      studio,
    }) => {
      await loadUnlisted(page, studio, language);
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let asked = () => {};
      const sent = new Promise<void>((resolve) => {
        asked = resolve;
      });
      await page.route('**/api/files', async (route) => {
        const response = how === 'fails' ? undefined : await route.fetch();
        asked();
        await held;
        if (response) await route.fulfill({ response });
        else await UNLISTED['a server error'](route);
      });
      await retryOf(page).click();
      await sent;
      await nameFile(page, 'newFile', 'fresh');
      await shows(page, 'fresh.akdesign');
      const answered = page.waitForResponse('**/api/files');
      release();
      await answered;
      await expect(retryOf(page)).toHaveCount(0);
      await fileButton(page).click();
      await expect(page.locator('.menu [data-action="fresh.akdesign"]')).toBeVisible();
    });

  test(`a refusal after a stop shows the save failure, not the stop (${language})`, async ({
    page,
    studio,
  }) => {
    await loadAgain(page, studio.server.url, language);
    await row(page, 'title').click();
    await page.locator('.stage').focus();
    await page.keyboard.press('ArrowRight');
    await page.route('**/api/**', (route) => route.abort());
    await page.keyboard.press('Control+s');
    await expect(page.locator('.notice.bad')).toContainText(said.stopped);
    await page.unroute('**/api/**');
    studio.disk.fail = true;
    await retryOf(page).click();
    const notice = page.locator('.notice.bad');
    await expect(notice).toHaveCount(1);
    await expect(notice).toContainText(then.failed);
    await expect(notice).not.toContainText(said.stopped);
    await expect(notice.getByRole('button', { name: then.saveAs })).toBeVisible();
    await expect(page.locator('.notice.warn', { hasText: said.stillStopped })).toHaveCount(0);
  });

  for (const slow of ['**/api/files', '**/api/doc?**'])
    test(`Create waits for a first load held at ${slow} (${language})`, async ({
      page,
      studio,
    }) => {
      await page.evaluate((value) => localStorage.setItem('ak-canvas-language', value), language);
      const release = await holdRequest(page, slow);
      await page.goto('about:blank');
      await page.goto(studio.server.url);
      const dialog = await nameFile(page, 'newFile', 'fresh');
      await expect(dialog).toBeVisible();
      release();
      await expect(dialog).toBeHidden();
      await shows(page, 'fresh.akdesign');
      await ready(page);
      await shows(page, 'fresh.akdesign');
      expect(existsSync(join(studio.folder, 'fresh.akdesign'))).toBe(true);
    });

  test(`a list that never comes is given up, and a late one ignored (${language})`, async ({
    page,
    studio,
  }) => {
    await page.clock.install();
    await page.evaluate((value) => localStorage.setItem('ak-canvas-language', value), language);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/files', async (route) => {
      await held;
      // By now the page has let go of the request, which may refuse the answer.
      await route.continue().catch(() => undefined);
    });
    await page.goto('about:blank');
    await page.goto(studio.server.url);
    await expect(page.locator('.notice', { hasText: said.working })).toBeVisible();
    await page.clock.fastForward(TOO_LONG);
    await ready(page);
    const notice = page.locator('.notice.bad');
    await expect(notice).toContainText(said.list);
    await expect(page.locator('.notice')).toHaveCount(1);
    release();
    await page.unroute('**/api/files');
    await expect(notice).toContainText(said.list);
    await expect(page.locator('.notice')).toHaveCount(1);
    await retryOf(page).click();
    await shows(page, 'demo.akdesign');
  });

  test(`a design that never comes is given up with Retry (${language})`, async ({
    page,
    studio,
  }) => {
    second(studio);
    await page.clock.install();
    await page.evaluate((value) => localStorage.setItem('ak-canvas-language', value), language);
    let asked = 0;
    await page.route('**/api/doc?**', () => {
      asked += 1;
    });
    await page.goto('about:blank');
    await page.goto(studio.server.url);
    await expect.poll(() => asked).toBe(1);
    await page.clock.fastForward(TOO_LONG);
    await ready(page);
    await expect(page.locator('.notice.bad')).toContainText(then.design);
    // The others would be waited for just as long.
    expect(asked).toBe(1);
    await page.unroute('**/api/doc?**');
    await retryOf(page).click();
    await shows(page, 'demo.akdesign');
  });
}

test('a save is never given up', async ({ page, studio }) => {
  await page.clock.install();
  await loadAgain(page, studio.server.url, 'en');
  await nudge(page);
  const release = await holdRequest(page, '**/api/save');
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saving…');
  await page.clock.fastForward(TOO_LONG * 4);
  await expect(state(page)).toHaveText('Saving…');
  release();
  await expect(state(page)).toHaveText('Saved');
});

const waiting = (page: Page) => page.locator('dialog.ask').getByRole('status');
const elsewhere = 'Another design was opened, so nothing was done.';
const written = (studio: Studio, name: string) => existsSync(join(studio.folder, name));

for (const [close, press] of [
  [
    'Cancel',
    (page: Page) => page.locator('dialog.ask').getByRole('button', { name: 'Cancel' }).click(),
  ],
  ['Escape', (page: Page) => page.keyboard.press('Escape')],
] as const) {
  test(`${close} withdraws a new design that waits for one being read`, async ({
    page,
    studio,
  }) => {
    second(studio);
    await page.reload();
    const release = await holdRequest(page, '**/api/doc?file=two*');
    await choosing(page, 'two.akdesign');
    await nameFile(page, 'newFile', 'unwanted');
    await expect(waiting(page)).toContainText('Waiting');
    await press(page);
    release();
    await shows(page, 'two.akdesign');
    // Long enough for a create that was still waiting to be sent.
    await page.waitForTimeout(500);
    expect(written(studio, 'unwanted.akdesign')).toBe(false);
    await shows(page, 'two.akdesign');
  });
}

test('a new design withdrawn during the first load leaves that design open', async ({
  page,
  studio,
}) => {
  const release = await holdRequest(page, '**/api/files');
  await page.reload();
  await nameFile(page, 'newFile', 'unwanted');
  await expect(waiting(page)).toContainText('Waiting');
  await page.keyboard.press('Escape');
  release();
  await shows(page, 'demo.akdesign');
  await page.waitForTimeout(500);
  expect(written(studio, 'unwanted.akdesign')).toBe(false);
});

test('a new design asked for during a read is made once it has arrived', async ({
  page,
  studio,
}) => {
  second(studio);
  await page.reload();
  const release = await holdRequest(page, '**/api/doc?file=two*');
  await choosing(page, 'two.akdesign');
  const dialog = await nameFile(page, 'newFile', 'fresh');
  await expect(waiting(page)).toContainText('Waiting');
  release();
  await shows(page, 'fresh.akdesign');
  await expect(dialog).toBeHidden();
});

for (const submit of [false, true])
  test(`save as ${submit ? 'submitted ' : ''}for one design does nothing once another arrives`, async ({
    page,
    studio,
  }) => {
    second(studio);
    await page.reload();
    const release = await holdRequest(page, '**/api/doc?file=two*');
    await choosing(page, 'two.akdesign');
    await fromMenu(page, 'saveAs');
    const dialog = page.locator('dialog.ask');
    await expect(dialog.getByRole('textbox')).toHaveValue('demo-copy');
    if (submit) {
      await dialog.locator('button[type=submit]').click();
      await expect(waiting(page)).toContainText('Waiting');
    }
    release();
    await shows(page, 'two.akdesign');
    await expect(dialog).toBeHidden();
    await expect(page.getByText(elsewhere).first()).toBeVisible();
    await page.waitForTimeout(500);
    expect(written(studio, 'demo-copy.akdesign')).toBe(false);
    await shows(page, 'two.akdesign');
  });

test('save as waits for a read that fails, and then keeps the open design', async ({
  page,
  studio,
}) => {
  second(studio);
  await page.reload();
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/doc?file=two*', async (route) => {
    await held;
    await route.abort();
  });
  await choosing(page, 'two.akdesign');
  await nameFile(page, 'saveAs', 'copy');
  await expect(waiting(page)).toContainText('Waiting');
  release();
  await shows(page, 'copy.akdesign');
  expect(written(studio, 'copy.akdesign')).toBe(true);
});

test('the question about unsaved work closes when another design arrives', async ({
  page,
  studio,
}) => {
  second(studio);
  await page.addInitScript("Object.defineProperty(window, 'indexedDB', { value: undefined });");
  await page.reload();
  const ask = page.locator('dialog.lose');
  const release = await holdRequest(page, '**/api/doc?file=two*');
  await nudge(page);
  await choosing(page, 'two.akdesign');
  await ask.getByRole('button', { name: 'Discard' }).click();
  await fromMenu(page, 'newFile');
  await expect(ask).toBeVisible();
  release();
  await shows(page, 'two.akdesign');
  await expect(ask).toBeHidden();
  await expect(page.locator('dialog.ask')).toBeHidden();
  await expect(page.getByText(elsewhere).first()).toBeVisible();
});

const PIXEL = {
  name: 'dot.png',
  mimeType: 'image/png',
  buffer: Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
};

test('a picture chosen for one design is not put into another', async ({ page, studio }) => {
  second(studio);
  await page.reload();
  const release = await holdRequest(page, '**/api/doc?file=two*');
  await choosing(page, 'two.akdesign');
  const chooser = page.waitForEvent('filechooser');
  await page.locator('[data-action=place]').click();
  const picked = await chooser;
  release();
  await shows(page, 'two.akdesign');
  await picked.setFiles(PIXEL);
  await expect(page.locator('.notice.refused')).toContainText('another design was opened');
  await expect(state(page)).toHaveText('Saved');
});

test('a replacement chosen for one picture does not change that of another design', async ({
  page,
  studio,
}) => {
  const placing = page.waitForEvent('filechooser');
  await page.locator('[data-action=place]').click();
  await (await placing).setFiles(PIXEL);
  await expect(state(page)).toHaveText('Unsaved changes');
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  // The same layer in a second design.
  second(studio);
  const before = read(studio, 'two.akdesign');
  await page.reload();
  await page.locator('.tree [data-id^=image]').click();
  const release = await holdRequest(page, '**/api/doc?file=two*');
  await choosing(page, 'two.akdesign');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Replace picture…' }).click();
  const picked = await chooser;
  release();
  await shows(page, 'two.akdesign');
  await picked.setFiles({ ...PIXEL, name: 'other.png' });
  await expect(page.getByText('another design was opened').first()).toBeVisible();
  await expect(state(page)).toHaveText('Saved');
  expect(read(studio, 'two.akdesign')).toBe(before);
});

const reloaded = 'The design was reloaded, so nothing was done.';

/** Ask for the open file to be read again, and hold the read. */
const holdReload = async (page: Page, studio: Studio, answer?: () => Promise<void>) => {
  await nudge(page);
  otherWriter(studio);
  await page.keyboard.press('Control+s');
  const release = await holdRequest(page, '**/api/doc?file=demo*');
  const asked = page.waitForRequest('**/api/doc?file=demo*');
  await page.locator('.notice.bad').getByRole('button', { name: 'Reload' }).click();
  // Leaving may ask first.
  await answer?.();
  await asked;
  return release;
};

test('save as asked during a reload closes and says the design was reloaded', async ({
  page,
  studio,
}) => {
  const release = await holdReload(page, studio);
  await fromMenu(page, 'saveAs');
  const dialog = page.locator('dialog.ask');
  await expect(dialog).toBeVisible();
  release();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(reloaded).first()).toBeVisible();
  await expect(page.getByText(elsewhere)).toHaveCount(0);
  expect(written(studio, 'demo-copy.akdesign')).toBe(false);
});

test('the question about unsaved work says when the design was reloaded', async ({
  page,
  studio,
}) => {
  await page.addInitScript("Object.defineProperty(window, 'indexedDB', { value: undefined });");
  await page.reload();
  const ask = page.locator('dialog.lose');
  const release = await holdReload(page, studio, () =>
    ask.getByRole('button', { name: 'Discard' }).click(),
  );
  await fromMenu(page, 'newFile');
  await expect(ask).toBeVisible();
  release();
  await expect(ask).toBeHidden();
  await expect(page.locator('dialog.ask')).toBeHidden();
  await expect(page.getByText(reloaded).first()).toBeVisible();
  await expect(page.getByText(elsewhere)).toHaveCount(0);
});

for (const early of [false, true])
  test(`a picture chosen ${early ? 'while' : 'before'} the design is reloaded is not added`, async ({
    page,
    studio,
  }) => {
    const release = await holdReload(page, studio);
    const theirs = read(studio);
    const chooser = page.waitForEvent('filechooser');
    await page.locator('[data-action=place]').click();
    const picked = await chooser;
    if (early) await picked.setFiles(PIXEL);
    else {
      release();
      await expect(state(page)).toHaveText('Saved');
      await picked.setFiles(PIXEL);
    }
    release();
    await expect(page.locator('.notice.refused')).toContainText('the design was reloaded');
    await expect(state(page)).toHaveText('Saved');
    await expect(page.locator('.tree [data-id^=image]')).toHaveCount(0);
    expect(read(studio)).toBe(theirs);
  });

const PICTURE = fileURLToPath(
  new URL('../../fixtures/canvas/image/quadrants.png', import.meta.url),
);

const holdFailingReload = async (page: Page, studio: Studio) => {
  await nudge(page);
  otherWriter(studio);
  await page.keyboard.press('Control+s');
  const release = await holdFailure(page, '**/api/doc?file=demo*');
  const asked = page.waitForRequest('**/api/doc?file=demo*');
  await page.locator('.notice.bad').getByRole('button', { name: 'Reload' }).click();
  await asked;
  return release;
};

const pictures = (page: Page) => page.locator('.tree [data-id^=image]');
const stillWaiting = 'Waiting for a design to finish loading or saving. Cancel to stop.';

const chooseFrom = async (page: Page, control: Locator) => {
  const chooser = page.waitForEvent('filechooser');
  await control.click();
  await (await chooser).setFiles(PIXEL);
};

const handOver = (page: Page, how: 'drop' | 'paste') =>
  page.evaluate(
    ({ how, base64 }) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], 'dot.png', { type: 'image/png' }));
      const init = { bubbles: true, cancelable: true };
      const stage = document.querySelector('main.canvas .stage') as Element;
      const { left, top } = stage.getBoundingClientRect();
      stage.dispatchEvent(
        how === 'drop'
          ? new DragEvent('drop', {
              ...init,
              clientX: left + 50,
              clientY: top + 50,
              dataTransfer: data,
            })
          : new ClipboardEvent('paste', { ...init, clipboardData: data }),
      );
    },
    { how, base64: PIXEL.buffer.toString('base64') },
  );

const HANDED = {
  place: (page: Page) => chooseFrom(page, page.locator('[data-action=place]')),
  drop: (page: Page) => handOver(page, 'drop'),
  paste: (page: Page) => handOver(page, 'paste'),
};

/** One picture was added to the open design, and one step takes it out again. */
const addedOnce = async (page: Page) => {
  await expect(pictures(page)).toHaveCount(1);
  await expect(page.locator('.notice.refused')).toHaveCount(0);
  await page.locator('.stage').focus();
  await page.keyboard.press('Control+z');
  await expect(pictures(page)).toHaveCount(0);
};

for (const [how, hand] of Object.entries(HANDED))
  test(`${how} during a reload that fails adds the file to the open design`, async ({
    page,
    studio,
  }) => {
    const release = await holdFailingReload(page, studio);
    await hand(page);
    await expect(page.getByText(stillWaiting)).toBeVisible();
    await expect(pictures(page)).toHaveCount(0);
    release();
    await expect(page.getByText(stillWaiting)).toHaveCount(0);
    await addedOnce(page);
  });

test('a picture replaced during a reload that fails is replaced', async ({ page, studio }) => {
  const chooser = page.waitForEvent('filechooser');
  await page.locator('[data-action=place]').click();
  await (await chooser).setFiles(PICTURE);
  await expect(pictures(page)).toHaveCount(1);
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  await pictures(page).click();
  const shown = page.locator('.stage .world image').last();
  const before = (await shown.getAttribute('href')) as string;
  const release = await holdFailingReload(page, studio);
  await pictures(page).click();
  await chooseFrom(page, page.getByRole('button', { name: 'Replace picture…' }));
  release();
  await expect(shown).not.toHaveAttribute('href', before);
  await expect(page.locator('[data-about=message]')).toHaveCount(0);
  await page.locator('.stage').focus();
  await page.keyboard.press('Control+z');
  await expect(shown).toHaveAttribute('href', before);
});

test('opening another design while a file waits leaves it with its own', async ({
  page,
  studio,
}) => {
  second(studio);
  await page.reload();
  const theirs = read(studio, 'two.akdesign');
  const release = await holdFailingReload(page, studio);
  await HANDED.drop(page);
  await choosing(page, 'two.akdesign');
  release();
  await shows(page, 'demo.akdesign');
  await addedOnce(page);
  expect(read(studio, 'two.akdesign')).toBe(theirs);
});

for (const how of ['Escape', 'Cancel', 'New'] as const)
  test(`${how} while a file waits means it is never added`, async ({ page, studio }) => {
    const release = await holdFailingReload(page, studio);
    await HANDED.drop(page);
    await expect(page.getByText(stillWaiting)).toBeVisible();
    if (how === 'Escape') {
      // The layer nudged is inside a group: Escape steps out, then deselects, and
      // only then has nothing left but the wait.
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(page.getByText(stillWaiting)).toBeVisible();
      await expect(page.locator('.notice.refused')).toHaveCount(0);
      await page.keyboard.press('Escape');
    } else if (how === 'Cancel')
      await page.locator('.notices').getByRole('button', { name: 'Cancel' }).click();
    else await nameFile(page, 'newFile', 'fresh');
    await expect(page.locator('.notice.refused')).toContainText(
      'waiting for the design was stopped',
    );
    release();
    if (how === 'New') await shows(page, 'fresh.akdesign');
    else await expect(page.getByText(stillWaiting)).toHaveCount(0);
    await expect(pictures(page)).toHaveCount(0);
  });

for (const fails of [true, false])
  test(`a file dropped while another design is read is ${fails ? 'added when that fails' : 'refused when it arrives'}`, async ({
    page,
    studio,
  }) => {
    second(studio);
    await page.reload();
    const url = '**/api/doc?file=two*';
    const release = await (fails ? holdFailure(page, url) : holdRequest(page, url));
    const asked = page.waitForRequest(url);
    await choosing(page, 'two.akdesign');
    await asked;
    await HANDED.drop(page);
    await expect(page.getByText(stillWaiting)).toBeVisible();
    release();
    if (fails) await addedOnce(page);
    else {
      await expect(page.locator('.notice.refused')).toContainText('another design was opened');
      await expect(pictures(page)).toHaveCount(0);
    }
  });

test('a file dropped while a save under a new name fails is added', async ({ page }) => {
  const release = await holdFailure(page, '**/api/save-as');
  const asked = page.waitForRequest('**/api/save-as');
  await nameFile(page, 'saveAs', 'copy');
  await asked;
  await page.locator('dialog.ask').getByRole('button', { name: 'Cancel' }).click();
  await HANDED.drop(page);
  await expect(page.getByText(stillWaiting)).toBeVisible();
  release();
  await addedOnce(page);
});

const why = (page: Page) => page.locator('.notice.bad', { hasText: 'cannot be opened' });
const chosenX = (page: Page) => page.getByRole('spinbutton', { name: 'X', exact: true });
const dot = (page: Page) => page.locator('.tree [data-id^=image]', { hasText: 'dot' });

/** A saved picture in the design, selected, for Replace picture to swap. */
const withPicture = async (page: Page) => {
  const chooser = page.waitForEvent('filechooser');
  await page.locator('[data-action=place]').click();
  await (await chooser).setFiles(PICTURE);
  await expect(pictures(page)).toHaveCount(1);
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  await pictures(page).click();
};

/** Ask for a design that cannot be read, and hold the request. */
const holdUnreadable = async (page: Page, studio: Studio, how: 'open' | 'reload') => {
  if (how === 'open') {
    writeFileSync(join(studio.folder, 'two.akdesign'), '{');
    await page.reload();
    await ready(page);
  } else {
    await nudge(page);
    otherWriter(studio);
    await page.keyboard.press('Control+s');
    await expect(page.locator('.notice.bad')).toBeVisible();
    writeFileSync(join(studio.folder, 'demo.akdesign'), '{');
  }
  const url = `**/api/doc?file=${how === 'open' ? 'two' : 'demo'}*`;
  return {
    url,
    start: async () => {
      const release = await holdRequest(page, url);
      const asked = page.waitForRequest(url);
      if (how === 'open') await choosing(page, 'two.akdesign');
      else await page.locator('.notice.bad').getByRole('button', { name: 'Reload' }).click();
      await asked;
      return release;
    },
  };
};

for (const how of ['open', 'reload'] as const)
  for (const hand of ['drop', 'replace'] as const)
    test(`why ${how} failed stays up when a ${hand} that waited for it lands`, async ({
      page,
      studio,
    }) => {
      const unreadable = await holdUnreadable(page, studio, how).then(async (held) => {
        if (hand === 'replace') {
          // Saving is refused after a conflict, so only the open case has saved.
          const chooser = page.waitForEvent('filechooser');
          await page.locator('[data-action=place]').click();
          await (await chooser).setFiles(PICTURE);
          await pictures(page).click();
        }
        return held;
      });
      const release = await unreadable.start();
      const shown = page.locator('.stage .world image').last();
      const before = hand === 'replace' ? await shown.getAttribute('href') : null;
      if (hand === 'drop') await HANDED.drop(page);
      else await chooseFrom(page, page.getByRole('button', { name: 'Replace picture…' }));
      release();
      if (hand === 'drop') await expect(pictures(page)).toHaveCount(1);
      else await expect(shown).not.toHaveAttribute('href', before as string);
      await expect(why(page)).toBeVisible();
      await expect(why(page).getByRole('button', { name: 'Close' })).toBeVisible();
      // What the person does next is made with the notice in front of them.
      await page.locator('.stage').focus();
      await page.keyboard.press('Shift+ArrowRight');
      await expect(why(page)).toHaveCount(0);
    });

test('why a read timed out stays up when a file that waited lands', async ({ page, studio }) => {
  second(studio);
  await page.clock.install();
  await page.reload();
  await ready(page);
  await page.route('**/api/doc?file=two*', () => undefined);
  const asked = page.waitForRequest('**/api/doc?file=two*');
  await choosing(page, 'two.akdesign');
  await asked;
  await HANDED.drop(page);
  await page.clock.fastForward(TOO_LONG);
  await expect(pictures(page)).toHaveCount(1);
  await expect(why(page)).toBeVisible();
});

test('a picture answered after its read failed leaves the reason up', async ({ page, studio }) => {
  writeFileSync(join(studio.folder, 'two.akdesign'), '{');
  await page.reload();
  await ready(page);
  const release = await holdRequest(page, '**/api/doc?file=two*');
  const chooser = page.waitForEvent('filechooser');
  await page.locator('[data-action=place]').click();
  const picked = await chooser;
  const asked = page.waitForRequest('**/api/doc?file=two*');
  await choosing(page, 'two.akdesign');
  await asked;
  release();
  await expect(why(page)).toBeVisible();
  await picked.setFiles(PIXEL);
  await expect(pictures(page)).toHaveCount(1);
  await expect(why(page)).toBeVisible();
});

test('a file that waited for a new design that was refused is added', async ({ page }) => {
  const release = await holdFailure(page, '**/api/save-as');
  const asked = page.waitForRequest('**/api/save-as');
  await nameFile(page, 'newFile', 'fresh');
  await asked;
  await page.locator('dialog.ask').getByRole('button', { name: 'Cancel' }).click();
  await HANDED.drop(page);
  await expect(page.getByText(stillWaiting)).toBeVisible();
  release();
  await addedOnce(page);
});

for (const fails of [true, false])
  test(`a picture chosen during a save under a new name that ${fails ? 'fails is added' : 'works is refused'}`, async ({
    page,
  }) => {
    const url = '**/api/save-as';
    const release = await (fails ? holdFailure(page, url) : holdRequest(page, url));
    const chooser = page.waitForEvent('filechooser');
    await page.locator('[data-action=place]').click();
    const picked = await chooser;
    const asked = page.waitForRequest(url);
    await nameFile(page, 'saveAs', 'copy');
    await asked;
    await picked.setFiles(PIXEL);
    release();
    if (fails) await expect(pictures(page)).toHaveCount(1);
    else {
      await expect(page.locator('.notice.refused')).toContainText('another design was opened');
      await expect(pictures(page)).toHaveCount(0);
    }
  });

/** Each opens something that takes Escape, and says when it has gone. */
const TAKES_ESCAPE = {
  'a menu': async (page: Page) => {
    await fileButton(page).click();
    await expect(page.locator('.menu [data-action=newFile]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.menu [data-action=newFile]')).toBeHidden();
  },
  'a drawer': async (page: Page) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const toggle = page.locator('[data-action=showLayers]');
    await toggle.click();
    await page.locator('.stage').focus();
    await page.keyboard.press('Escape');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  },
  'a crop': async (page: Page) => {
    await pictures(page).click();
    const crop = page.getByRole('button', { name: 'Crop on canvas' });
    await crop.click();
    await page.locator('.stage').focus();
    await page.keyboard.press('Escape');
    await expect(page.locator('.stage .crop-frame')).toHaveCount(0);
  },
  'the pen': async (page: Page) => {
    await page.locator('.stage').focus();
    await page.keyboard.press('p');
    await expect(page.locator('.stage.drawing')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('.stage.drawing')).toHaveCount(0);
  },
  'a drag': async (page: Page) => {
    const box = await page.locator('.stage').boundingBox();
    if (!box) throw new Error('no canvas');
    await page.mouse.move(box.x + 40, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + 90, box.y + 90, { steps: 4 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
  },
};

for (const [name, use] of Object.entries(TAKES_ESCAPE))
  test(`an Escape that ${name} takes leaves the file waiting`, async ({ page, studio }) => {
    if (name === 'a crop') await withPicture(page);
    const before = await pictures(page).count();
    const release = await holdFailingReload(page, studio);
    await HANDED.drop(page);
    await expect(page.getByText(stillWaiting)).toBeVisible();
    await use(page);
    await expect(page.locator('.notice.refused')).toHaveCount(0);
    release();
    await expect(pictures(page)).toHaveCount(before + 1);
  });

test('a file that waited does not take the text being edited', async ({ page, studio }) => {
  await nudge(page);
  otherWriter(studio);
  await page.keyboard.press('Control+s');
  await expect(page.locator('.notice.bad')).toBeVisible();
  await page.locator('.stage').focus();
  await page.keyboard.press('Enter');
  const field = page.locator('textarea.text-edit');
  await expect(field).toBeFocused();
  const release = await holdFailure(page, '**/api/doc?file=demo*');
  const asked = page.waitForRequest('**/api/doc?file=demo*');
  await page.locator('.notice.bad').getByRole('button', { name: 'Reload' }).click();
  await asked;
  await field.focus();
  await HANDED.drop(page);
  release();
  await expect(pictures(page)).toHaveCount(1);
  await expect(field).toBeFocused();
  await expect(dot(page)).toHaveAttribute('aria-selected', 'false');
});

test('a file that waited does not take a selection made meanwhile', async ({ page, studio }) => {
  const release = await holdFailingReload(page, studio);
  await HANDED.drop(page);
  await row(page, 'note').click();
  release();
  await expect(pictures(page)).toHaveCount(1);
  await expect(row(page, 'note')).toHaveAttribute('aria-selected', 'true');
  await expect(dot(page)).toHaveAttribute('aria-selected', 'false');
});

test('a file that waited is selected when nothing else was done', async ({ page, studio }) => {
  const release = await holdFailingReload(page, studio);
  await HANDED.drop(page);
  release();
  await expect(dot(page)).toHaveAttribute('aria-selected', 'true');
});

test('a file dropped before the view moved lands where it was dropped', async ({
  page,
  studio,
}) => {
  await HANDED.drop(page);
  const there = await chosenX(page).inputValue();
  await page.locator('.stage').focus();
  await page.keyboard.press('Control+z');
  await expect(pictures(page)).toHaveCount(0);
  const release = await holdFailingReload(page, studio);
  await HANDED.drop(page);
  await page.locator('.stage').focus();
  await page.keyboard.press('-');
  release();
  await expect(dot(page)).toHaveCount(1);
  await dot(page).click();
  await expect(chosenX(page)).toHaveValue(there);
});

test('a file that waited does not clear what was said meanwhile', async ({ page, studio }) => {
  await withPicture(page);
  const release = await holdFailingReload(page, studio);
  await pictures(page).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Replace picture…' }).click();
  await (await chooser).setFiles({
    name: 'bad.png',
    mimeType: 'image/png',
    buffer: Buffer.from('x'),
  });
  await HANDED.drop(page);
  release();
  await expect(dot(page)).toHaveCount(1);
  await expect(page.locator('[data-about=message]')).toContainText('bad.png was not added');
});

/** Hold back the reading of every file called `name`. */
const readSlowly = (page: Page, name: string) =>
  page.evaluate((name) => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      if (this.name === name) await new Promise((resolve) => setTimeout(resolve, 1000));
      return read.call(this);
    };
  }, name);

test('a file still being read when the design failed to arrive does not clear what was said', async ({
  page,
  studio,
}) => {
  await withPicture(page);
  const release = await holdFailingReload(page, studio);
  await pictures(page).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Replace picture…' }).click();
  await (await chooser).setFiles({
    name: 'bad.png',
    mimeType: 'image/png',
    buffer: Buffer.from('x'),
  });
  await readSlowly(page, 'dot.png');
  await HANDED.drop(page);
  release();
  await expect(page.locator('[data-about=message]')).toContainText('bad.png was not added');
  await expect(dot(page)).toHaveCount(1);
  await expect(page.locator('[data-about=message]')).toContainText('bad.png was not added');
});

test('two files that waited both leave the reason up, and the last is selected', async ({
  page,
  studio,
}) => {
  const release = await (await holdUnreadable(page, studio, 'reload')).start();
  await HANDED.drop(page);
  await HANDED.paste(page);
  release();
  await expect(pictures(page)).toHaveCount(2);
  await expect(why(page)).toBeVisible();
  await expect(page.locator('.tree [data-id="image-2"]')).toHaveAttribute('aria-selected', 'true');
});

const nameField = (page: Page) => page.getByRole('textbox', { name: 'Name', exact: true });

/** Press on a layer of the canvas and move it, without letting go. */
const startMoving = async (page: Page, id: string) => {
  const box = await layer(page, id).boundingBox();
  if (!box) throw new Error(`no ${id} on the canvas`);
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 30, y + 20, { steps: 4 });
};

test('a picture chosen before a drag began leaves the dragged layer selected', async ({ page }) => {
  await row(page, 'title').click();
  const chooser = page.waitForEvent('filechooser');
  await page.locator('[data-action=place]').click();
  const picked = await chooser;
  await startMoving(page, 'title');
  await picked.setFiles(PIXEL);
  await expect(pictures(page)).toHaveCount(1);
  await page.mouse.up();
  await expect(row(page, 'title')).toHaveAttribute('aria-selected', 'true');
  await expect(pictures(page)).toHaveAttribute('aria-selected', 'false');
});

/** Type into a field of the selected layer and leave it uncommitted. */
const TYPED = {
  X: {
    field: chosenX,
    text: '123',
    landed: (page: Page) => expect(chosenX(page)).toHaveValue('123'),
  },
  Name: {
    field: nameField,
    text: 'Headline',
    landed: (page: Page) => expect(row(page, 'title')).toContainText('Headline'),
  },
};

for (const [name, typed] of Object.entries(TYPED))
  for (const waited of [true, false])
    test(`a file ${waited ? 'that waited' : 'dropped'} leaves what is typed in ${name} for its layer`, async ({
      page,
      studio,
    }) => {
      const release = waited ? await holdFailingReload(page, studio) : undefined;
      await row(page, 'title').click();
      if (release) await HANDED.drop(page);
      await typed.field(page).selectText();
      await typed.field(page).pressSequentially(typed.text);
      if (release) release();
      else await HANDED.drop(page);
      await expect(pictures(page)).toHaveCount(1);
      await expect(row(page, 'title')).toHaveAttribute('aria-selected', 'true');
      await expect(typed.field(page)).toHaveValue(typed.text);
      await typed.field(page).press('Enter');
      await typed.landed(page);
    });

for (const how of ['nothing is being done', 'a field was only entered', 'a value was committed'])
  test(`a dropped picture is selected when ${how}`, async ({ page }) => {
    await row(page, 'title').click();
    if (how === 'a field was only entered') await chosenX(page).focus();
    if (how === 'a value was committed') {
      await chosenX(page).fill('60');
      await chosenX(page).press('Enter');
    }
    await HANDED.drop(page);
    await expect(pictures(page)).toHaveAttribute('aria-selected', 'true');
  });

test('a layer an earlier wait placed is not taken from the person later', async ({
  page,
  studio,
}) => {
  const unreadable = await holdUnreadable(page, studio, 'reload');
  const first = await unreadable.start();
  await HANDED.drop(page);
  first();
  const placed = page.locator('.tree [data-id="image-1"]');
  await expect(placed).toHaveAttribute('aria-selected', 'true');
  await row(page, 'title').click();
  const second = await unreadable.start();
  await HANDED.drop(page);
  // The person goes back to the first picture while the second file waits.
  await placed.click();
  second();
  await expect(pictures(page)).toHaveCount(2);
  await expect(placed).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.tree [data-id="image-2"]')).toHaveAttribute('aria-selected', 'false');
});

/** Each leaves the field showing what is already stored. */
const PUT_BACK = {
  'typed and deleted in X': async (page: Page) => {
    await chosenX(page).press('End');
    await chosenX(page).press('1');
    await chosenX(page).press('Backspace');
  },
  'left and entered again in X': async (page: Page) => {
    await chosenX(page).press('End');
    await chosenX(page).press('1');
    await chosenX(page).press('Backspace');
    await chosenX(page).press('Tab');
    await chosenX(page).focus();
  },
  'typed and undone in Name': async (page: Page) => {
    await nameField(page).press('End');
    await nameField(page).press('x');
    await nameField(page).press('Control+z');
  },
};

for (const [how, type] of Object.entries(PUT_BACK))
  test(`a dropped picture is selected when a value was ${how}`, async ({ page }) => {
    await row(page, 'title').click();
    const x = await chosenX(page).inputValue();
    const name = await nameField(page).inputValue();
    await type(page);
    await expect(chosenX(page)).toHaveValue(x);
    await expect(nameField(page)).toHaveValue(name);
    await HANDED.drop(page);
    await expect(pictures(page)).toHaveAttribute('aria-selected', 'true');
    // Nothing of the earlier layer stays in the fields of the new one.
    await expect(nameField(page)).toHaveValue('dot');
  });

for (const [field, layerId, label, set] of [
  [
    'the text colour',
    'title',
    'Text colour',
    (node: Stored) => {
      node.textStyle = { ...node.textStyle, color: '#AbCdEf' };
    },
  ],
  [
    'a fill colour',
    'mirrored',
    'Fill',
    (node: Stored) => {
      node.fills = [{ kind: 'solid', color: '#AbCdEf' }];
    },
  ],
] as const) {
  test(`${field} stored in capitals and put back leaves nothing to commit`, async ({
    page,
    studio,
  }) => {
    const doc = JSON.parse(read(studio));
    set(doc.nodes[layerId]);
    writeFileSync(join(studio.folder, 'demo.akdesign'), JSON.stringify(doc));
    await page.reload();
    await ready(page);
    await row(page, layerId).click();
    const swatch = page.locator(`input[type=color][data-field="${label}"]`);
    await swatch.focus();
    // What the picker does while it is open: input alone, ending where it began.
    await swatch.evaluate((element) => {
      const input = element as HTMLInputElement;
      for (const value of ['#000000', '#abcdef']) {
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await expect(swatch).toBeFocused();
    await HANDED.drop(page);
    await expect(pictures(page)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Control+s');
    await expect(state(page)).toHaveText('Saved');
    expect(read(studio)).toContain('#AbCdEf');
  });
}

interface Stored {
  textStyle?: Record<string, unknown>;
  fills?: unknown[];
}
