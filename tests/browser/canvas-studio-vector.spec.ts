/** Shapes, paths, paint and pictures: drawn and edited with a real pointer and keyboard. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';
import { resolveScene, sceneToSvg } from '../../src/canvas/render/index.js';
import { createFontRegistry } from '../../src/canvas/text/fonts.js';
import { field, layer, ready, row, type Studio, state, test } from './canvas-studio-support.js';

const PNG = fileURLToPath(new URL('../../fixtures/canvas/image/quadrants.png', import.meta.url));

type Node = Record<string, unknown> & { id: string; children?: string[] };

const shape = (id: string, x: number, y: number, width: number, height: number, more = {}) => ({
  id,
  type: 'shape',
  shape: 'rectangle',
  x,
  y,
  width,
  height,
  fills: [{ kind: 'solid', color: '#3b82f6' }],
  ...more,
});
const holder = (
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  children: string[],
  more = {},
): Node => ({
  id,
  type: id === 'board' ? 'artboard' : 'frame',
  x,
  y,
  width,
  height,
  children,
  fills: [{ kind: 'solid', color: '#ffffff' }],
  ...more,
});
/** A triangle whose points are in its own box. */
const triangle = (id: string, x: number, y: number) => ({
  id,
  type: 'path',
  x,
  y,
  width: 120,
  height: 90,
  subpaths: [
    {
      closed: true,
      points: [
        { x: 0, y: 90, kind: 'corner' },
        { x: 60, y: 0, kind: 'corner' },
        { x: 120, y: 90, kind: 'corner' },
      ],
    },
  ],
  fills: [{ kind: 'solid', color: '#f59e0b' }],
});

const BOARD = [holder('board', 0, 0, 600, 420, [])];

async function load(page: Page, studio: Studio, nodes: Node[] = BOARD): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  const held = new Set(nodes.flatMap((node) => node.children ?? []));
  writeFileSync(
    join(studio.folder, 'demo.akdesign'),
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'vector',
      name: 'Vector',
      children: nodes.filter((node) => !held.has(node.id)).map((node) => node.id),
      nodes: Object.fromEntries(nodes.map((node) => [node.id, node])),
    }),
  );
  await studio.open(page);
  await page.locator('[data-action="workspace"]').click();
  await page.getByRole('menuitemradio', { name: 'Graphics' }).click();
  await page.locator('.stage').focus();
  await page.keyboard.press('1');
}

/** Select a layer in the tree, opening the rows that hold it. */
async function pickLayer(page: Page, ...ids: string[]): Promise<void> {
  for (const id of ids.slice(0, -1)) {
    await row(page, id).click();
    await page.keyboard.press('ArrowRight');
  }
  await row(page, ids.at(-1) as string).click();
}

const read = (studio: Studio) =>
  JSON.parse(readFileSync(join(studio.folder, 'demo.akdesign'), 'utf8'));
const saved = async (page: Page, studio: Studio) => {
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  return read(studio);
};
/** The one layer of a type, as saved. */
const only = (design: { nodes: Record<string, Node & { type: string }> }, type: string) => {
  const found = Object.values(design.nodes).filter((node) => node.type === type);
  expect(found).toHaveLength(1);
  return found[0] as Node;
};

const centre = async (page: Page, selector: string) => {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`not shown: ${selector}`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
/** Where a point of the board's own space is on screen. */
const onBoard = async (page: Page, x: number, y: number) => {
  const box = await layer(page, 'board').boundingBox();
  if (!box) throw new Error('no board');
  return { x: box.x + (box.width / 600) * x, y: box.y + (box.height / 420) * y };
};

async function drag(page: Page, from: { x: number; y: number }, dx: number, dy: number) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 5 });
  await page.mouse.up();
}

async function zoomTo(page: Page, zoom: number) {
  const at = await onBoard(page, 300, 210);
  await page
    .locator('.stage')
    .evaluate(
      (stage, wheel) =>
        stage.dispatchEvent(new WheelEvent('wheel', { ...wheel, ctrlKey: true, cancelable: true })),
      { clientX: at.x, clientY: at.y, deltaY: -200 * Math.log(zoom) },
    );
  await expect(page.locator('.zoom')).toHaveText(`${zoom * 100}%`);
}

const tool = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

