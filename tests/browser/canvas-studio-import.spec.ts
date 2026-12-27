/** Pictures and SVG files placed in a design, and what a path does when its box changes. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';
import { field, layer, row, type Studio, state, test } from './canvas-studio-support.js';

const PICTURE = fileURLToPath(
  new URL('../../fixtures/canvas/image/quadrants.png', import.meta.url),
);
const saved = async (page: Page, studio: Studio) => {
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  return JSON.parse(readFileSync(join(studio.folder, 'demo.akdesign'), 'utf8'));
};

const add = async (
  page: Page,
  file: string | { name: string; mimeType: string; buffer: Buffer },
) => {
  const chooser = page.waitForEvent('filechooser');
  await page.locator('[data-action=place]').click();
  await (await chooser).setFiles(file);
};

const svg = (text: string) => ({
  name: 'drawing.svg',
  mimeType: 'image/svg+xml',
  buffer: Buffer.from(text),
});

test.beforeEach(async ({ page, studio }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await studio.open(page);
});

test('a path is drawn, picked on its paint and scaled with its box', async ({ page, studio }) => {
  const file = join(studio.folder, 'demo.akdesign');
  const before = JSON.parse(readFileSync(file, 'utf8'));
  before.nodes.tri = {
    id: 'tri',
    type: 'path',
    x: 250,
    y: 380,
    width: 100,
    height: 100,
    subpaths: [
      {
        closed: true,
        points: [
          { x: 0, y: 100 },
          { x: 50, y: 0 },
          { x: 100, y: 100 },
        ],
      },
    ],
    fills: [{ kind: 'solid', color: '#c2410c' }],
    strokes: [{ paint: { kind: 'solid', color: '#111111' }, width: 4, join: 'round' }],
  };
  before.nodes.screen.children.push('tri');
  writeFileSync(file, JSON.stringify(before));
  await page.reload();

  await expect(layer(page, 'tri').locator('path[stroke-linejoin="round"]')).toHaveCount(1);
  const box = await layer(page, 'tri').boundingBox();
  if (!box) throw new Error('not drawn');
  // The empty corner above the triangle's side is not the triangle.
  await page.mouse.click(box.x + box.width * 0.08, box.y + box.height * 0.1);
  await expect(row(page, 'tri')).not.toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.6);
  await expect(row(page, 'tri')).toHaveAttribute('aria-selected', 'true');

  await field(page, 'Width').fill('200');
  await field(page, 'Width').press('Enter');
  const { tri } = (await saved(page, studio)).nodes;
  expect(tri.width).toBe(200);
  expect(tri.subpaths[0].points.map((p: { x: number }) => p.x)).toEqual([0, 100, 200]);
});

test('a picture is placed within the view and stored once', async ({ page, studio }) => {
  await add(page, PICTURE);
  await expect(page.locator('.stage .world image')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await add(page, PICTURE);
  await expect(page.locator('.stage .world image')).toHaveCount(2);
  const doc = await saved(page, studio);
  const images = Object.values<{ type: string }>(doc.nodes).filter((n) => n.type === 'image');
  expect(images).toHaveLength(2);
  expect(Object.keys(doc.assets)).toHaveLength(1);
});

test('a file that cannot be used is refused and nothing changes', async ({ page }) => {
  await add(page, svg('<svg xmlns="http://www.w3.org/2000/svg"/>'));
  await expect(page.locator('.notices')).toContainText('nothing in it can be drawn');
  await add(page, svg('<svg xmlns="http://www.w3.org/2000/svg"><style>@media x{}</style></svg>'));
  await expect(page.locator('.notices')).toContainText('@ rules (such as @import)');
  await add(page, { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not a png') });
  await expect(page.locator('.notices')).toContainText('broken.png was not added');
  await expect(page.locator('.stage .world image')).toHaveCount(0);
});

test('what a file holds but nothing draws is named', async ({ page, studio }) => {
  const file = join(studio.folder, 'demo.akdesign');
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  doc.nodes.title.blur = { radius: 4 };
  writeFileSync(file, JSON.stringify(doc));
  await page.reload();
  await expect(page.locator('.not-drawn')).toContainText('blur');
});

test('an SVG arrives as editable layers and the report says what changed', async ({
  page,
  studio,
}) => {
  const png = readFileSync(PICTURE).toString('base64');
  await add(
    page,
    svg(
      `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect id="box" width="40" height="40" fill="#112233" mask="url(#m)"/><text x="1" y="10">hi</text><image href="data:image/png;base64,${png}" x="60" width="40" height="40" aria-label="Four squares"/></svg>`,
    ),
  );
  const dialog = page.locator('dialog.report');
  const happened = dialog.locator('.happened');
  await expect(happened).toContainText('1 piece of text was left out');
  await expect(happened).toContainText('1 effect was left out, so the layer is drawn without it');
  await expect(happened).not.toContainText('svg/');
  await expect(dialog.locator('details code').first()).toBeHidden();
  await dialog.locator('summary').click();
  await expect(dialog.locator('details')).toContainText('svg/');
  await expect(dialog.locator('.described')).toContainText('Four squares');
  await dialog.getByRole('button', { name: 'Close' }).click();
  const doc = await saved(page, studio);
  const types = Object.values<{ type: string }>(doc.nodes).map((n) => n.type);
  expect(types).toEqual(expect.arrayContaining(['shape', 'image']));
  await page.keyboard.press('Control+z');
  await expect(page.locator('.stage .world image')).toHaveCount(0);
});

/** Makes the next file slow to read, as one on a cloud drive can be. */
const slowReads = (page: Page) =>
  page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      await new Promise((go) => setTimeout(go, 2500));
      return read.call(this);
    };
  });

