/** Where a drag puts a layer, and what a press near a handle means. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { field, layer, row, type Studio, state, test } from './canvas-studio-support.js';

type Node = Record<string, unknown> & { id: string; children?: string[] };

const shape = (
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  more = {},
): Node => ({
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
  type: 'artboard' | 'frame',
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  children: string[] = [],
  more = {},
): Node => ({
  id,
  type,
  x,
  y,
  width,
  height,
  children,
  fills: [{ kind: 'solid', color: '#e2e8f0' }],
  ...more,
});
const COLUMN = { layout: { mode: 'column', gap: 10, padding: 10 } };

/** Open the Studio on a design of these layers; the ones nobody holds are at top level. */
const load = async (page: Page, studio: Studio, nodes: Node[]) => {
  const held = new Set(nodes.flatMap((node) => node.children ?? []));
  writeFileSync(
    join(studio.folder, 'demo.akdesign'),
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'drag',
      name: 'Drag',
      children: nodes.filter((node) => !held.has(node.id)).map((node) => node.id),
      nodes: Object.fromEntries(nodes.map((node) => [node.id, node])),
    }),
  );
  await studio.open(page);
};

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
/** A point of a layer as drawn, as fractions of it. */
const at = async (page: Page, id: string, fx = 0.5, fy = 0.5) => {
  const b = await box(page, id);
  return { x: b.x + b.width * fx, y: b.y + b.height * fy };
};
type Point = { x: number; y: number };
const press = async (page: Page, from: Point, to: Point) => {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
};
const drag = async (page: Page, from: Point, to: Point) => {
  await press(page, from, to);
  await page.mouse.up();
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

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

const CARDS = [
  holder('artboard', 'a', 0, 0, 600, 700, ['list']),
  holder('frame', 'list', 40, 40, 240, 340, ['c1', 'c2', 'c3'], COLUMN),
  holder('frame', 'c1', 0, 0, 200, 100),
  holder('frame', 'c2', 0, 0, 200, 100),
  holder('frame', 'c3', 0, 0, 200, 100),
];

test('a list of frame cards is reordered both ways without nesting', async ({ page, studio }) => {
  await load(page, studio, CARDS);
  await pick(page, 'a', 'list', 'c3');
  await drag(page, await at(page, 'c3'), await at(page, 'c1', 0.5, 0.45));
  await expect(page.locator('.stage .drop')).toHaveCount(0);
  let doc = await saved(page, studio);
  expect(doc.nodes.list.children).toEqual(['c3', 'c1', 'c2']);
  expect(doc.nodes.c1.children).toEqual([]);

  await pick(page, 'a', 'list', 'c3');
  await drag(page, await at(page, 'c3'), await at(page, 'c2', 0.5, 0.6));
  doc = await saved(page, studio);
  expect(doc.nodes.list.children).toEqual(['c1', 'c2', 'c3']);
  await expect(page.locator('.notices')).not.toContainText('nothing was changed');
});

test('the frame a drag would drop into is outlined before the drop', async ({ page, studio }) => {
  await load(page, studio, [
    holder('artboard', 'a', 0, 0, 600, 500, ['card', 'r']),
    holder('frame', 'card', 300, 40, 200, 200),
    shape('r', 40, 40, 60, 60),
  ]);
  await press(page, await at(page, 'r'), await at(page, 'card'));
  const outline = await page.locator('.stage .drop').boundingBox();
  const card = await box(page, 'card');
  // The bounds of a stroked outline sit a few pixels outside the layer.
  expect(Math.abs((outline?.x ?? 0) - card.x)).toBeLessThan(6);
  expect(Math.abs((outline?.width ?? 0) - card.width)).toBeLessThan(10);
  await page.mouse.up();
  await expect(page.locator('.stage .drop')).toHaveCount(0);
  const doc = await saved(page, studio);
  expect(doc.nodes.card.children).toEqual(['r']);
});

test('a locked background frame never stops a layer above it moving', async ({ page, studio }) => {
  await load(page, studio, [
    holder('artboard', 'a', 0, 0, 600, 500, ['bg', 'r']),
    holder('frame', 'bg', 0, 0, 600, 500, [], { locks: { geometry: true } }),
    shape('r', 40, 40, 60, 60),
  ]);
  const from = await at(page, 'r');
  await drag(page, from, { x: from.x + 100, y: from.y + 40 });
  await expect(page.locator('.notices')).not.toContainText('lock');
  const doc = await saved(page, studio);
  expect(doc.nodes.a.children).toEqual(['bg', 'r']);
  expect(doc.nodes.r.x).toBeGreaterThan(80);
  expect(doc.nodes.r.y).toBeGreaterThan(60);
});

test('a frame that cannot take a layer leaves it moved and says why', async ({ page, studio }) => {
  await load(page, studio, [
    holder('artboard', 'a', 0, 0, 600, 500, ['card', 'r']),
    holder('frame', 'card', 300, 40, 200, 200, [], { locks: { content: true }, name: 'Card' }),
    shape('r', 40, 40, 60, 60),
  ]);
  await drag(page, await at(page, 'r'), await at(page, 'card'));
  await expect(page.locator('.notices')).toContainText('Card');
  const doc = await saved(page, studio);
  expect(doc.nodes.card.children).toEqual([]);
  expect(doc.nodes.r.x).toBeGreaterThan(300);
});

const LISTS = [
  holder('artboard', 'a', 0, 0, 300, 400, ['r']),
  shape('r', 40, 40, 100, 60),
  holder('artboard', 'b', 400, 0, 300, 400, ['s1', 's2'], COLUMN),
  shape('s1', 0, 0, 200, 80),
  shape('s2', 0, 0, 200, 80),
];

test('a drop on the canvas joins an auto layout where the pointer is', async ({ page, studio }) => {
  await load(page, studio, LISTS);
  await drag(page, await at(page, 'r'), await at(page, 's2', 0.5, 0.25));
  let doc = await saved(page, studio);
  expect(doc.nodes.b.children).toEqual(['s1', 'r', 's2']);
  expect(doc.nodes.a.children).toEqual([]);
  await page.keyboard.press('Control+z');
  doc = await saved(page, studio);
  expect(doc.nodes.b.children).toEqual(['s1', 's2']);
  expect(doc.nodes.a.children).toEqual(['r']);
});

test('a drop in the layers panel joins an auto layout in one step', async ({ page, studio }) => {
  await load(page, studio, LISTS);
  for (const id of ['a', 'b']) {
    await row(page, id).click();
    await row(page, id).press('ArrowRight');
  }
  await row(page, 'r').dragTo(row(page, 'b'));
  let doc = await saved(page, studio);
  expect(doc.nodes.b.children).toEqual(['s1', 's2', 'r']);
  await page.keyboard.press('Control+z');
  doc = await saved(page, studio);
  expect(doc.nodes.a.children).toEqual(['r']);
  expect(doc.nodes.b.children).toEqual(['s1', 's2']);
});

for (const [kind, more] of [
  ['plain', {}],
  ['auto layout', COLUMN],
] as const)
  test(`an empty ${kind} artboard takes a row dropped on it`, async ({ page, studio }) => {
    await load(page, studio, [
      holder('artboard', 'a', 0, 0, 300, 400, ['r']),
      shape('r', 40, 40, 100, 60),
      holder('artboard', 'b', 400, 0, 300, 400, [], more),
    ]);
    await row(page, 'a').click();
    await row(page, 'a').press('ArrowRight');
    await row(page, 'r').dragTo(row(page, 'b'));
    const doc = await saved(page, studio);
    expect(doc.nodes.b.children).toEqual(['r']);
    expect(doc.nodes.a.children).toEqual([]);
  });

test('a drop off every artboard puts the layer on the canvas where it was let go', async ({
  page,
  studio,
}) => {
  await load(page, studio, [
    holder('artboard', 'a', 0, 0, 400, 300, ['r'], { clip: true }),
    shape('r', 40, 40, 60, 60),
  ]);
  const before = await box(page, 'r');
  const artboard = await box(page, 'a');
  const from = await at(page, 'r');
  const to = { x: artboard.x + artboard.width + 60, y: from.y };
  await drag(page, from, to);
  const after = await box(page, 'r');
  // Within what edges snap by.
  expect(Math.abs(after.x - before.x - (to.x - from.x))).toBeLessThan(8);
  expect(Math.abs(after.y - before.y)).toBeLessThan(8);
  const doc = await saved(page, studio);
  expect(doc.children).toEqual(['a', 'r']);
  expect(doc.nodes.a.children).toEqual([]);
});

test('the room around a handle never covers the layer beside it', async ({ page, studio }) => {
  await load(page, studio, [
    holder('artboard', 'n', 0, 0, 400, 300, ['a', 'b']),
    shape('a', 40, 40, 48, 48),
    shape('b', 96, 40, 24, 48),
  ]);
  await page.keyboard.press('1');
  await page.mouse.click(...(Object.values(await at(page, 'a')) as [number, number]));
  await expect(row(page, 'a')).toHaveAttribute('aria-selected', 'true');
  const near = await at(page, 'b', 4 / 24);
  await press(page, near, { x: near.x + 40, y: near.y });
  await page.mouse.up();
  await expect(row(page, 'b')).toHaveAttribute('aria-selected', 'true');
  let doc = await saved(page, studio);
  expect([doc.nodes.a.width, doc.nodes.b.x]).toEqual([48, 136]);
  // The drawn handle still resizes, and so does the room that covers no layer.
  await row(page, 'a').click();
  const edge = await at(page, 'a', 1);
  await drag(page, edge, { x: edge.x + 20, y: edge.y });
  await expect(field(page, 'Width')).toHaveValue('68');
  const beside = await at(page, 'a', 0);
  await drag(page, { x: beside.x - 10, y: beside.y }, { x: beside.x - 30, y: beside.y });
  doc = await saved(page, studio);
  expect([doc.nodes.a.x, doc.nodes.a.width]).toEqual([20, 88]);
});