test('each shape is drawn by dragging, as one step', async ({ page, studio }) => {
  await load(page, studio);
  for (const [name, kind] of [
    ['Draw a rectangle', 'rectangle'],
    ['Draw an ellipse', 'ellipse'],
    ['Draw a line', 'line'],
    ['Draw a polygon', 'polygon'],
    ['Draw a star', 'star'],
  ] as const) {
    await tool(page, name).click();
    await drag(page, await onBoard(page, 100, 80), 140, 90);
    const node = only(await saved(page, studio), 'shape');
    expect(node).toMatchObject({ shape: kind, x: 100, y: 80, width: 140, height: 90 });
    await page.keyboard.press('Control+z');
    expect(Object.keys((await saved(page, studio)).nodes)).toEqual(['board']);
  }
});

for (const zoom of [0.25, 4]) {
  test(`a rectangle drawn at zoom ${zoom} is that much smaller or larger`, async ({
    page,
    studio,
  }) => {
    await load(page, studio);
    await zoomTo(page, zoom);
    await page.keyboard.press('r');
    await drag(page, await onBoard(page, 300, 210), 80, 40);
    const node = only(await saved(page, studio), 'shape');
    expect(node).toMatchObject({ width: 80 / zoom, height: 40 / zoom });
  });
}

test('a shape is placed with the keyboard alone', async ({ page, studio }) => {
  await load(page, studio);
  await page.keyboard.press('o');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Enter');
  const node = only(await saved(page, studio), 'shape');
  expect(node).toMatchObject({ shape: 'ellipse', width: 100, height: 100 });
});

test('the pen draws corners and curves and closes on the first point', async ({ page, studio }) => {
  await load(page, studio);
  await page.keyboard.press('p');
  const click = async (x: number, y: number) => {
    const at = await onBoard(page, x, y);
    await page.mouse.click(at.x, at.y);
  };
  await click(100, 300);
  await drag(page, await onBoard(page, 200, 100), 40, 0);
  await click(300, 300);
  await click(100, 300);
  const path = only(await saved(page, studio), 'path') as unknown as {
    x: number;
    y: number;
    subpaths: Array<{ closed: boolean; points: Array<Record<string, unknown>> }>;
  };
  expect(path.subpaths).toHaveLength(1);
  expect(path.subpaths[0]?.closed).toBe(true);
  expect(path.subpaths[0]?.points.map((p) => p.kind ?? 'corner')).toEqual([
    'corner',
    'symmetric',
    'corner',
  ]);
  await page.keyboard.press('Control+z');
  expect(Object.keys((await saved(page, studio)).nodes)).toEqual(['board']);
});

test('the pen ends a path on a double click or with the keyboard', async ({ page, studio }) => {
  await load(page, studio);
  await page.keyboard.press('p');
  const from = await onBoard(page, 100, 100);
  await page.mouse.click(from.x, from.y);
  await page.mouse.dblclick(from.x + 120, from.y + 60);
  const first = only(await saved(page, studio), 'path') as unknown as {
    subpaths: Array<{ closed: boolean; points: unknown[] }>;
  };
  expect(first.subpaths[0]).toMatchObject({ closed: false });
  expect(first.subpaths[0]?.points).toHaveLength(2);
  await expect(page.locator('.stage .anchor')).toHaveCount(0);
  await page.keyboard.press('Control+z');

  await page.locator('.stage').focus();
  await page.keyboard.press('p');
  await page.keyboard.press('Enter');
  for (let i = 0; i < 5; i += 1) await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Enter');
  for (let i = 0; i < 5; i += 1) await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Enter');
  await page.keyboard.press('c');
  const second = only(await saved(page, studio), 'path') as unknown as {
    width: number;
    height: number;
    subpaths: Array<{ closed: boolean; points: unknown[] }>;
  };
  expect(second.subpaths[0]).toMatchObject({ closed: true });
  expect(second).toMatchObject({ width: 50, height: 50 });
});

