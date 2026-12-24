/**
 * Work in progress: an open path, a crop, the bar that goes with them, files
 * that cannot be read, and how the controls are named.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';
import { layer, row, type Studio, state, test } from './canvas-studio-support.js';

const PICTURE = fileURLToPath(
  new URL('../../fixtures/canvas/image/quadrants.png', import.meta.url),
);

type Node = Record<string, unknown> & { id: string };

const board = (width: number, height: number, children: string[]): Node => ({
  id: 'board',
  type: 'artboard',
  x: 0,
  y: 0,
  width,
  height,
  children,
  fills: [{ kind: 'solid', color: '#ffffff' }],
});
const card: Node = {
  id: 'card',
  type: 'shape',
  shape: 'rectangle',
  x: 400,
  y: 300,
  width: 100,
  height: 60,
  fills: [{ kind: 'solid', color: '#3b82f6' }],
};
const path = (id: string, width: number, height: number, points: [number, number][]): Node => ({
  id,
  type: 'path',
  x: 0,
  y: 0,
  width,
  height,
  subpaths: [{ closed: true, points: points.map(([x, y]) => ({ x, y })) }],
  fills: [{ kind: 'solid', color: '#f59e0b' }],
});

async function load(page: Page, studio: Studio, nodes: Node[]): Promise<void> {
  const held = new Set(nodes.flatMap((node) => (node.children as string[] | undefined) ?? []));
  writeFileSync(
    join(studio.folder, 'demo.akdesign'),
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'working',
      name: 'Working',
      children: nodes.filter((node) => !held.has(node.id)).map((node) => node.id),
      nodes: Object.fromEntries(nodes.map((node) => [node.id, node])),
    }),
  );
  await studio.open(page);
}

const read = (studio: Studio) =>
  JSON.parse(readFileSync(join(studio.folder, 'demo.akdesign'), 'utf8')) as {
    nodes: Record<string, Node>;
  };
const paths = (studio: Studio) =>
  Object.values(read(studio).nodes).filter((node) => node.type === 'path');

async function speak(page: Page, language: string) {
  await page.locator('[data-action="language"]').click();
  await page.locator(`.menu [data-action="${language}"]`).click();
}

async function inGraphics(page: Page) {
  await page.locator('[data-action="workspace"]').click();
  await page.locator('.menu [data-action="graphics"]').click();
  await page.locator('.stage').focus();
}

/** Click where a point of a 600 by 420 artboard is on screen. */
async function clickAt(page: Page, x: number, y: number) {
  const box = await layer(page, 'board').boundingBox();
  if (!box) throw new Error('no board');
  await page.mouse.click(box.x + (box.width / 600) * x, box.y + (box.height / 420) * y);
}

const anchors = (page: Page) => page.locator('.stage .anchor');
const bar = (page: Page) => page.locator('.mode-bar');

async function penWithCardChosen(page: Page, studio: Studio) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await load(page, studio, [board(600, 420, ['card']), card]);
  await inGraphics(page);
  await page.keyboard.press('1');
  await row(page, 'card').click();
  await page.locator('.stage').focus();
  await page.keyboard.press('p');
}

test('Delete and Backspace take back a point wherever the focus is', async ({ page, studio }) => {
  await penWithCardChosen(page, studio);
  for (const [x, y] of [
    [100, 100],
    [200, 150],
    [120, 220],
  ] as const)
    await clickAt(page, x, y);
  await bar(page).getByRole('button', { name: 'Finish' }).focus();
  await page.keyboard.press('Delete');
  await expect(anchors(page)).toHaveCount(2);
  await page.locator('[data-action=select]').focus();
  await page.keyboard.press('Backspace');
  await expect(anchors(page)).toHaveCount(1);
  await row(page, 'card').focus();
  await page.keyboard.press('Delete');
  await expect(anchors(page)).toHaveCount(0);
  await expect(row(page, 'card')).toHaveCount(1);
});

