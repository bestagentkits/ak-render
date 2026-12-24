/** Seeing what a new release of a shared library would change, and accepting it. */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { type Library, packLibrary, pinCommand } from '../../src/canvas/library/index.js';
import type { Command } from '../../src/design/commands/types.js';
import { type DesignDocument, serializeDesign } from '../../src/design/index.js';
import {
  design,
  instance,
  library,
  OPTIONS,
  page as onPage,
  run,
  source,
  taken,
} from '../unit/canvas-library-fixture.js';
import {
  adding,
  carriedNotices,
  droppedMode,
  fontConflict,
  orphansFull,
  ownNumberOutOfRange,
  refusals,
  type State,
  taking,
} from './canvas-studio-library-states.js';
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

/** A release that recolours, and drops the title that one instance overrides. */
function second(): Library {
  const doc = run(source(), [
    { type: 'setToken', name: 'brand', token: { type: 'color', value: '#b02a37' } },
    { type: 'delete', id: 'title' },
  ]);
  return library(doc, { release: 2 });
}

const fileOf = (from: Library): string => {
  // What `pack` writes: the parsed library without its own hash.
  const { sha256: _hash, ...file } = from;
  return JSON.stringify(file);
};

const demo = (studio: Studio) => join(studio.folder, 'demo.akdesign');
const write = (studio: Studio, doc: DesignDocument) =>
  writeFileSync(demo(studio), serializeDesign(doc));

async function pick(page: Page, text: string): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /^Preview an update from a file/ }).click();
  await (await chooser).setFiles({
    name: 'ui.aklib.json',
    mimeType: 'application/json',
    buffer: Buffer.from(text),
  });
}

const dialog = (page: Page) => page.locator('dialog.library-preview');
const accept = (page: Page) => dialog(page).getByRole('button', { name: 'Accept update' });

test('an update is shown first, applied as one undo step and saved as previewed', async ({
  page,
  studio,
}) => {
  const before = onPage();
  write(studio, before);
  await studio.open(page);
  const next = second();

  await pick(page, fileOf(next));
  await expect(dialog(page).getByRole('heading')).toHaveText('Bộ giao diện: version 1 to 2');
  await expect(dialog(page)).toContainText('Overrides with no target now');
  await expect(dialog(page)).toContainText('hero: ui:title');
  await expect(dialog(page)).toContainText('Instances affected');
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(state(page)).toHaveText('Saved');

  await pick(page, fileOf(next));
  await accept(page).click();
  await expect(state(page)).toHaveText('Unsaved changes');
  await expect(page.locator('.library-row')).toContainText('Version 2');
  await page.keyboard.press('Control+z');
  await expect(page.locator('.library-row')).toContainText('Version 1');
  await page.keyboard.press('Control+Shift+z');
  await expect(page.locator('.library-row')).toContainText('Version 2');

  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  expect(readFileSync(demo(studio), 'utf8')).toBe(serializeDesign(taken(before, next)));
  await page.reload();
  await ready(page);
  await expect(row(page, 'board')).toBeVisible();
  await expect(page.locator('.library-row')).toContainText('Version 2');
});

const panel = (page: Page) => page.locator('.library-row');
const press = (page: Page, name: RegExp | string) =>
  panel(page).getByRole('button', { name }).click();

async function pickRollback(page: Page, text: string): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await press(page, /^Roll back from a file/);
  await (await chooser).setFiles({
    name: 'ui.aklib.json',
    mimeType: 'application/json',
    buffer: Buffer.from(text),
  });
}

test('pinning is a button, and a pinned library is unpinned from its preview', async ({
  page,
  studio,
}) => {
  write(studio, onPage());
  await studio.open(page);
  await press(page, /^Pin this version/);
  await expect(panel(page)).toContainText('Pinned');
  await page.keyboard.press('Control+z');
  await expect(panel(page)).not.toContainText('Pinned');
  await page.keyboard.press('Control+Shift+z');

  await pick(page, fileOf(second()));
  await expect(accept(page)).toHaveCount(0);
  await expect(dialog(page)).not.toContainText('ak-render');
  await dialog(page).getByRole('button', { name: 'Unpin' }).click();
  await accept(page).click();
  await expect(panel(page)).toContainText('Version 2');
  await expect(panel(page)).not.toContainText('Pinned');
});