test('points and handles are edited inside a turned frame, and survive a reload', async ({
  page,
  studio,
}) => {
  await load(page, studio, [
    holder('board', 0, 0, 600, 420, ['turned']),
    holder('turned', 150, 100, 300, 220, ['tri'], { rotation: 30 }),
    triangle('tri', 80, 60),
  ]);
  await pickLayer(page, 'board', 'turned', 'tri');
  await page.getByRole('button', { name: 'Edit points' }).click();
  await expect(page.locator('.stage .anchor')).toHaveCount(3);
  await expect(page.locator('.stage [data-handle]')).toHaveCount(0);

  const apex = await centre(page, '.stage [data-anchor="0:1"]');
  await drag(page, apex, 30, -20);
  const moved = await centre(page, '.stage [data-anchor="0:1"]');
  expect(moved.x - apex.x).toBeCloseTo(30, 0);
  expect(moved.y - apex.y).toBeCloseTo(-20, 0);
  await page.keyboard.press('Control+z');
  expect((await saved(page, studio)).nodes.tri.subpaths[0].points[1]).toMatchObject({
    x: 60,
    y: 0,
  });

  // A double click makes the corner a curve, whose handle then drags.
  const at = await centre(page, '.stage [data-anchor="0:1"]');
  await page.mouse.dblclick(at.x, at.y);
  await expect(page.locator('.stage [data-path-handle]')).toHaveCount(2);
  const out = await centre(page, '.stage [data-path-handle="out"]');
  await drag(page, out, 0, 25);
  const after = await centre(page, '.stage [data-path-handle="out"]');
  expect(after.y - out.y).toBeCloseTo(25, 0);

  // A press on a segment adds a point there; Delete takes it out again.
  const a = await centre(page, '.stage [data-anchor="0:0"]');
  const c = await centre(page, '.stage [data-anchor="0:2"]');
  await page.mouse.click((a.x + c.x) / 2, (a.y + c.y) / 2);
  await expect(page.locator('.stage .anchor')).toHaveCount(4);
  await page.keyboard.press('Delete');
  await expect(page.locator('.stage .anchor')).toHaveCount(3);

  // The keyboard picks a point and moves it; a held arrow is one step.
  await page.locator('.stage').focus();
  // The second point: moving an outermost one would move the box instead of its number.
  await page.keyboard.press('.');
  await page.keyboard.press('.');
  const before = await field(page, 'Point X').inputValue();
  await page.keyboard.down('ArrowRight');
  await page.keyboard.down('ArrowRight');
  await page.keyboard.up('ArrowRight');
  await expect(field(page, 'Point X')).not.toHaveValue(before);
  await page.keyboard.press('Control+z');
  await expect(field(page, 'Point X')).toHaveValue(before);

  const stored = (await saved(page, studio)).nodes.tri;
  await page.reload();
  await ready(page);
  expect((await saved(page, studio)).nodes.tri).toEqual(stored);
  await page.keyboard.press('Escape');
});

for (const zoom of [0.25, 4]) {
  test(`a point follows the pointer at zoom ${zoom} inside an auto layout`, async ({
    page,
    studio,
  }) => {
    await load(page, studio, [
      holder('board', 0, 0, 600, 420, ['column']),
      holder('column', 200, 120, 200, 200, ['tri'], {
        layout: { mode: 'column', gap: 10, padding: 20 },
      }),
      triangle('tri', 0, 0),
    ]);
    await zoomTo(page, zoom);
    await pickLayer(page, 'board', 'column', 'tri');
    await page.getByRole('button', { name: 'Edit points' }).click();
    const apex = await centre(page, '.stage [data-anchor="0:1"]');
    await drag(page, apex, 20, 40);
    const moved = await centre(page, '.stage [data-anchor="0:1"]');
    const stored = (await saved(page, studio)).nodes.tri;
    // The layout places the box again after the points change.
    expect(stored.subpaths[0].points[1].y).toBeGreaterThanOrEqual(0);
    expect(moved.x - apex.x).toBeCloseTo(20, 0);
    await page.keyboard.press('Control+z');
    expect((await saved(page, studio)).nodes.tri.subpaths).toEqual(triangle('t', 0, 0).subpaths);
  });
}