test('a picture that is still being read does not land in another design', async ({
  page,
  studio,
}) => {
  const other = join(studio.folder, 'other.akdesign');
  writeFileSync(other, readFileSync(join(studio.folder, 'demo.akdesign')));
  await page.reload();
  const before = readFileSync(other, 'utf8');
  await slowReads(page);
  await add(page, PICTURE);
  await page.locator('[data-action=file]').click();
  await page.locator('.menu:visible').getByText('other.akdesign').click();
  await expect(page.locator('.notices')).toContainText('quadrants.png was not added', {
    timeout: 15_000,
  });
  await expect(page.locator('.stage .world image')).toHaveCount(0);
  await expect(state(page)).toHaveText('Saved');
  expect(readFileSync(other, 'utf8')).toBe(before);
});

test('deleting a picture takes its bytes out of the file, and undo brings both back', async ({
  page,
  studio,
}) => {
  await add(page, PICTURE);
  await expect(page.locator('.stage .world image')).toHaveCount(1);
  await page.locator('.stage').focus();
  await page.keyboard.press('Delete');
  await expect(page.locator('.stage .world image')).toHaveCount(0);
  expect(Object.keys((await saved(page, studio)).assets ?? {})).toEqual([]);
  await page.keyboard.press('Control+z');
  await expect(page.locator('.stage .world image')).toHaveCount(1);
  expect(Object.keys((await saved(page, studio)).assets)).toHaveLength(1);
});

test('a file dropped or pasted onto the canvas is added', async ({ page }) => {
  const bytes = [...readFileSync(PICTURE)];
  for (const kind of ['drop', 'paste'])
    await page.locator('.stage').evaluate(
      (stage, { data, type }) => {
        const held = new DataTransfer();
        held.items.add(new File([new Uint8Array(data)], 'dot.png', { type: 'image/png' }));
        const box = stage.getBoundingClientRect();
        const at = { clientX: box.x + 200, clientY: box.y + 200 };
        const init = { bubbles: true, cancelable: true };
        stage.dispatchEvent(
          type === 'drop'
            ? new DragEvent('drop', { ...init, ...at, dataTransfer: held })
            : new ClipboardEvent('paste', { ...init, clipboardData: held }),
        );
      },
      { data: bytes, type: kind },
    );
  await expect(page.locator('.stage .world image')).toHaveCount(2);
});