test('Delete while cropping never removes the picture', async ({ page, studio }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await load(page, studio, [board(600, 420, [])]);
  await inGraphics(page);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Picture or SVG…' }).click();
  await (await chooser).setFiles(PICTURE);
  await page.getByRole('button', { name: 'Crop on canvas' }).click();
  await page.locator('.stage').focus();
  await page.keyboard.press('Delete');
  await bar(page).getByRole('button').first().focus();
  await page.keyboard.press('Backspace');
  await page.locator('.tree [role=treeitem]').last().focus();
  await page.keyboard.press('Delete');
  await expect(page.locator('.stage .world image')).toHaveCount(1);
  await expect(page.locator('.stage [data-crop]').first()).toBeAttached();
});

test('saving finishes an open path, and one point never reads as saved', async ({
  page,
  studio,
}) => {
  await penWithCardChosen(page, studio);
  await clickAt(page, 100, 100);
  await expect(state(page)).toHaveText('Unsaved changes');
  await page.keyboard.press('Control+s');
  await expect(page.locator('.notice')).toContainText('The path has only one point');
  await expect(anchors(page)).toHaveCount(1);
  await expect(state(page)).toHaveText('Unsaved changes');
  // The message does not sit on the buttons that finish the path.
  const notice = await page.locator('.notice').boundingBox();
  const held = await bar(page).boundingBox();
  expect((notice?.y ?? 0) + (notice?.height ?? 0)).toBeLessThanOrEqual(held?.y ?? 0);
  expect(
    await page.evaluate(() => {
      const leaving = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(leaving);
      return leaving.defaultPrevented;
    }),
  ).toBe(true);

  await clickAt(page, 200, 150);
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  expect(paths(studio)).toHaveLength(1);
  await expect(bar(page)).toBeHidden();

  await page.locator('.stage').focus();
  await page.keyboard.press('p');
  await clickAt(page, 300, 100);
  await clickAt(page, 350, 200);
  await page.locator('[data-action=save]').click();
  await expect(state(page)).toHaveText('Saved');
  expect(paths(studio)).toHaveLength(2);
});

for (const width of [320, 390, 768, 1440])
  test(`the mode bar leaves the points of a fitted drawing clickable at ${width}`, async ({
    page,
    studio,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await load(page, studio, [
      board(400, 900, ['tall']),
      path('tall', 400, 900, [
        [200, 0],
        [400, 900],
        [0, 900],
      ]),
    ]);
    for (const language of ['en', 'vi']) {
      await speak(page, language);
      await page.locator('.stage').focus();
      await page.keyboard.press('0');
      const box = await layer(page, 'tall').boundingBox();
      if (!box) throw new Error('not drawn');
      await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
      await expect(anchors(page)).toHaveCount(3);
      await expect(bar(page)).toBeVisible();
      // Fitted again while the bar stands, the drawing stays clear of it.
      await page.keyboard.press('0');
      const covered = await anchors(page).evaluateAll(
        (all) =>
          all.filter((anchor) => {
            const at = anchor.getBoundingClientRect();
            const top = document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2);
            return !!top?.closest('.mode-bar');
          }).length,
      );
      expect(covered, language).toBe(0);
      await page.keyboard.press('Escape');
    }
  });

/** How much of the canvas the drawn board takes, along the side it fills most. */
async function filled(page: Page): Promise<number> {
  const canvas = await page.locator('main.canvas').boundingBox();
  const box = await layer(page, 'board').boundingBox();
  if (!canvas || !box) throw new Error('not drawn');
  return Math.max(box.width / canvas.width, box.height / canvas.height);
}

for (const [width, height] of [
  [568, 320],
  [667, 375],
  [640, 360],
  [320, 256],
  [390, 800],
  [768, 800],
  [1440, 900],
] as const)
  test(`a fitted board fills the canvas at ${width}x${height}`, async ({ page, studio }) => {
    await page.setViewportSize({ width, height });
    await load(page, studio, [board(600, 420, ['card']), card]);
    await expect.poll(() => filled(page)).toBeGreaterThan(0.65);
    await page.locator('.stage').focus();
    await page.keyboard.press('0');
    expect(await filled(page)).toBeGreaterThan(0.65);
  });