test('a shape becomes a path, and a shape can be drawn into an auto layout', async ({
  page,
  studio,
}) => {
  await load(page, studio, [
    holder('board', 0, 0, 600, 420, ['column']),
    holder('column', 100, 60, 300, 300, ['card'], {
      layout: { mode: 'column', gap: 10, padding: 20 },
    }),
    shape('card', 0, 0, 100, 50),
  ]);
  await pickLayer(page, 'board', 'column', 'card');
  await page.getByRole('button', { name: 'Convert to path' }).click();
  const converted = (await saved(page, studio)).nodes.card;
  expect(converted.type).toBe('path');
  expect(converted.subpaths[0].points).toHaveLength(4);
  await page.keyboard.press('Control+z');
  expect((await saved(page, studio)).nodes.card.type).toBe('shape');

  await page.locator('.stage').focus();
  await page.keyboard.press('r');
  await drag(page, await onBoard(page, 150, 200), 60, 40);
  const design = await saved(page, studio);
  expect(design.nodes.column.children).toHaveLength(2);
});

test('fills, gradients, strokes and shadows are set from the panel', async ({ page, studio }) => {
  await load(page, studio, [
    holder('board', 0, 0, 600, 420, ['card']),
    shape('card', 100, 100, 200, 120),
  ]);
  await row(page, 'card').click();
  const card = async () => (await saved(page, studio)).nodes.card;
  await field(page, 'Fill type').selectOption('linear');
  expect((await card()).fills[0]).toMatchObject({ kind: 'linear' });
  await page.getByRole('button', { name: 'Add a colour to the fill' }).click();
  expect((await card()).fills[0].stops).toHaveLength(3);
  await page.getByRole('button', { name: /^add stroke$/iu }).click();
  await field(page, 'Stroke position').selectOption('outside');
  await field(page, 'Line ends').selectOption('round');
  await field(page, 'Corner style').selectOption('bevel');
  const dash = field(page, 'Dashes');
  await dash.fill('8 4');
  await dash.press('Enter');
  expect((await card()).strokes[0]).toMatchObject({
    align: 'outside',
    cap: 'round',
    join: 'bevel',
    dash: [8, 4],
  });
  await page.getByRole('button', { name: /^add shadow$/iu }).click();
  await field(page, 'Shadow type').selectOption('inner');
  expect((await card()).shadows[0]).toMatchObject({ inset: true });
  await page.keyboard.press('Control+z');
  expect((await card()).shadows[0].inset).toBeFalsy();
});

test('a picture is placed, described, cropped and replaced', async ({ page, studio }) => {
  await load(page, studio);
  const choose = async (button: string) => {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: button }).click();
    await (await chooser).setFiles(PNG);
  };
  await choose('Picture or SVG…');
  await expect(page.locator('.stage .world image')).toHaveCount(1);
  const image = async () => only(await saved(page, studio), 'image') as unknown as Node;
  const id = (await image()).id;
  for (const name of ['Width', 'Height']) {
    await field(page, name).fill('200');
    await field(page, name).press('Enter');
  }
  const alt = field(page, 'Description (alt text)');
  await alt.fill('Four squares');
  await alt.press('Enter');
  await field(page, 'Fit').selectOption('contain');
  expect(await image()).toMatchObject({ alt: 'Four squares', fit: 'contain' });
  const width = field(page, 'Crop width %');
  await width.fill('50');
  await width.press('Enter');
  expect((await image()).crop).toMatchObject({ x: 0, width: 0.5 });

  await page.getByRole('button', { name: 'Crop on canvas' }).click();
  const right = await centre(page, '.stage [data-crop="right"]');
  // Half a square picture in a 200 square box is drawn 100 wide: half of that goes.
  await drag(page, right, -50, 0);
  expect((await image()).crop).toMatchObject({ width: 0.25 });
  await page.keyboard.press('Control+z');
  await page.locator('.stage').focus();
  await page.keyboard.press('Shift+ArrowRight');
  expect((await image()).crop).toMatchObject({ x: 0.1, width: 0.5 });
  await page.keyboard.press('Escape');
  await expect(page.locator('.stage [data-crop]')).toHaveCount(0);

  await choose('Replace picture…');
  expect(await image()).toMatchObject({ id, alt: 'Four squares' });
  await page.getByRole('button', { name: 'Show the whole picture' }).click();
  expect((await image()).crop).toBeUndefined();
});