const SHAPE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><rect width="60" height="40"/></svg>';

/** The container a saved node sits in; none at the top of the design. */
const holderOf = (doc: { nodes: Record<string, { children?: string[] }> }, id: string) =>
  Object.keys(doc.nodes).find((key) => doc.nodes[key]?.children?.includes(id));
const added = (doc: { nodes: Record<string, { type: string; name?: string }> }, name: string) => {
  const found = Object.keys(doc.nodes).find((key) => doc.nodes[key]?.name === name);
  if (!found) throw new Error(`${name} was not added`);
  return found;
};

/** Drop several files on the canvas at once. */
const drop = (page: Page, files: Array<{ name: string; type: string; base64: string }>) =>
  page.locator('main.canvas').evaluate((canvas, files) => {
    const data = new DataTransfer();
    for (const { name, type, base64 } of files) {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      data.items.add(new File([bytes], name, { type }));
    }
    // Over the screen, where what lands in it can be pressed.
    const box = (
      canvas.querySelector('.world [data-key="screen"]') ?? canvas
    ).getBoundingClientRect();
    canvas.dispatchEvent(
      new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        clientX: box.x + box.width / 2,
        clientY: box.y + box.height / 2,
        dataTransfer: data,
      }),
    );
  }, files);

const dropped = (name: string, type: string, bytes: Buffer | string) => ({
  name,
  type,
  base64: Buffer.from(bytes).toString('base64'),
});

for (const how of ['in one action', 'one after another'] as const)
  test(`a picture added after a drawing does not go inside it (${how})`, async ({
    page,
    studio,
  }) => {
    await row(page, 'screen').click();
    const drawing = dropped('drawing.svg', 'image/svg+xml', SHAPE);
    const photo = dropped('photo.png', 'image/png', readFileSync(PICTURE));
    if (how === 'in one action') await drop(page, [drawing, photo]);
    else {
      await drop(page, [drawing]);
      await expect(page.locator('.tree [aria-selected="true"]')).toContainText('drawing');
      await drop(page, [photo]);
    }
    await expect(page.locator('.stage .world image')).toHaveCount(1);
    const doc = await saved(page, studio);
    expect(holderOf(doc, added(doc, 'drawing'))).toBe('screen');
    expect(holderOf(doc, added(doc, 'photo'))).toBe('screen');
  });

for (const where of ['the layers panel', 'the canvas'] as const)
  test(`a drawing picked in ${where} takes the next picture`, async ({ page, studio }) => {
    await row(page, 'screen').click();
    await drop(page, [dropped('drawing.svg', 'image/svg+xml', SHAPE)]);
    const chosen = page.locator('.tree [aria-selected="true"]');
    await expect(chosen).toContainText('drawing');
    const group = (await chosen.getAttribute('data-id')) as string;
    if (where === 'the layers panel') await chosen.click();
    else {
      const box = await layer(page, group).boundingBox();
      if (!box) throw new Error('not drawn');
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    }
    await drop(page, [dropped('photo.png', 'image/png', readFileSync(PICTURE))]);
    await expect(page.locator('.stage .world image')).toHaveCount(1);
    const doc = await saved(page, studio);
    expect(holderOf(doc, added(doc, 'photo'))).toBe(group);
  });

test('files refused beside a drawing are listed with what the import changed', async ({ page }) => {
  await drop(page, [
    dropped('broken.png', 'image/png', 'not a picture'),
    dropped(
      'scripted.svg',
      'image/svg+xml',
      SHAPE.replace('<rect', '<script>alert(1)</script><rect'),
    ),
  ]);
  const report = page.locator('dialog.report');
  await expect(report).toContainText('broken.png was not added');
  await report.getByRole('button', { name: 'Close' }).click();
  await expect(report).toHaveCount(0);
});