test('rolls back from the earlier file, with the same preview and one undo step', async ({
  page,
  studio,
}) => {
  write(studio, taken(onPage(), second()));
  await studio.open(page);
  // Picked as an update, an older file is offered as a rollback.
  await pick(page, fileOf(library()));
  await expect(accept(page)).toHaveCount(0);
  await dialog(page).getByRole('button', { name: 'Roll back to this version' }).click();
  await expect(dialog(page)).toContainText('Overrides restored');
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(state(page)).toHaveText('Saved');

  await pickRollback(page, fileOf(library()));
  await dialog(page).getByRole('button', { name: 'Accept rollback' }).click();
  await expect(panel(page)).toContainText('Version 1');
  await expect(page.locator('.notices')).toContainText('back at version 1');
  await page.keyboard.press('Control+z');
  await expect(panel(page)).toContainText('Version 2');
});

test('local changes are discarded only on request, inside the preview', async ({
  page,
  studio,
}) => {
  write(studio, run(onPage(), [{ type: 'set', id: 'ui:title', props: { text: 'Của tôi' } }]));
  await studio.open(page);
  await pick(page, fileOf(second()));
  await expect(accept(page)).toHaveCount(0);
  const discard = dialog(page).getByRole('checkbox', { name: /^Discard my changes/ });
  await expect(discard).not.toBeChecked();
  await discard.click();
  await expect(discard).toBeChecked();
  await accept(page).click();
  await expect(panel(page)).toContainText('Version 2');
  await page.keyboard.press('Control+z');
  await expect(panel(page)).toContainText('Version 1');
});

test('the preview speaks in names and states the terms', async ({ page, studio }) => {
  const named = run(source(), [
    { type: 'set', id: 'card', props: { name: 'Thẻ gói' } },
    { type: 'set', id: 'title', props: { name: 'Tiêu đề' } },
  ]);
  const before = run(onPage(library(named)), [
    { type: 'set', id: 'hero', props: { name: 'Khu đầu trang' } },
  ]);
  write(studio, before);
  await studio.open(page);
  const next = library(run(named, [{ type: 'delete', id: 'title' }]), {
    release: 2,
    license: { spdx: 'Apache-2.0', holder: 'Khác' },
  });
  await pick(page, fileOf(next));
  await expect(dialog(page)).toContainText('Component Thẻ gói');
  await expect(dialog(page)).toContainText('Khu đầu trang: Tiêu đề');
  await expect(dialog(page)).toContainText(
    'changes from MIT, held by Example to Apache-2.0, held by Khác',
  );
  await dialog(page).locator('summary').click();
  await expect(dialog(page).locator('details')).toContainText('Tiêu đề: ui:title');
});

test('a design that changed while previewing is left alone', async ({ page, studio }) => {
  write(studio, onPage());
  await studio.open(page);
  await press(page, /^Pin this version/);
  await press(page, /^Unpin/);
  await pick(page, fileOf(second()));
  await expect(accept(page)).toBeVisible();
  // The dialog keeps a person out; this stands for any other change under it.
  await page.evaluate(() => document.querySelector<HTMLElement>('[data-action=undo]')?.click());
  await accept(page).click();
  await expect(page.locator('.notices')).toContainText('The design changed');
  await expect(panel(page)).toContainText('Version 1');
});

test('a release with compressed fonts asks to save and reload, which shows them', async ({
  page,
  studio,
}) => {
  const bytes = readFileSync(new URL('../../assets/fonts/fraunces/latin.woff2', import.meta.url));
  const withFont = library(
    run(source(), [
      {
        type: 'setAsset',
        id: 'face',
        asset: {
          mime: 'font/woff2',
          sha256: createHash('sha256').update(bytes).digest('hex'),
          size: bytes.length,
          data: bytes.toString('base64'),
          family: 'Library Serif',
          weight: 400,
          fontStyle: 'normal',
        },
      },
      { type: 'set', id: 'label', props: { textStyle: { fontFamily: 'Library Serif' } } },
    ]),
    { release: 2 },
  );
  write(studio, onPage());
  await studio.open(page);
  await pick(page, fileOf(withFont));
  await accept(page).click();
  await expect(page.locator('.notices')).toContainText('Save and reload to see its new fonts');
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  await page.reload();
  await ready(page);
  await expect(panel(page)).toContainText('Version 2');
  await expect(page.locator('.notices')).not.toContainText('font');
});