test('the canvas draws what the SVG export draws', async ({ page, studio }) => {
  await load(page, studio, [
    holder('board', 0, 0, 600, 420, ['card', 'tri', 'star', 'turned']),
    shape('card', 40, 40, 200, 120, {
      radius: 24,
      fills: [
        {
          kind: 'linear',
          from: { x: 0, y: 0 },
          to: { x: 1, y: 1 },
          stops: [
            { at: 0, color: '#ef4444' },
            { at: 1, color: '#3b82f6' },
          ],
        },
      ],
      strokes: [
        {
          paint: { kind: 'solid', color: '#111827' },
          width: 6,
          align: 'outside',
          dash: [12, 6],
          cap: 'round',
        },
      ],
      shadows: [{ x: 8, y: 10, blur: 16, color: '#00000066' }],
    }),
    triangle('tri', 320, 60),
    shape('star', 100, 220, 150, 150, { shape: 'star', sides: 6, ratio: 0.55 }),
    holder('turned', 320, 220, 200, 150, ['dot'], { rotation: 20, clip: true }),
    shape('dot', 120, 80, 140, 120, { shape: 'ellipse' }),
  ]);
  await page.keyboard.press('Escape');
  await page.mouse.move(2, 2);
  const box = await layer(page, 'board').boundingBox();
  if (!box) throw new Error('no board');
  const clip = {
    x: Math.ceil(box.x),
    y: Math.ceil(box.y),
    width: Math.floor(box.width) - 2,
    height: Math.floor(box.height) - 2,
  };
  const shown = await page.screenshot({ clip });
  const svg = sceneToSvg(resolveScene(read(studio), createFontRegistry()), { frame: 'board' });
  const other = await page.context().newPage();
  await other.setViewportSize({ width: 1440, height: 900 });
  await other.setContent(
    `<!doctype html><body style="margin:0"><div style="position:absolute;left:${box.x}px;top:${box.y}px;width:${box.width}px;height:${box.height}px;line-height:0">${svg}</div>`,
  );
  const exported = await other.screenshot({ clip });
  const differing = await other.evaluate(
    async (urls) => {
      const [a, b] = await Promise.all(
        urls.map(async (url) => {
          const image = await createImageBitmap(await (await fetch(url)).blob());
          const canvas = new OffscreenCanvas(image.width, image.height);
          const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, image.width, image.height).data;
        }),
      );
      let count = 0;
      for (let i = 0; i < (a?.length ?? 0); i += 4) {
        const far = [0, 1, 2].some((c) => Math.abs((a?.[i + c] ?? 0) - (b?.[i + c] ?? 0)) > 24);
        if (far) count += 1;
      }
      return count / ((a?.length ?? 4) / 4);
    },
    [shown, exported].map((shot) => `data:image/png;base64,${shot.toString('base64')}`),
  );
  await other.close();
  expect(differing).toBeLessThan(0.002);
});

/** A screen step of `x` along and `y` across something turned by `degrees`. */
const along = (degrees: number, x: number, y: number) => {
  const turn = (degrees * Math.PI) / 180;
  return {
    x: x * Math.cos(turn) - y * Math.sin(turn),
    y: x * Math.sin(turn) + y * Math.cos(turn),
  };
};

test('a shape drawn in a turned frame keeps the frame axes', async ({ page, studio }) => {
  await load(page, studio, [
    holder('board', 0, 0, 600, 420, ['turned']),
    holder('turned', 150, 100, 300, 220, [], { rotation: 30 }),
  ]);
  await page.keyboard.press('r');
  const by = along(30, 80, 40);
  await drag(page, await onBoard(page, 300, 210), by.x, by.y);
  const design = await saved(page, studio);
  expect(design.nodes.turned.children).toHaveLength(1);
  const node = design.nodes[design.nodes.turned.children[0]];
  expect(Math.abs(node.width - 80)).toBeLessThanOrEqual(1);
  expect(Math.abs(node.height - 40)).toBeLessThanOrEqual(1);
});