/** The lines of the first notice that something else is drawn over. */
const covered = (page: Page) =>
  page.locator('.notice').evaluate((notice) => {
    const text = document.createRange();
    text.selectNodeContents(notice);
    return [...text.getClientRects()].filter((line) => {
      const top = document.elementFromPoint(line.x + line.width / 2, line.y + line.height / 2);
      return !top || !notice.contains(top);
    }).length;
  });

test.describe('by touch, the bar and the help', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('a fit while drawing on a short screen does not shrink the board away', async ({
    page,
    studio,
  }) => {
    await page.setViewportSize({ width: 568, height: 320 });
    await load(page, studio, [board(600, 420, ['card']), card]);
    await inGraphics(page);
    await page.keyboard.press('p');
    await clickAt(page, 100, 100);
    await expect(bar(page)).toBeVisible();
    await page.keyboard.press('0');
    expect(await filled(page)).toBeGreaterThan(0.45);
  });

  for (const height of [640, 568])
    for (const language of ['en', 'vi'])
      test(`no line of a notice is under the pen bar at 320x${height} (${language})`, async ({
        page,
        studio,
      }) => {
        await page.setViewportSize({ width: 320, height });
        await load(page, studio, [board(600, 420, ['card']), card]);
        await speak(page, language);
        await inGraphics(page);
        await page.keyboard.press('p');
        await clickAt(page, 100, 100);
        await page.keyboard.press('Control+s');
        await expect(page.locator('.notice')).toBeVisible();
        await expect(bar(page)).toBeVisible();
        expect(await covered(page)).toBe(0);
      });

  for (const [language, title, said] of [
    ['en', 'Touch and keyboard', /two fingers.*pinch/iu],
    ['vi', 'Chạm và phím tắt', /hai ngón.*chụm/iu],
  ] as const)
    test(`the help says how to move and zoom by touch (${language})`, async ({ page, studio }) => {
      await page.setViewportSize({ width: 390, height: 700 });
      await load(page, studio, [board(600, 420, ['card']), card]);
      await speak(page, language);
      await page.locator('[data-action="showProperties"]').click();
      const help = page.locator('.panel.right details').last();
      await expect(help.locator('summary')).toHaveText(title);
      await help.locator('summary').click();
      await expect(help).toContainText(said);
      await expect(page.locator('#canvas-keys')).toContainText(said);
    });
});

test('an open path that cannot be stored stays on the canvas', async ({ page, studio }) => {
  await penWithCardChosen(page, studio);
  for (const [x, y] of [
    [100, 100],
    [200, 150],
    [120, 220],
  ] as const)
    await clickAt(page, x, y);
  await row(page, 'board').click();
  await page.keyboard.press('Control+Shift+L');
  const refused = async () => {
    await expect(page.locator('.notice')).toContainText('A lock does not allow this change.');
    await expect(anchors(page)).toHaveCount(3);
    await expect(state(page)).toHaveText('Unsaved changes');
    expect(paths(studio)).toHaveLength(0);
  };
  await page.keyboard.press('Control+s');
  await refused();
  await bar(page).getByRole('button', { name: 'Finish' }).click();
  await refused();
  // Another tool would end the path, so the pen stays in hand with it.
  await page.locator('[data-action=select]').click();
  await refused();
  await page.locator('.stage').focus();
  await page.keyboard.press('Escape');
  await expect(anchors(page)).toHaveCount(0);
  await expect(bar(page)).toBeHidden();
});

/** An open path under a lock, which cannot be added to the design. */
async function lockedPath(page: Page, studio: Studio) {
  writeFileSync(
    join(studio.folder, 'other.akdesign'),
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'other',
      name: 'Other',
      children: ['board'],
      nodes: { board: board(200, 200, []) },
    }),
  );
  await penWithCardChosen(page, studio);
  for (const [x, y] of [
    [100, 100],
    [200, 150],
    [120, 220],
  ] as const)
    await clickAt(page, x, y);
  await row(page, 'board').click();
  await page.keyboard.press('Control+Shift+L');
}

async function fromFileMenu(page: Page, action: string) {
  await page.locator('[data-action=file]').click();
  await page.locator(`.menu [data-action="${action}"]`).click();
}

