/** What the Studio says, keeps and leaves in place while a person works. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { field, layer, row, type Studio, state, test } from './canvas-studio-support.js';

type Node = Record<string, unknown> & { id: string; children?: string[] };

const fills = [{ kind: 'solid', color: '#3b82f6' }];
const shape = (id: string, x: number, y: number, kind = 'rectangle'): Node => ({
  id,
  type: 'shape',
  shape: kind,
  x,
  y,
  width: 80,
  height: 80,
  fills,
});
const board = (id: string, x: number, children: string[], more = {}): Node => ({
  id,
  type: 'artboard',
  x,
  y: 0,
  width: 240,
  height: 300,
  children,
  fills: [{ kind: 'solid', color: '#e2e8f0' }],
  ...more,
});

const source = (studio: Studio) => readFileSync(join(studio.folder, 'demo.akdesign'), 'utf8');

/** Open the Studio on a design of these layers; the ones nobody holds are at top level. */
const load = async (page: Page, studio: Studio, nodes: Node[]) => {
  const held = new Set(nodes.flatMap((node) => node.children ?? []));
  writeFileSync(
    join(studio.folder, 'demo.akdesign'),
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'comfort',
      name: 'Comfort',
      children: nodes.filter((node) => !held.has(node.id)).map((node) => node.id),
      nodes: Object.fromEntries(nodes.map((node) => [node.id, node])),
    }),
  );
  await studio.open(page);
};

const saved = async (page: Page, studio: Studio) => {
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  return JSON.parse(source(studio));
};

const nudge = async (page: Page) => {
  await row(page, 'title').click();
  await page.locator('.stage').focus();
  await page.keyboard.press('ArrowRight');
};

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  page.on('dialog', (dialog) => void dialog.accept());
});

test('work restored twice is one draft to discard, and none once saved', async ({
  page,
  studio,
}) => {
  await studio.open(page);
  const offer = page.locator('.notice.warn');
  const restoreTwice = async () => {
    await nudge(page);
    for (let round = 0; round < 2; round += 1) {
      // Long enough for the work to be drafted under this page.
      await page.waitForTimeout(900);
      await page.reload();
      await offer.getByRole('button', { name: 'Restore' }).click();
      await expect(state(page)).toHaveText('Unsaved changes');
    }
  };
  await restoreTwice();
  await page.waitForTimeout(900);
  await page.reload();
  await offer.getByRole('button', { name: 'Discard' }).click();
  await expect(offer).toHaveCount(0);
  await page.reload();
  await expect(state(page)).toHaveText('Saved');
  await expect(offer).toHaveCount(0);

  await restoreTwice();
  await saved(page, studio);
  await nudge(page);
  await saved(page, studio);
  await page.reload();
  await expect(state(page)).toHaveText('Saved');
  await expect(offer).toHaveCount(0);
});

test('a restore asked for during a save is judged against what was saved', async ({
  page,
  studio,
}) => {
  await studio.open(page);
  await nudge(page);
  await page.waitForTimeout(900);
  await page.reload();
  await nudge(page);
  for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowRight');
  let release = () => {};
  const held = new Promise<void>((done) => {
    release = done;
  });
  await page.route(/\/api\/save$/u, async (route) => {
    await held;
    await route.continue();
  });
  await page.keyboard.press('Control+s');
  await page.locator('.notice.warn').getByRole('button', { name: 'Restore' }).click();
  release();
  await expect(state(page)).toHaveText('Not saved: file changed on disk');
  await page.keyboard.press('Control+s');
  await expect(page.locator('.notice.bad')).toContainText('changed on disk');
  expect(JSON.parse(source(studio)).nodes.title.x).toBe(45);
});

for (const [target, more] of [
  ['a plain artboard', {}],
  ['an auto layout', { layout: { mode: 'column', gap: 10, padding: 10 } }],
] as const)
  test(`layers picked front first keep their paint order in ${target}`, async ({
    page,
    studio,
  }) => {
    await load(page, studio, [
      board('a', 0, ['under', 'over']),
      board('b', 300, [], more),
      shape('under', 20, 20),
      shape('over', 60, 60),
    ]);
    await row(page, 'a').press('ArrowRight');
    await row(page, 'over').click();
    await row(page, 'under').click({ modifiers: ['Shift'] });
    const from = await layer(page, 'over').boundingBox();
    const to = await layer(page, 'b').boundingBox();
    if (!from || !to) throw new Error('not shown');
    await page.mouse.move(from.x + from.width * 0.8, from.y + from.height * 0.8);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    await page.mouse.up();
    expect((await saved(page, studio)).nodes.b.children).toEqual(['under', 'over']);
  });

test('an artboard dropped on another one is reordered, never put inside', async ({
  page,
  studio,
}) => {
  await load(page, studio, [board('a', 0, ['r']), board('b', 300, []), shape('r', 10, 10)]);
  const onto = await row(page, 'b').boundingBox();
  if (!onto) throw new Error('no row');
  await row(page, 'a').dragTo(row(page, 'b'), {
    targetPosition: { x: onto.width / 2, y: onto.height * 0.4 },
  });
  await expect(page.locator('.notice')).toHaveCount(0);
  const file = await saved(page, studio);
  expect(file.children).toEqual(['b', 'a']);
  expect(file.nodes.b.children).toEqual([]);
});