test('on a narrow window the notice stands over the drawer it was started from', async ({
  page,
  studio,
}) => {
  write(studio, onPage());
  await page.setViewportSize({ width: 390, height: 740 });
  await studio.open(page);
  await page.getByRole('button', { name: 'Layers panel' }).click();
  await pick(page, fileOf(second()));
  await accept(page).click();
  const said = page.locator('.notices .notice').first();
  await expect(said).toContainText('version 2');
  const onTop = await said.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return element.contains(at);
  });
  expect(onTop).toBe(true);
});

test('a file that is not this library changes nothing and says why', async ({ page, studio }) => {
  write(studio, onPage());
  await studio.open(page);
  await pick(page, '{"kind":"ak-library","__proto__":{}}');
  await expect(page.locator('.notices')).toContainText('not a usable library');
  const other = packLibrary(source(), { ...OPTIONS, id: 'other' });
  if (!other.ok) throw new Error(other.message);
  await pick(page, JSON.stringify(other.file));
  await expect(page.locator('.notices')).toContainText('"other", not "ui"');
  await expect(dialog(page)).toHaveCount(0);
  await expect(state(page)).toHaveText('Saved');
});

/** Press the preview button and keep the file chooser open. */
const asking = async (page: Page) => {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /^Preview an update from a file/ }).click();
  return chooser;
};
const aklib = (from: Library) => ({
  name: 'ui.aklib.json',
  mimeType: 'application/json',
  buffer: Buffer.from(fileOf(from)),
});
const openOther = async (page: Page, file: string) => {
  await page.locator('[data-action=file]').click();
  await page.locator(`.menu [data-action="${file}"]`).click();
};

test('a file chosen for one design is not previewed over another', async ({ page, studio }) => {
  write(studio, onPage());
  writeFileSync(join(studio.folder, 'two.akdesign'), serializeDesign(onPage()));
  await studio.open(page);
  const release = await holdRequest(page, '**/api/doc?file=two*');
  await openOther(page, 'two.akdesign');
  const picked = await asking(page);
  release();
  await expect(page.locator('[data-action=file]')).toHaveAttribute('data-value', 'two.akdesign');
  await picked.setFiles(aklib(second()));
  await expect(page.locator('.notices')).toContainText(
    'ui.aklib.json was not previewed: another design was opened',
  );
  await expect(dialog(page)).toHaveCount(0);
});

/** Save over another program's change, then ask for the file to be read again. */
async function reload(page: Page, studio: Studio, hold: typeof holdRequest) {
  await row(page, 'hero').click();
  await page.locator('.stage').focus();
  await page.keyboard.press('ArrowRight');
  write(studio, taken(onPage(), second()));
  await page.keyboard.press('Control+s');
  const release = await hold(page, '**/api/doc?file=demo*');
  const asked = page.waitForRequest('**/api/doc?file=demo*');
  await page.locator('.notice.bad').getByRole('button', { name: 'Reload' }).click();
  await asked;
  return release;
}

test('a file chosen before the design is reloaded is not previewed', async ({ page, studio }) => {
  write(studio, onPage());
  await studio.open(page);
  const release = await reload(page, studio, holdRequest);
  const picked = await asking(page);
  release();
  await expect(state(page)).toHaveText('Saved');
  await picked.setFiles(aklib(second()));
  await expect(page.locator('.notices')).toContainText('the design was reloaded');
  await expect(dialog(page)).toHaveCount(0);
});

test('a value typed while a chosen file waits is stored before the preview', async ({
  page,
  studio,
}) => {
  write(studio, onPage());
  await studio.open(page);
  const release = await reload(page, studio, holdFailure);
  const picked = await asking(page);
  await picked.setFiles(aklib(second()));
  const x = page.getByRole('spinbutton', { name: 'X', exact: true });
  await x.fill('123');
  await expect(x).toBeFocused();
  release();
  await accept(page).click();
  await expect(page.locator('.library-row')).toContainText('Version 2');
  await expect(x).toHaveValue('123');
});