for (const [language, action, said, giveUp] of [
  ['en', 'other.akdesign', 'the other design was not opened', 'Give up the path'],
  ['vi', 'other.akdesign', 'chưa mở được bản thiết kế kia', 'Bỏ đường nét'],
  ['en', 'newFile', 'no new design was created', 'Give up the path'],
  ['vi', 'newFile', 'chưa tạo bản thiết kế mới', 'Bỏ đường nét'],
] as const)
  test(`an open path that keeps ${action} back says so (${language})`, async ({ page, studio }) => {
    await lockedPath(page, studio);
    await speak(page, language);
    await fromFileMenu(page, action);
    const notice = page.locator('.notice', { hasText: said });
    await expect(notice).toContainText(
      language === 'en' ? 'The path being drawn' : 'Đường nét đang vẽ',
    );
    await expect(anchors(page)).toHaveCount(3);
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await notice.getByRole('button', { name: giveUp }).click();
    await expect(notice).toHaveCount(0);
    await expect(anchors(page)).toHaveCount(0);
    await fromFileMenu(page, action);
    if (action === 'newFile') await expect(page.locator('dialog[open]')).toBeVisible();
    else await expect(page.locator('[data-action=file]')).toHaveAttribute('data-value', action);
  });

test('an open path that keeps the file from being read again says so', async ({ page, studio }) => {
  await penWithCardChosen(page, studio);
  await row(page, 'card').click();
  await page.keyboard.press('1');
  await page.locator('.stage').focus();
  await page.keyboard.press('v');
  await page.keyboard.press('ArrowRight');
  const file = join(studio.folder, 'demo.akdesign');
  writeFileSync(file, `${readFileSync(file, 'utf8')}\n `.replace('"Working"', '"Elsewhere"'));
  await page.keyboard.press('Control+s');
  const reload = page.locator('.notice.bad').getByRole('button', { name: 'Reload' });
  await expect(reload).toBeVisible();
  await page.locator('.stage').focus();
  await page.keyboard.press('p');
  for (const [x, y] of [
    [100, 100],
    [200, 150],
  ] as const)
    await clickAt(page, x, y);
  await row(page, 'board').click();
  await page.keyboard.press('Control+Shift+L');
  await reload.click();
  await expect(page.locator('.notice', { hasText: 'the file was not read again' })).toBeVisible();
  await expect(anchors(page)).toHaveCount(2);
});

test('save as says in its dialog why an open path keeps it back', async ({ page, studio }) => {
  await lockedPath(page, studio);
  // An earlier, unrelated failure.
  studio.disk.fail = true;
  await page.keyboard.press('Control+s');
  await expect(page.locator('.notice.bad')).toContainText('disk full');
  studio.disk.fail = false;
  await fromFileMenu(page, 'saveAs');
  const dialog = page.locator('dialog.ask[open]');
  await dialog.getByRole('textbox').fill('mine');
  await dialog.locator('button[type=submit]').click();
  await expect(dialog.getByRole('alert')).toContainText('nothing was saved under the new name');
  await expect(dialog.getByRole('alert')).not.toContainText('disk full');
  await dialog.getByRole('button', { name: 'Give up the path' }).click();
  await expect(anchors(page)).toHaveCount(0);
  // The button removed itself; focus stays in the dialog, where the name is.
  await expect(dialog.getByRole('textbox')).toBeFocused();
  await dialog.locator('button[type=submit]').click();
  await expect(page.locator('[data-action=file]')).toHaveAttribute('data-value', 'mine.akdesign');
});

/** Hand files to the page the way a drop on the canvas or a paste does. */
async function hand(
  page: Page,
  how: 'drop' | 'paste',
  files: ReadonlyArray<readonly [string, string]>,
): Promise<void> {
  await page.evaluate(
    ({ how, files }) => {
      const data = new DataTransfer();
      for (const [name, base64] of files) {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        data.items.add(new File([bytes], name, { type: 'image/png' }));
      }
      const at = { bubbles: true, cancelable: true };
      document
        .querySelector('main.canvas')
        ?.dispatchEvent(
          how === 'drop'
            ? new DragEvent('drop', { ...at, dataTransfer: data })
            : new ClipboardEvent('paste', { ...at, clipboardData: data }),
        );
    },
    { how, files },
  );
}