for (const width of [1440, 390])
  test(`a tooltip in the properties stays inside the panel at ${width} wide`, async ({
    page,
    studio,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await load(page, studio, [board('a', 0, ['r', 's']), shape('r', 10, 10), shape('s', 99, 99)]);
    const open = (drawer: string) => page.locator(`[data-action=${drawer}]`).click();
    if (width < 900) await open('showLayers');
    await row(page, 'a').press('ArrowRight');
    await row(page, 'r').click();
    await row(page, 's').click({ modifiers: ['Shift'] });
    if (width < 900) await open('showProperties');
    const group = page.locator('.panel.right').getByRole('button', { name: 'Group', exact: true });
    await group.hover();
    const tip = await group.locator('xpath=..').locator('.tip').boundingBox();
    const panel = await page.locator('.panel.right').boundingBox();
    if (!tip || !panel) throw new Error('not shown');
    expect(tip.x).toBeGreaterThanOrEqual(panel.x);
    expect(tip.x + tip.width).toBeLessThanOrEqual(panel.x + panel.width);
  });

test('a new name that is too long says so', async ({ page, studio }) => {
  await studio.open(page);
  await page.locator('[data-action=file]').click();
  await page.locator('.menu [data-action=newFile]').click();
  const dialog = page.locator('dialog.ask');
  await dialog.getByRole('textbox').fill('y'.repeat(210));
  await dialog.locator('button[type=submit]').click();
  await expect(dialog.getByRole('alert')).toContainText('That file name is too long');
});

test('with no design that opens, a card offers a new one', async ({ page, studio }) => {
  writeFileSync(join(studio.folder, 'demo.akdesign'), '{half');
  await studio.open(page);
  const card = page.locator('.start .card');
  await expect(card.getByRole('button', { name: 'New design' })).toBeVisible();
  await expect(card.getByRole('button', { name: 'demo.akdesign' })).toBeVisible();
});

test('the status line names a conflict briefly and the notice explains it', async ({
  page,
  studio,
}) => {
  await studio.open(page);
  await nudge(page);
  const theirs = JSON.parse(source(studio));
  theirs.nodes.title.x = 200;
  writeFileSync(join(studio.folder, 'demo.akdesign'), JSON.stringify(theirs));
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Not saved: file changed on disk');
  await expect(page.locator('.notice.bad')).toContainText('Save your version under a new name');
});

test('moves, undo and redo are each said to a screen reader', async ({ page, studio }) => {
  await studio.open(page);
  const said = page.locator('[data-live=done]');
  await nudge(page);
  await expect(said).toHaveText('Moved to X 41, Y 510');
  await page.keyboard.press('ArrowRight');
  await expect(said).toHaveText('Moved to X 42, Y 510');
  await page.keyboard.press('Control+z');
  await expect(said).toContainText('Undone: move');
  await page.keyboard.press('Control+Shift+z');
  await expect(said).toContainText('Redone: move');
  await page.locator('[data-action=language]').click();
  await page.locator('.menu [data-action=vi]').click();
  await page.locator('.stage').focus();
  await page.keyboard.press('Control+z');
  await expect(said).toContainText('Đã hoàn tác: di chuyển');
});

test('each shape shows its own kind in the layers', async ({ page, studio }) => {
  await load(page, studio, [
    shape('r', 0, 0),
    shape('e', 90, 0, 'ellipse'),
    shape('p', 180, 0, 'polygon'),
    shape('s', 270, 0, 'star'),
  ]);
  const drawn = [];
  for (const id of ['r', 'e', 'p', 's'])
    drawn.push(await row(page, id).locator('.kind path').getAttribute('d'));
  expect(new Set(drawn).size).toBe(4);
});

test('a shape has fill and stroke in either workspace, and the choice is kept', async ({
  page,
  studio,
}) => {
  await load(page, studio, [shape('r', 0, 0)]);
  await row(page, 'r').click();
  await expect(field(page, 'Fill')).toHaveValue('#3b82f6');
  await page.locator('[data-action=workspace]').click();
  await page.locator('.menu [data-action=graphics]').click();
  await field(page, 'Fill').fill('#ff0000');
  expect((await saved(page, studio)).nodes.r.fills).toEqual([{ kind: 'solid', color: '#ff0000' }]);
  await page.reload();
  await expect(page.locator('[data-action=workspace]')).toContainText('Graphics');
  await row(page, 'r').click();
  await expect(field(page, 'Fill')).toHaveValue('#ff0000');
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, isMobile: true });

  const shown = async (page: Page, check: () => Promise<void>) => {
    for (const language of ['en', 'vi']) {
      await page.locator('[data-action=language]').click();
      await page.locator(`.menu [data-action=${language}]`).click();
      await check();
    }
  };

  test('what wraps off the toolbar at 768 wide stays on the right', async ({ page, studio }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await studio.open(page);
    await shown(page, async () => {
      const last = await page.locator('[data-action=showProperties]').boundingBox();
      expect((last?.x ?? 0) + (last?.width ?? 0)).toBeGreaterThan(740);
    });
  });

  test('the toolbar is at most two rows at 320 wide', async ({ page, studio }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await studio.open(page);
    await shown(page, async () => {
      const bar = await page.locator('.toolbar').boundingBox();
      expect(bar?.height).toBeLessThan(104);
    });
  });
});