for (const zoom of [0.25, 4]) {
  test(`a picture is cropped at zoom ${zoom} inside a turned auto layout`, async ({
    page,
    studio,
  }) => {
    await load(page, studio);
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Picture or SVG…' }).click();
    await (await chooser).setFiles(PNG);
    // The picture is read before it is added; saving before that keeps nothing.
    await expect(page.locator('.stage .world image')).toHaveCount(1);
    const design = await saved(page, studio);
    const picture = only(design, 'image');
    design.nodes.turned = holder('turned', 200, 110, 200, 200, [picture.id], {
      rotation: 30,
      layout: { mode: 'column', padding: 50 },
    });
    Object.assign(design.nodes[picture.id] as Node, { x: 0, y: 0, width: 100, height: 100 });
    design.nodes.board.children = ['turned'];
    design.children = ['board'];
    writeFileSync(join(studio.folder, 'demo.akdesign'), JSON.stringify(design));
    await page.reload();
    await ready(page);
    await page.locator('.stage').focus();
    await page.keyboard.press('1');
    await zoomTo(page, zoom);
    await pickLayer(page, 'board', 'turned', picture.id);
    await page.getByRole('button', { name: 'Crop on canvas' }).click();
    const image = async () => (await saved(page, studio)).nodes[picture.id];
    const by = along(30, -25 * zoom, 0);
    await drag(page, await centre(page, '.stage [data-crop="right"]'), by.x, by.y);
    expect((await image()).crop.width).toBeCloseTo(0.75, 1);
    await page.keyboard.press('Control+z');
    expect((await image()).crop).toBeUndefined();
  });
}

test('a narrow toolbar stays two rows and offers the shapes from Add', async ({ page, studio }) => {
  await load(page, studio);
  await page.setViewportSize({ width: 390, height: 780 });
  const rows = () =>
    page.locator('.toolbar button:visible').evaluateAll((buttons) => {
      const tops = buttons.map((b) => Math.round(b.getBoundingClientRect().top / 20));
      return new Set(tops).size;
    });
  expect(await rows()).toBeLessThanOrEqual(2);
  await page.locator('[data-action="add"]').click();
  await page.getByRole('menuitem', { name: 'Draw a star' }).click();
  await expect(tool(page, 'Draw a star')).toHaveAttribute('aria-pressed', 'true');
  await drag(page, await onBoard(page, 100, 80), 60, 60);
  expect(only(await saved(page, studio), 'shape')).toMatchObject({ shape: 'star' });
});

/** A second design beside the open one, with the same board in it. */
function beside(studio: Studio): () => string {
  const file = join(studio.folder, 'other.akdesign');
  const text = JSON.stringify({ ...read(studio), id: 'other', name: 'Other' });
  writeFileSync(file, text);
  return () => readFileSync(file, 'utf8');
}
const openFile = async (page: Page, name: string) => {
  await page.locator('[data-action=file]').click();
  await page.locator('.menu:visible').getByText(name).click();
  await expect(page.locator('[data-action=file]')).toHaveAttribute('data-value', name);
};
const clickAt = async (page: Page, x: number, y: number) => {
  const at = await onBoard(page, x, y);
  await page.mouse.click(at.x, at.y);
};