test('the preview footer is drawn like any dialog footer under the pointer', async ({
  page,
  studio,
}) => {
  write(studio, onPage());
  await studio.open(page);
  await pick(page, fileOf(second()));
  const footer = dialog(page).locator('.buttons');
  await footer.hover({ position: { x: 4, y: 4 } });
  await expect(footer).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});

test('switching, reloading and creating designs never shows another design’s instances', async ({
  page,
  studio,
}) => {
  // The same instance ids in both, so anything kept by id would show through.
  write(studio, onPage());
  writeFileSync(join(studio.folder, 'two.akdesign'), serializeDesign(taken(onPage(), second())));
  await studio.open(page);
  const fromMenu = async (action: string) => {
    await page.locator('[data-action=file]').click();
    await page.locator(`.menu [data-action="${action}"]`).click();
  };
  const title = layer(page, 'hero/ui:title');
  await expect(title).toContainText('Gói gia đình');
  await fromMenu('two.akdesign');
  await expect(layer(page, 'hero')).toBeVisible();
  await expect(title).toHaveCount(0);
  await fromMenu('demo.akdesign');
  await expect(title).toContainText('Gói gia đình');

  // Changed outside the Studio, then read again.
  write(studio, taken(onPage(), second()));
  await page.reload();
  await ready(page);
  await expect(layer(page, 'hero')).toBeVisible();
  await expect(title).toHaveCount(0);

  await fromMenu('newFile');
  await page.locator('dialog.ask').getByRole('textbox').fill('fresh');
  await page.locator('dialog.ask button[type=submit]').click();
  await expect(page.locator('[data-action=file]')).toHaveAttribute('data-value', 'fresh.akdesign');
  await expect(layer(page, 'hero')).toHaveCount(0);
  await expect(page.locator('.library-row')).toHaveCount(0);
});

const SAID = {
  en: {
    check: /^Preview an update from a file/,
    back: /^Roll back from a file/,
    accept: 'Accept update',
    fonts: 'The library has a different file for the font “Library Serif”',
    keep: 'Keep my fonts',
    kept: 'Your fonts stay',
    full: 'Too many overrides are kept aside to add more',
    drop: 'Delete the kept-aside overrides',
    mode: 'No colour set called "dark" remains',
    notice: 'component(s) from "acme" under their own licence: LicenseRef-Acme, held by Acme',
    takeTokens: 'Use the library’s values for my tokens of the same name',
    free: 'Give them new IDs',
    unlinked: 'Links removed because their target is not in this version',
  },
  vi: {
    check: /^Xem trước bản cập nhật từ tệp/,
    back: /^Quay lại bản cũ từ tệp/,
    accept: 'Chấp nhận cập nhật',
    fonts: 'Thư viện có tệp khác cho phông chữ “Library Serif”',
    keep: 'Giữ phông chữ của tôi',
    kept: 'Phông chữ của bạn được giữ',
    full: 'Có quá nhiều ghi đè đang lưu riêng',
    drop: 'Xóa các ghi đè đang lưu riêng',
    mode: 'Không còn bộ màu "dark"',
    notice: 'thành phần từ "acme" theo giấy phép riêng: LicenseRef-Acme, chủ sở hữu Acme',
    takeTokens: 'Dùng giá trị của thư viện cho các token cùng tên của tôi',
    free: 'Cấp ID mới',
    unlinked: 'Liên kết bị gỡ vì đích không còn trong phiên bản này',
  },
};