for (const how of ['drop', 'paste'] as const)
  test(`every file refused from a ${how} is named, whatever follows`, async ({ page, studio }) => {
    const good = readFileSync(PICTURE).toString('base64');
    const bad = Buffer.from('not a picture').toString('base64');
    await page.setViewportSize({ width: 1440, height: 900 });
    await load(page, studio, [board(600, 420, [])]);
    await hand(page, how, [
      ['one.png', bad],
      ['two.png', bad],
      ['good.png', good],
    ]);
    await expect(page.locator('.stage .world image')).toHaveCount(1);
    await expect(page.locator('.notice')).toHaveCount(1);
    await expect(page.locator('.notice')).toContainText('one.png');
    await expect(page.locator('.notice')).toContainText('two.png');
    await expect(page.locator('.notice')).not.toContainText('good.png');
  });

for (const [axis, field, other, size] of [
  ['height', 'Height', 'width', [200, 0]],
  ['width', 'Width', 'height', [0, 200]],
] as const)
  test(`a group of flat content cannot be given a ${axis}`, async ({ page, studio }) => {
    const [width, height] = size;
    await page.setViewportSize({ width: 1440, height: 900 });
    await load(page, studio, [
      board(600, 420, ['held']),
      { id: 'held', type: 'group', x: 100, y: 100, width, height, children: ['flat'] },
      {
        ...path('flat', width, height, [
          [0, 0],
          [width, height],
        ]),
        strokes: [{ paint: { kind: 'solid', color: '#111111' }, width: 4 }],
      },
    ]);
    await page.keyboard.press('1');
    await row(page, 'held').click();
    await expect(page.getByLabel(field, { exact: true })).toBeDisabled();
    const handle = await page.locator('.stage [data-handle="se"]').boundingBox();
    if (!handle) throw new Error('no handle');
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + 80, handle.y + 90, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.press('Control+s');
    await expect(state(page)).toHaveText('Saved');
    const held = read(studio).nodes.held as Node;
    expect(held[axis]).toBe(0);
    expect(held[other]).toBeGreaterThan(200);
  });

test('the first pen point does not move the page', async ({ page, studio }) => {
  await penWithCardChosen(page, studio);
  const before = await layer(page, 'board').boundingBox();
  await clickAt(page, 100, 100);
  await expect(bar(page)).toBeVisible();
  expect(await layer(page, 'board').boundingBox()).toEqual(before);
});

for (const [language, said] of [
  ['en', 'gone.png was not added: the file could not be read'],
  ['vi', 'Chưa thêm được gone.png: không đọc được tệp'],
] as const)
  test(`a file that cannot be read is named and the others are added (${language})`, async ({
    page,
    studio,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      const whole = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = function () {
        return this.name === 'gone.png'
          ? Promise.reject(new DOMException('gone', 'NotReadableError'))
          : whole.call(this);
      };
    });
    await load(page, studio, [board(600, 420, [])]);
    await speak(page, language);
    await page.locator('.stage').evaluate(
      (stage, data) => {
        const held = new DataTransfer();
        for (const name of ['gone.png', 'dot.png'])
          held.items.add(new File([new Uint8Array(data)], name, { type: 'image/png' }));
        const box = stage.getBoundingClientRect();
        stage.dispatchEvent(
          new DragEvent('drop', {
            bubbles: true,
            cancelable: true,
            clientX: box.x + 200,
            clientY: box.y + 200,
            dataTransfer: held,
          }),
        );
      },
      [...readFileSync(PICTURE)],
    );
    await expect(page.locator('.notice')).toContainText(said);
    await expect(page.locator('.stage .world image')).toHaveCount(1);
    await page
      .locator('.notice')
      .getByRole('button', { name: language === 'en' ? 'Close' : 'Đóng' })
      .click();

    // Replacing with a file that cannot be read keeps the picture and says so.
    await inGraphics(page);
    const chooser = page.waitForEvent('filechooser');
    await page
      .getByRole('button', { name: language === 'en' ? 'Replace picture…' : 'Đổi ảnh…' })
      .click();
    await (await chooser).setFiles({
      name: 'gone.png',
      mimeType: 'image/png',
      buffer: readFileSync(PICTURE),
    });
    await expect(page.locator('.notice')).toContainText(said);
  });