test('a pen path never follows into another design', async ({ page, studio }) => {
  await load(page, studio);
  const other = beside(studio);
  const before = other();
  await page.reload();
  await ready(page);
  await page.keyboard.press('1');
  await page.keyboard.press('p');
  for (const [x, y] of [
    [100, 100],
    [200, 150],
    [120, 220],
  ] as const)
    await clickAt(page, x, y);
  await openFile(page, 'other.akdesign');
  await expect(page.locator('.stage .anchor')).toHaveCount(0);
  await expect(page.locator('.stage .draft')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+s');
  expect(other()).toBe(before);
  await openFile(page, 'demo.akdesign');
  // What was drawn is kept as unsaved work of the first design, and offered back.
  await page.getByRole('button', { name: 'Restore' }).click();
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  expect(Object.values<{ type: string }>(read(studio).nodes).map((n) => n.type)).toContain('path');
});

test('undo and delete take back pen points, and the bar finishes the path', async ({
  page,
  studio,
}) => {
  await load(page, studio, [
    holder('board', 0, 0, 600, 420, ['card']),
    shape('card', 400, 300, 100, 60),
  ]);
  await row(page, 'card').click();
  await page.keyboard.press('p');
  const bar = page.locator('.mode-bar');
  for (const [x, y] of [
    [100, 100],
    [200, 150],
    [120, 220],
    [60, 160],
  ] as const)
    await clickAt(page, x, y);
  const anchors = page.locator('.stage .anchor');
  await expect(anchors).toHaveCount(4);
  await page.keyboard.press('Control+z');
  await expect(anchors).toHaveCount(3);
  await page.keyboard.press('Delete');
  await expect(anchors).toHaveCount(2);
  await expect(bar.getByRole('button', { name: 'Close shape' })).toBeDisabled();
  await page.locator('[data-action=undo]').click();
  await expect(anchors).toHaveCount(1);
  await clickAt(page, 220, 120);
  await bar.getByRole('button', { name: 'Finish' }).click();
  await expect(bar).toBeHidden();
  const design = await saved(page, studio);
  expect(design.nodes.card).toBeDefined();
  expect(only(design, 'path')).toMatchObject({ x: 100, y: 100, width: 120, height: 20 });
});

test('a flat line stays flat, is drawn flat with Shift and moves by its middle', async ({
  page,
  studio,
}) => {
  await load(page, studio);
  await page.keyboard.press('l');
  await page.keyboard.down('Shift');
  await drag(page, await onBoard(page, 100, 100), 200, 6);
  await page.keyboard.up('Shift');
  let line = only(await saved(page, studio), 'shape');
  expect(line).toMatchObject({ shape: 'line', x: 100, y: 100, height: 0 });
  expect(line.width).toBeGreaterThanOrEqual(200);
  await page.locator('.stage').focus();
  await page.keyboard.press('v');
  const width = Number(line.width);
  await drag(page, await onBoard(page, 100 + width / 2, 100), 30, 60);
  line = only(await saved(page, studio), 'shape');
  expect(line).toMatchObject({ x: 130, y: 160, height: 0 });
  expect(line.rotation ?? 0).toBe(0);
});

test('arrows move a point the way they point on a flipped layer', async ({ page, studio }) => {
  await load(page, studio, [
    holder('board', 0, 0, 600, 420, ['tri']),
    { ...triangle('tri', 100, 100), flipX: true },
  ]);
  await pickLayer(page, 'board', 'tri');
  await page.getByRole('button', { name: 'Edit points' }).click();
  await page.locator('.stage').focus();
  await page.keyboard.press('.');
  await page.keyboard.press('.');
  const before = await centre(page, '.stage .anchor.on');
  await page.keyboard.press('Shift+ArrowRight');
  const after = await centre(page, '.stage .anchor.on');
  expect(after.x - before.x).toBeCloseTo(10, 0);
});

test('keys do not edit under a held point, and a cancelled new point picks nothing', async ({
  page,
  studio,
}) => {
  await load(page, studio, [holder('board', 0, 0, 600, 420, ['tri']), triangle('tri', 100, 100)]);
  await pickLayer(page, 'board', 'tri');
  await page.getByRole('button', { name: 'Edit points' }).click();
  const a = await centre(page, '.stage [data-anchor="0:0"]');
  const c = await centre(page, '.stage [data-anchor="0:2"]');
  await page.mouse.move((a.x + c.x) / 2, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + c.x) / 2, a.y + 30, { steps: 3 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.stage .anchor')).toHaveCount(3);
  await expect(page.locator('.stage .anchor.on')).toHaveCount(0);

  await drag(page, await centre(page, '.stage [data-anchor="0:1"]'), 0, -30);
  const moved = (await saved(page, studio)).nodes.tri;
  const right = await centre(page, '.stage [data-anchor="0:2"]');
  await page.mouse.move(right.x, right.y);
  await page.mouse.down();
  await page.keyboard.press('Control+z');
  await page.mouse.up();
  expect((await saved(page, studio)).nodes.tri).toEqual(moved);
});

test('a drawing key in the Design workspace shows its tool', async ({ page, studio }) => {
  await studio.open(page);
  await page.locator('.stage').focus();
  await page.keyboard.press('l');
  await expect(tool(page, 'Draw a line')).toHaveAttribute('aria-pressed', 'true');
});

for (const [fit, dx, dy] of [
  ['cover', 0, 30],
  ['contain', 30, 0],
] as const) {
  test(`a ${fit} picture stays under the pointer while its crop is moved`, async ({
    page,
    studio,
  }) => {
    await load(page, studio);
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Picture or SVG…' }).click();
    await (await chooser).setFiles(PNG);
    await expect(page.locator('.stage .world image')).toHaveCount(1);
    const id = only(await saved(page, studio), 'image').id;
    const set = async (name: string, value: string) => {
      await field(page, name).fill(value);
      await field(page, name).press('Enter');
    };
    await set('Width', '300');
    await set('Height', '100');
    await field(page, 'Fit').selectOption(fit);
    await set('Crop width %', '50');
    await set('Crop height %', '50');
    await set('Crop left %', '25');
    await set('Crop top %', '25');
    await page.getByRole('button', { name: 'Crop on canvas' }).click();
    const picture = page.locator(`.stage .world [data-key="${id}"] image`);
    const was = await picture.boundingBox();
    const box = await layer(page, id).boundingBox();
    if (!was || !box) throw new Error('not drawn');
    await drag(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, dx, dy);
    const now = await picture.boundingBox();
    expect((now?.x ?? 0) - was.x).toBeCloseTo(dx, 0);
    expect((now?.y ?? 0) - was.y).toBeCloseTo(dy, 0);
  });
}

test('on a narrow window point editing and cropping leave the handles clear', async ({
  page,
  studio,
}) => {
  await load(page, studio, [holder('board', 0, 0, 600, 420, ['tri']), triangle('tri', 100, 100)]);
  await pickLayer(page, 'board', 'tri');
  await page.setViewportSize({ width: 390, height: 800 });
  await page.locator('[data-action=showProperties]').click();
  await page.getByRole('button', { name: 'Edit points' }).click();
  await expect(page.locator('.panel.right')).toBeHidden();
  await page.locator('.mode-bar').getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('.stage .anchor')).toHaveCount(0);
  await expect(page.locator('.mode-bar')).toBeHidden();
});

test('a panel action keeps the keyboard in the panel', async ({ page, studio }) => {
  await load(page, studio, [
    holder('board', 0, 0, 600, 420, ['card']),
    shape('card', 100, 100, 200, 120, {
      strokes: [{ paint: { kind: 'solid', color: '#111111' }, width: 4 }],
    }),
  ]);
  await row(page, 'card').click();
  const inside = () =>
    page.evaluate(() => Boolean(document.activeElement?.closest('.panel.right')));
  const press = async (name: string | RegExp) => {
    await page.locator('.panel.right').getByRole('button', { name }).first().focus();
    await page.keyboard.press('Enter');
    await expect.poll(inside, String(name)).toBe(true);
  };
  await field(page, 'Fill type').selectOption('linear');
  await press('Add a colour to the fill');
  await press(/^remove stroke/iu);
  await press(/^remove fill$/iu);
  await press('Convert to path');
  await press('Edit points');
  await page.locator('.stage').focus();
  await page.keyboard.press('.');
  await press('Delete point');
});

test('paint controls are named in natural words', async ({ page, studio }) => {
  await load(page, studio, [
    holder('board', 0, 0, 600, 420, ['card']),
    shape('card', 100, 100, 200, 120),
  ]);
  await row(page, 'card').click();
  await field(page, 'Fill type').selectOption('linear');
  const angle = field(page, 'Fill angle');
  await expect(angle).toBeVisible();
  await expect(
    page
      .locator('.panel.right label.field', { has: page.locator('[data-field="Fill angle"]') })
      .locator('span'),
  ).toHaveText('Angle');
  await page.locator('[data-action=language]').click();
  await page.getByRole('menuitemradio', { name: 'Tiếng Việt' }).click();
  await expect(field(page, 'Kiểu màu nền')).toBeVisible();
  await expect(field(page, 'Góc chuyển của màu nền')).toBeVisible();
});

test('the Add menu offers each shape once, and a picture', async ({ page, studio }) => {
  await load(page, studio);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.locator('[data-action=add]').click();
  const menu = page.locator('.menu:visible');
  await expect(menu.getByRole('menuitem', { name: /rectangle/iu })).toHaveCount(1);
  await expect(menu.getByRole('menuitem', { name: /ellipse/iu })).toHaveCount(1);
  const chooser = page.waitForEvent('filechooser');
  await menu.getByRole('menuitem', { name: 'Picture or SVG…' }).click();
  await (await chooser).setFiles(PNG);
  await expect(page.locator('.stage .world image')).toHaveCount(1);
});