for (const language of ['en', 'vi'] as const) {
  const said = SAID[language];
  const preview = async (page: Page, studio: Studio, state: State, way = said.check) => {
    write(studio, state.design);
    await studio.open(page);
    if (language === 'vi') {
      await page.locator('[data-action=language]').click();
      await page.getByRole('menuitemradio', { name: 'Tiếng Việt' }).click();
    }
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: way }).click();
    await (await chooser).setFiles({
      name: 'ui.aklib.json',
      mimeType: 'application/json',
      buffer: Buffer.from(fileOf(state.next)),
    });
    await expect(dialog(page)).toBeVisible();
  };
  const take = (page: Page) => dialog(page).getByRole('button', { name: said.accept });

  for (const refusal of refusals())
    test(`${refusal.name} is told in this language, with no flag (${language})`, async ({
      page,
      studio,
    }) => {
      await preview(page, studio, refusal, refusal.back ? said.back : said.check);
      await expect(dialog(page).locator('.library-blocked')).toContainText(refusal.said[language]);
      await expect(dialog(page)).not.toContainText(/--|run again|ak-render/u);
      await expect(take(page)).toHaveCount(0);
    });

  test(`a font the design has its own file for blocks until kept (${language})`, async ({
    page,
    studio,
  }) => {
    await preview(page, studio, fontConflict());
    await expect(dialog(page)).toContainText(said.fonts);
    await expect(dialog(page)).toContainText('Library Serif');
    await expect(take(page)).toHaveCount(0);
    await dialog(page).getByRole('checkbox', { name: said.keep }).click();
    await expect(dialog(page)).toContainText(said.kept);
    await take(page).click();
    await expect(page.locator('.library-row')).toContainText('2');
  });

  test(`a taken ID is given away on request, in one undo step (${language})`, async ({
    page,
    studio,
  }) => {
    await preview(page, studio, { design: taking(), next: adding() });
    await expect(take(page)).toHaveCount(0);
    await dialog(page).getByRole('button', { name: said.free }).click();
    await expect(dialog(page).locator('.library-blocked')).toHaveCount(0);
    await take(page).click();
    await expect(page.locator('.library-row')).toContainText('2');
    await page.keyboard.press('Control+s');
    const held = () => JSON.parse(readFileSync(demo(studio), 'utf8')) as DesignDocument;
    await expect.poll(() => held().nodes.go?.links?.[0]?.to).toBe('ui:extra-c1');
    expect(held().nodes['ui:extra-c1']?.name).toBe('Ghi chú');
    expect(held().nodes['ui:extra']?.type).toBe('component');

    // The update, then the new IDs.
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+s');
    await expect.poll(() => held().nodes['ui:extra']?.name).toBe('Ghi chú');
    expect(held().nodes['ui:extra-c1']).toBeUndefined();
    expect(held().nodes.go?.links?.[0]?.to).toBe('ui:extra');
  });

  test(`a pinned library is unpinned before new IDs are offered (${language})`, async ({
    page,
    studio,
  }) => {
    const pin = pinCommand(taking(), 'ui', true);
    const design = run(taking(), pin ? [pin] : []);
    await preview(page, studio, { design, next: adding() });
    const offer = dialog(page).getByRole('button', { name: said.free });
    await expect(offer).toHaveCount(0);
    await dialog(page).locator('[data-action=library-unpin]').click();
    await expect(offer).toBeVisible();
  });

  test(`too many kept-aside overrides are named and dropped on request (${language})`, async ({
    page,
    studio,
  }) => {
    await preview(page, studio, orphansFull());
    await expect(dialog(page)).toContainText(said.full);
    await expect(dialog(page)).toContainText('Khu đầu trang');
    await expect(take(page)).toHaveCount(0);
    await dialog(page).getByRole('button', { name: said.drop }).click();
    await take(page).click();
    await expect(page.locator('.library-row')).toContainText('2');
  });

  test(`a colour set the release drops is said before accepting (${language})`, async ({
    page,
    studio,
  }) => {
    await preview(page, studio, droppedMode());
    await expect(dialog(page)).toContainText(said.mode);
    await take(page).click();
    await expect(page.locator('.library-row')).toContainText('2');
  });

  test(`a refusal offers the step that works, and removed links are listed (${language})`, async ({
    page,
    studio,
  }) => {
    await preview(page, studio, ownNumberOutOfRange());
    await expect(take(page)).toHaveCount(0);
    await dialog(page).getByRole('checkbox', { name: said.takeTokens }).click();
    await expect(dialog(page)).toContainText(said.unlinked);
    await take(page).click();
    await expect(page.locator('.library-row')).toContainText('2');
  });

  test(`carried notices show in the panel and in the preview (${language})`, async ({
    page,
    studio,
  }) => {
    await preview(page, studio, carriedNotices());
    await expect(dialog(page)).toContainText(said.notice);
    await expect(page.locator('.library-row')).toContainText(said.notice);
  });
}