test('a path flat on one axis keeps it when resized', async ({ page, studio }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await load(page, studio, [
    board(600, 420, ['flat']),
    {
      ...path('flat', 200, 0, [
        [0, 0],
        [200, 0],
      ]),
      x: 100,
      y: 200,
      strokes: [{ paint: { kind: 'solid', color: '#111111' }, width: 4 }],
    },
  ]);
  await page.keyboard.press('1');
  await row(page, 'board').click();
  await page.keyboard.press('ArrowRight');
  await row(page, 'flat').click();
  await expect(page.getByLabel('Height', { exact: true })).toBeDisabled();
  const handle = await page.locator('.stage [data-handle="se"]').boundingBox();
  if (!handle) throw new Error('no handle');
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + 80, handle.y + 90, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  const flat = read(studio).nodes.flat as Node;
  expect(flat.height).toBe(0);
  expect(flat.width).toBeGreaterThan(200);
});

const styled: Node = {
  ...card,
  fills: [
    {
      kind: 'radial',
      stops: [
        { at: 0, color: '#3b82f6' },
        { at: 0.5, color: '#ffffff' },
        { at: 1, color: '#111111' },
      ],
    },
  ],
  strokes: [{ paint: { kind: 'solid', color: '#111111' }, width: 2 }],
};

for (const language of ['en', 'vi'] as const)
  test(`every control is named with the words it shows (${language})`, async ({ page, studio }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await load(page, studio, [board(600, 420, ['card']), styled]);
    await speak(page, language);
    await row(page, 'board').click();
    await page.keyboard.press('ArrowRight');
    await row(page, 'card').click();
    const wrong = await page.locator('.inspector').evaluate((panel) =>
      [...panel.querySelectorAll(':is(input, select, textarea, button)[aria-label]')].flatMap(
        (control) => {
          const wrapper = control.closest('label');
          const shown = (wrapper?.querySelector('span') ?? control).textContent?.trim() ?? '';
          const name = control.getAttribute('aria-label') ?? '';
          // Single letters and signs are not words a person would say.
          return shown.length > 2 && !name.toLowerCase().includes(shown.toLowerCase())
            ? [`${shown} / ${name}`]
            : [];
        },
      ),
    );
    expect(wrong).toEqual([]);
    expect(await page.locator('.inspector').innerText()).not.toContain('Độ mờ');
  });

test('the mode bar is named and says its hint', async ({ page, studio }) => {
  await penWithCardChosen(page, studio);
  await clickAt(page, 100, 100);
  await expect(bar(page)).toHaveAccessibleName('Drawing and editing controls');
  const hint = (await bar(page).locator('p').textContent()) ?? '';
  await expect(page.locator('[role=status].sr', { hasText: hint }).first()).toBeAttached();
});

test('the import report can be reached and read with the keyboard', async ({ page, studio }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await load(page, studio, [board(600, 420, [])]);
  await inGraphics(page);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Picture or SVG…' }).click();
  await (await chooser).setFiles({
    name: 'odd.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><script>x()</script><rect width="40" height="40" filter="url(#f)"/></svg>',
    ),
  });
  const list = page.getByRole('dialog').locator('.happened');
  await expect(list).toHaveAccessibleName(/.+/u);
  await list.focus();
  await expect(list).toBeFocused();
});

test.describe('by touch on a phone', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('the Graphics toolbar takes at most two rows at 320', async ({ page, studio }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.addInitScript(() => localStorage.setItem('ak-canvas-workspace', 'graphics'));
    await studio.open(page);
    for (const language of ['en', 'vi']) {
      await page.locator('[data-action="language"]').click();
      await page.locator(`.menu [data-action="${language}"]`).click();
      const tops = await page
        .locator('.toolbar button:visible')
        .evaluateAll((all) =>
          all.map((b) => Math.round(b.getBoundingClientRect().y / 10)).sort((a, b) => a - b),
        );
      const lines = tops.filter((y, i) => i === 0 || y - (tops[i - 1] as number) > 1).length;
      expect(lines, language).toBeLessThanOrEqual(2);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    }
  });
});
