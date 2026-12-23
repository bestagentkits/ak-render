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