/** Thirty definitions, each shown once, and a release that changes them all and the licence. */
function long(): { design: DesignDocument; next: Library } {
  const box = { x: 0, y: 0, width: 80, height: 20 };
  const ids = Array.from({ length: 30 }, (_, i) => i);
  const made = (word: string) =>
    design(
      ids.flatMap((i) => [
        { id: `c${i}`, type: 'component', ...box, y: i * 30, children: [`t${i}`] },
        { id: `t${i}`, type: 'text', ...box, text: `${word} ${i}` },
      ]) as never,
      ids.map((i) => `c${i}`),
    );
  const empty = design(
    [{ id: 'board', type: 'artboard', ...box, width: 800, height: 900, children: [] } as never],
    ['board'],
  );
  const shown = ids.map(
    (i): Command => ({
      type: 'insert',
      parent: 'board',
      nodes: [{ ...instance(`i${i}`, `ui:c${i}`), ...box, y: i * 25 }],
    }),
  );
  return {
    design: run(taken(empty, library(made('one'))), shown),
    next: library(made('two'), { release: 2, license: { spdx: 'LicenseRef-NoRedistribution' } }),
  };
}

for (const [width, height] of [
  [390, 740],
  [1440, 800],
] as const)
  test(`a long preview opens at its top, with the answer in reach (${width})`, async ({
    page,
    studio,
  }) => {
    const { design: before, next } = long();
    write(studio, before);
    await page.setViewportSize({ width, height });
    await studio.open(page);
    if (width < 700) await page.locator('[data-action=showLayers]').click();
    await pick(page, fileOf(next));
    const inView = (locator: ReturnType<typeof dialog>) =>
      expect(locator).toBeInViewport({ ratio: 1 });
    await inView(dialog(page).getByRole('heading'));
    await inView(
      dialog(page)
        .getByText(/LicenseRef-NoRedistribution/)
        .first(),
    );
    await inView(accept(page));
    await inView(dialog(page).getByRole('button', { name: 'Cancel' }));
    // The list is read with the keyboard, and the answer stays where it was.
    const body = dialog(page).locator('.library-body');
    expect(await body.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);
    await body.focus();
    await page.keyboard.press('End');
    await expect.poll(() => body.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
    await inView(dialog(page).getByRole('heading'));
    await inView(accept(page));
  });

test('ticking an option keeps the keyboard on it', async ({ page, studio }) => {
  write(studio, run(onPage(), [{ type: 'set', id: 'ui:title', props: { text: 'Sửa ở đây' } }]));
  await studio.open(page);
  await pick(page, fileOf(second()));
  const box = dialog(page).locator('[data-action=library-discard]');
  await box.focus();
  await page.keyboard.press('Space');
  await expect(box).toBeChecked();
  await expect(box).toBeFocused();
  await page.keyboard.press('Space');
  await expect(box).not.toBeChecked();
  await expect(box).toBeFocused();
});

for (const language of ['en', 'vi'] as const)
  test(`pinning from the keyboard stays on the button (${language})`, async ({ page, studio }) => {
    write(studio, onPage());
    await studio.open(page);
    if (language === 'vi') {
      await page.locator('[data-action=language]').click();
      await page.getByRole('menuitemradio', { name: 'Tiếng Việt' }).click();
    }
    await row(page, 'hero').click();
    const pin = page.locator('.library-row [data-action=library-pin]');
    const unpinned = await pin.textContent();
    await pin.focus();
    await page.keyboard.press('Enter');
    await expect(pin).not.toHaveText(unpinned as string);
    await expect(pin).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await expect(pin).toHaveText(unpinned as string);
    await expect(pin).toBeFocused();
    // Nothing but the two pins to take back: the arrow moved no layer.
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await expect(state(page)).toHaveText(language === 'vi' ? /^Đã lưu$/ : 'Saved');
  });