test('a list of refused files stays until it is closed', async ({ page }) => {
  await drop(page, [dropped('broken.png', 'image/png', 'not a picture')]);
  const notice = page.locator('.notice', { hasText: 'broken.png' });
  await expect(notice).toBeVisible();
  // Longer than a passing message stays.
  await page.waitForTimeout(5_500);
  await expect(notice).toBeVisible();
  await notice.getByRole('button', { name: 'Close' }).click();
  await expect(notice).toHaveCount(0);
});

test('a layer added from the menu right after a drawing goes beside it', async ({
  page,
  studio,
}) => {
  await row(page, 'screen').click();
  await drop(page, [dropped('drawing.svg', 'image/svg+xml', SHAPE)]);
  const chosen = page.locator('.tree [aria-selected="true"]');
  await expect(chosen).toContainText('drawing');
  const group = (await chosen.getAttribute('data-id')) as string;
  const add = async (name: string) => {
    await page.locator('[data-action="add"]').click();
    await page.getByRole('menuitem', { name, exact: true }).click();
    await expect(chosen).not.toHaveAttribute('data-id', group);
    return (await chosen.getAttribute('data-id')) as string;
  };
  const beside = await add('Rectangle');
  // A group the person picked still takes what is added.
  await page.locator(`.tree [data-id="${group}"]`).click();
  const inside = await add('Rectangle');
  const doc = await saved(page, studio);
  expect(holderOf(doc, beside)).toBe('screen');
  expect(holderOf(doc, inside)).toBe(group);
});

for (const [width, height] of [
  [390, 844],
  [320, 568],
] as const)
  test(`a long list of refused files stays on the canvas at ${width} by ${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await drop(
      page,
      Array.from({ length: 60 }, (_, at) =>
        dropped(`a-picture-with-a-rather-long-file-name-number-${at}.png`, 'image/png', 'no'),
      ),
    );
    const notice = page.locator('.notice', { hasText: 'number-59.png' });
    await expect(notice).toBeVisible();
    const canvas = await page.locator('main.canvas').boundingBox();
    const box = await notice.boundingBox();
    const close = notice.getByRole('button', { name: 'Close' });
    const button = await close.boundingBox();
    if (!canvas || !box || !button) throw new Error('not drawn');
    expect(box.y).toBeGreaterThanOrEqual(canvas.y);
    expect(button.y + button.height).toBeLessThanOrEqual(canvas.y + canvas.height);
    const list = notice.getByRole('region');
    await list.focus();
    await page.keyboard.press('PageDown');
    await expect.poll(() => list.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  });

test('focus stays on Close while the list of refused files is rebuilt', async ({ page }) => {
  await drop(page, [dropped('broken.png', 'image/png', 'not a picture')]);
  const notice = page.locator('.notice', { hasText: 'broken.png' });
  const close = notice.getByRole('button', { name: 'Close' });
  await close.focus();
  await drop(page, [dropped('other.png', 'image/png', 'not a picture')]);
  await expect(notice).toContainText('other.png');
  await expect(close).toBeFocused();
  // Closing it leaves focus on the canvas, not nowhere.
  await page.keyboard.press('Enter');
  await expect(notice).toHaveCount(0);
  await expect(page.locator('.stage')).toBeFocused();
});

test('the list of refused files keeps its place when the notices are rebuilt', async ({ page }) => {
  const long = (at: number) =>
    dropped(`a-picture-with-a-rather-long-file-name-number-${at}.png`, 'image/png', 'no');
  // Wrapping depends on the system font. With 40 names the list can have only
  // 51 px of scroll range, so Chromium clamps the initial scroll before the drop.
  await drop(
    page,
    Array.from({ length: 60 }, (_, at) => long(at)),
  );
  const list = page.locator('.notice .list');
  await expect(list).toContainText('number-59.png');
  expect(await list.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeGreaterThan(60);
  await list.evaluate((node) => {
    node.scrollTop = 60;
  });
  expect(await list.evaluate((node) => node.scrollTop)).toBe(60);
  await drop(page, [dropped('one-more.png', 'image/png', 'no')]);
  await expect(list).toContainText('one-more.png');
  expect(await list.evaluate((node) => node.scrollTop)).toBe(60);
});
