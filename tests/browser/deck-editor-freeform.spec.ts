import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { buildDeckEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { DECK_EDITOR_RUNTIME } from '../../src/deck/editor/deck-runtime.generated.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { rotatedBounds } from '../../src/deck/stage.js';
import type { DeckDocument } from '../../src/deck/types.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('deck-editor-freeform');
let bundle: string;
let counter = 0;

// Trace recording injects a script into every frame, and the editor's slide frames are
// sandboxed without scripts, so each one would log an error the file itself never causes.
test.use({ trace: 'off' });

test.beforeAll(async () => {
  bundle = await buildDeckEditorCompiler();
});

function freeDeck(): DeckDocument {
  return {
    kind: 'deck',
    version: 1,
    meta: { title: 'By hand', lang: 'en' },
    slides: [
      {
        id: 'free',
        layout: 'blank',
        objects: [
          {
            id: 'card',
            type: 'shape',
            shape: 'round-rect',
            text: 'Card',
            frame: { x: 100, y: 200, w: 240, h: 160 },
          },
          {
            id: 'note',
            type: 'text',
            text: 'A side note',
            frame: { x: 440, y: 440, w: 300, h: 120 },
          },
          {
            id: 'held',
            type: 'shape',
            shape: 'ellipse',
            locks: ['geometry'],
            frame: { x: 960, y: 480, w: 200, h: 160 },
          },
        ],
      },
      {
        id: 'auto',
        layout: 'title-content',
        objects: [
          { id: 'head', type: 'text', text: 'Placed by the layout' },
          { id: 'words', type: 'text', text: 'Body words that the layout places' },
        ],
      },
    ],
  };
}

function write(name: string, html: string): string {
  counter += 1;
  const dir = join(workspace.dir(), `deck-${counter}`);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, html, 'utf8');
  return `file://${path}`;
}

const editable = (deck: DeckDocument = freeDeck()): string =>
  write(
    'hand.html',
    compileDeck(deck, {
      editable: true,
      editorRuntime: DECK_EDITOR_RUNTIME,
      editorCompiler: bundle,
    }).html,
  );

type Editor = {
  spec: () => DeckDocument;
  state: () => { slideId: string; selection: string[] };
  history: () => { ready: boolean };
};

async function open(page: Page, url = editable()): Promise<string[]> {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('request', (request) => {
    if (!/^(file|data|blob|about):/u.test(request.url())) problems.push(request.url());
  });
  await page.goto(url);
  await page.waitForFunction(
    () => (window as unknown as { akDeckEditor?: Editor }).akDeckEditor?.history().ready === true,
  );
  return problems;
}

const spec = (page: Page) =>
  page.evaluate(() => (window as unknown as { akDeckEditor: Editor }).akDeckEditor.spec());
const selection = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { akDeckEditor: Editor }).akDeckEditor.state().selection,
  );
const held = async (page: Page, id: string) =>
  (await spec(page)).slides.flatMap((s) => s.objects ?? []).find((o) => o.id === id);
const frameOf = async (page: Page, id: string) => (await held(page, id))?.frame;
const object = (page: Page, id: string) => page.locator(`.ak-de-obj[data-object="${id}"]`);
const status = (page: Page) => page.locator('.ak-de-head .ak-ed-status');
const action = (page: Page, name: string) => page.locator(`[data-action="${name}"]`);

/** Where a stage point is on the screen, with the slide brought into view. */
async function onScreen(page: Page) {
  const stage = page.locator('.ak-de-stage');
  await stage.scrollIntoViewIfNeeded();
  const box = (await stage.boundingBox()) as { x: number; y: number; width: number };
  const scale = box.width / 1280;
  return {
    scale,
    at: (x: number, y: number) => ({ x: box.x + x * scale, y: box.y + y * scale }),
  };
}

/** Press, move in steps a hand would make, and let go. */
async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  during?: () => Promise<void>,
) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i += 1) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / 6, from.y + ((to.y - from.y) * i) / 6);
    await page.waitForTimeout(16);
  }
  await during?.();
  await page.mouse.up();
}

const centre = async (page: Page, selector: string) => {
  const box = (await page.locator(selector).boundingBox()) as {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

for (const [width, height] of [
  [1280, 900],
  [1024, 900],
  [768, 1024],
  [390, 844],
] as const) {
  test.describe(`freeform editing, ${width} wide`, () => {
    test.use({ viewport: { width, height } });

    test('a drag snaps to the middle of the slide, and Escape abandons one', async ({ page }) => {
      const problems = await open(page);
      const { at, scale } = await onScreen(page);
      const before = await spec(page);
      // Centre of the card to within a few pixels of the middle of the stage.
      await drag(page, at(220, 280), at(640 + 2 / scale, 280), async () => {
        await expect(page.locator('.ak-de-guide-x')).toHaveCount(1);
      });
      await expect.poll(() => frameOf(page, 'card')).toEqual({ x: 520, y: 200, w: 240, h: 160 });
      await expect(page.locator('.ak-de-guide')).toHaveCount(0);
      expect(await frameOf(page, 'note')).toEqual(before.slides[0]?.objects?.[1]?.frame);

      await page.keyboard.press('Control+z');
      await expect.poll(() => spec(page)).toEqual(before);

      const again = await onScreen(page);
      await drag(page, again.at(220, 280), again.at(500, 400), () => page.keyboard.press('Escape'));
      expect(await spec(page)).toEqual(before);
      expect(await selection(page)).toEqual(['card']);
      expect(problems).toEqual([]);
    });

    test('a handle resizes, the knob turns, and a turned box keeps its far corner', async ({
      page,
    }) => {
      await open(page);
      let screen = await onScreen(page);
      await object(page, 'card').click({ position: { x: 8, y: 8 } });
      const corner = '.ak-de-obj[data-object="card"] [data-side="se"]';
      const start = await centre(page, corner);
      await drag(page, start, { x: start.x + 80 * screen.scale, y: start.y + 40 * screen.scale });
      await expect.poll(async () => (await frameOf(page, 'card'))?.w).toBeGreaterThan(305);
      const sized = (await frameOf(page, 'card')) as { x: number; y: number; w: number; h: number };
      expect([sized.x, sized.y]).toEqual([100, 200]);
      expect(sized.h).toBeGreaterThan(190);

      // A quarter turn by the knob, which lands exactly on 90 degrees.
      screen = await onScreen(page);
      const middle = screen.at(sized.x + sized.w / 2, sized.y + sized.h / 2);
      const knob = await centre(page, '.ak-de-obj[data-object="card"] .ak-de-turn');
      const reach = middle.y - knob.y;
      await drag(page, knob, { x: middle.x + Math.abs(reach), y: middle.y }, async () => {
        await expect(page.locator('.ak-de-guide-note')).toHaveText('90°');
      });
      await expect
        .poll(async () => (await frameOf(page, 'card'))?.rotation)
        .toBe(reach > 0 ? 90 : 270);
      const turned = await frameOf(page, 'card');
      expect([turned?.x, turned?.y]).toEqual([sized.x, sized.y]);

      // Turned by a quarter, the far corner stays while the near one is pulled.
      const far = (f: { x: number; y: number; w: number; h: number; rotation?: number }) => {
        const box = rotatedBounds({ ...f, rotation: f.rotation ?? 0 });
        return f.rotation === 90 ? [box.x + box.w, box.y] : [box.x, box.y + box.h];
      };
      const before = far(turned as never);
      await onScreen(page);
      const grip = await centre(page, corner);
      await drag(page, grip, { x: grip.x, y: grip.y + 24 });
      await expect.poll(() => frameOf(page, 'card')).not.toEqual(turned);
      const after = far((await frameOf(page, 'card')) as never);
      expect(after[0]).toBeCloseTo(before[0] as number, 0);
      expect(after[1]).toBeCloseTo(before[1] as number, 0);
    });

    test('several objects are chosen, grouped, spaced, layered and turned', async ({ page }) => {
      await open(page);
      const { at } = await onScreen(page);
      // A sweep over the empty slide takes what it touches.
      await drag(page, at(40, 100), at(1240, 690));
      await expect.poll(() => selection(page)).toEqual(['card', 'note', 'held']);
      await expect(action(page, 'distribute-horizontal')).toBeEnabled();

      // Layers list the front object first and tick several without a keyboard.
      const rows = page.locator('.ak-de-layer');
      await expect(rows).toHaveCount(3);
      await expect(rows.first()).toHaveAttribute('data-layer', 'held');
      await page.locator('[data-key="layer-check-held"]').click();
      await expect.poll(() => selection(page)).toEqual(['card', 'note']);
      await action(page, 'turn15').click();
      await expect.poll(async () => (await frameOf(page, 'card'))?.rotation).toBe(15);
      expect((await frameOf(page, 'note'))?.rotation).toBe(15);
      await action(page, 'turn-15').click();
      await expect.poll(async () => (await frameOf(page, 'card'))?.rotation).toBeUndefined();

      await page.locator('[data-key="layer-up-card"]').click();
      await expect
        .poll(async () => (await spec(page)).slides[0]?.objects?.map((o) => o.id))
        .toEqual(['note', 'card', 'held']);

      await action(page, 'group').click();
      await expect.poll(async () => (await spec(page)).slides[0]?.groups?.length).toBe(1);
      await expect(rows.filter({ hasText: 'Group' })).toHaveCount(2);
    });

    test('a locked object stays put and says why', async ({ page }) => {
      await open(page);
      const { at, scale } = await onScreen(page);
      const before = await frameOf(page, 'held');
      await drag(page, at(1060, 560), at(1060 - 90 / Math.max(scale, 0.5), 500));
      await expect(status(page)).toContainText('Unlock Position');
      await object(page, 'held').focus();
      await page.keyboard.press('ArrowLeft');
      expect(await frameOf(page, 'held')).toEqual(before);
    });

    test('keys nudge a hand-placed object out of its slot, the panel explains, reset returns it', async ({
      page,
    }) => {
      const problems = await open(page);
      await page.locator('.ak-de-slide').nth(1).click();
      const original = await spec(page);
      await object(page, 'head').focus();
      await page.keyboard.press('Enter');
      for (let i = 0; i < 16; i += 1) await page.keyboard.press('Shift+ArrowDown', { delay: 20 });
      await expect.poll(async () => (await frameOf(page, 'head'))?.y).toBeGreaterThan(150);

      const collisions = page.locator('.ak-de-conflicts li');
      await expect(collisions).toContainText('placed by hand');
      await expect(object(page, 'head')).toHaveAccessibleName(/Overlaps/u);
      expect((await held(page, 'words'))?.frame).toBeUndefined();

      await collisions.locator('[data-action="reset-conflict"]').click();
      await expect.poll(() => frameOf(page, 'head')).toBeUndefined();
      await expect(collisions).toHaveCount(0);
      const now = await spec(page);
      expect(now.slides[1]?.objects?.[1]).toEqual(original.slides[1]?.objects?.[1]);

      // Nothing of the panel or the handles pushes the page sideways.
      const wide = await page.evaluate(() =>
        [...document.querySelectorAll('.ak-de-inspector,.ak-de-body,html')].some(
          (node) => node.scrollWidth > node.clientWidth + 1,
        ),
      );
      expect(wide).toBe(false);
      expect(problems).toEqual([]);
    });
  });
}

test('successive turn entries are absolute across redraws, undo and locks', async ({ page }) => {
  const problems = await open(page);
  const turn = page.getByLabel('Turn (°)');
  const angle = async () => (await frameOf(page, 'note'))?.rotation;
  await object(page, 'note').click();
  for (const value of [15, 45]) {
    await turn.fill(String(value));
    await turn.press('Tab');
    await expect.poll(angle).toBe(value);
    await expect(turn).toHaveValue(String(value));
  }
  await action(page, 'undo').click();
  await expect.poll(angle).toBe(15);
  await expect(turn).toHaveValue('15');
  await turn.fill('-30');
  await turn.press('Tab');
  await expect.poll(angle).toBe(330);
  await expect(turn).toHaveValue('330');
  await page.locator('[data-lock="geometry"]').check();
  await turn.fill('90');
  await turn.press('Tab');
  await expect(status(page)).toContainText('Unlock Position');
  await expect(turn).toHaveValue('330');
  expect(await angle()).toBe(330);
  expect(problems).toEqual([]);
});

test('the overlap badge of a turned box stays upright and clear of it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const deck = freeDeck();
  const [card, note] = deck.slides[0]?.objects ?? [];
  Object.assign(card as object, { frame: { x: 300, y: 200, w: 240, h: 160, rotation: 90 } });
  Object.assign(note as object, { frame: { x: 360, y: 240, w: 300, h: 120 } });
  await open(page, editable(deck));
  await object(page, 'card').focus();
  const badge = object(page, 'card').locator('.ak-de-obj-badge');
  await expect(badge).toContainText('Overlaps');
  const { at } = await onScreen(page);
  const shown = (await badge.boundingBox()) as { x: number; y: number; height: number };
  // One line of text, not a box stood on its end.
  expect(shown.height).toBeLessThan(24);
  const turned = rotatedBounds({ x: 300, y: 200, w: 240, h: 160, rotation: 90 });
  expect(shown.y).toBeGreaterThanOrEqual(at(0, turned.y + turned.h).y - 0.5);
});

test('overrides survive a save, another window size and zoom, and a theme change', async ({
  page,
  browser,
}) => {
  await open(page);
  const { at } = await onScreen(page);
  await drag(page, at(220, 280), at(333, 251));
  await page.locator('.ak-de-obj[data-object="note"]').click();
  await page.getByLabel('Turn (°)').fill('22.5');
  await page.getByLabel('Turn (°)').press('Tab');
  await expect.poll(async () => (await frameOf(page, 'note'))?.rotation).toBe(22.5);
  const saved = await spec(page);

  await page.getByRole('button', { name: 'More options' }).click();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByRole('dialog', { name: 'Save and export' })
      .getByRole('button', { name: 'Export editable deck' })
      .click(),
  ]);
  const url = write('saved.html', readFileSync((await file.path()) as string, 'utf8'));
  const context = await browser.newContext({
    viewport: { width: 800, height: 700 },
    deviceScaleFactor: 2,
  });
  const again = await context.newPage();
  await open(again, url);
  expect((await spec(again)).slides).toEqual(saved.slides);
  await context.close();

  await open(page, editable({ ...saved, theme: 'editorial' }));
  expect((await spec(page)).slides).toEqual(saved.slides);
});

const turnedDeck = (): DeckDocument => {
  const deck = freeDeck();
  const [first] = deck.slides;
  const objects = first?.objects ?? [];
  Object.assign(objects[0]?.frame as object, { rotation: 30 });
  Object.assign(objects[1]?.frame as object, { rotation: 345 });
  if (first !== undefined) first.readingOrder = ['note', 'card', 'held'];
  return deck;
};

test('the published deck draws turned objects where the source puts them', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const deck = turnedDeck();
  await page.goto(write('published.html', compileDeck(deck).html));
  const stage = await page.locator('#s-free .ak-stage').boundingBox();
  const scale = (stage?.width ?? 0) / 1280;
  for (const object of deck.slides[0]?.objects ?? []) {
    const want = rotatedBounds({ rotation: 0, ...object.frame } as never);
    const got = await page.locator(`#ak-o-${object.id}`).boundingBox();
    expect((got?.x ?? 0) - (stage?.x ?? 0)).toBeCloseTo(want.x * scale, 0);
    expect((got?.y ?? 0) - (stage?.y ?? 0)).toBeCloseTo(want.y * scale, 0);
    expect(got?.width).toBeCloseTo(want.w * scale, 0);
    expect(got?.height).toBeCloseTo(want.h * scale, 0);
  }
});

test('a phone reads hand-placed objects upright, in reading order', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(write('phone.html', compileDeck(turnedDeck()).html));
  const seen = await page.locator('#s-free .ak-obj').evaluateAll((nodes) =>
    nodes.map((node) => ({
      id: node.id,
      top: node.getBoundingClientRect().top,
      rotate: getComputedStyle(node).rotate,
      over: node.getBoundingClientRect().right > window.innerWidth,
      // A shape with no words or description is decoration a phone leaves out.
      shown: getComputedStyle(node).display !== 'none',
    })),
  );
  expect(seen.map((entry) => entry.id)).toEqual(['ak-o-note', 'ak-o-card', 'ak-o-held']);
  const tops = seen.filter((entry) => entry.shown).map((entry) => entry.top);
  expect(tops).toHaveLength(2);
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  expect(seen.every((entry) => entry.rotate === 'none' && !entry.over)).toBe(true);
});

test('a box turned past the edge of the slide is named as cut there', async ({ page }) => {
  await open(page);
  await object(page, 'card').click({ position: { x: 8, y: 8 } });
  for (const [label, value] of [
    ['X', '0'],
    ['Turn (°)', '45'],
  ] as const) {
    await page.getByLabel(label, { exact: true }).fill(value);
    await page.getByLabel(label, { exact: true }).press('Tab');
  }
  await expect(page.locator('.ak-de-conflicts li')).toContainText('past the edge');
  await expect(object(page, 'card')).toHaveAccessibleName(/Past the edge/u);
});

/** A slide of cards in one row for each layout that sizes them by their words. */
const cards = (layout: string, slots: readonly string[]): DeckDocument => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Cards', lang: 'en' },
  slides: [
    {
      id: 'row',
      layout,
      objects: slots.map((slot, i) => ({
        id: `card-${i}`,
        slot,
        type: 'text',
        text: i === 0 ? 'Now\nOne short line' : 'Next\nA longer line that says what follows it',
      })),
    },
  ],
});

/** Where the slide on the canvas draws each object, in stage units, and its text size. */
const drawn = (page: Page) =>
  page.locator('.ak-de-stage iframe').evaluate((frame: HTMLIFrameElement) =>
    [...(frame.contentDocument?.querySelectorAll('.ak-obj') ?? [])].map((node) => {
      const own = node as HTMLElement;
      const size = own.ownerDocument.defaultView?.getComputedStyle(own).fontSize;
      return [own.offsetLeft, own.offsetTop, own.offsetWidth, own.offsetHeight, size] as const;
    }),
  );

for (const [layout, slots] of [
  ['comparison', ['left', 'right']],
  ['process', ['steps', 'steps']],
  ['roadmap', ['phases', 'phases']],
] as const) {
  test(`one arrow key moves a ${layout} card one unit and nothing else`, async ({ page }) => {
    const problems = await open(page, editable(cards(layout, slots)));
    await expect.poll(async () => (await drawn(page)).length).toBe(2);
    const before = await drawn(page);
    await object(page, 'card-0').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await frameOf(page, 'card-0'))?.x).toBeDefined();
    const [x, y, w, h, size] = before[0] as (typeof before)[number];
    await expect.poll(() => drawn(page)).toEqual([[x + 1, y, w, h, size], before[1]]);
    expect(problems).toEqual([]);
  });
}

test('deleting an object in the middle of a drag leaves no guide behind', async ({ page }) => {
  const problems = await open(page);
  const { at, scale } = await onScreen(page);
  const guides = page.locator('.ak-de-guides > *');
  await page.mouse.move(at(220, 280).x, at(220, 280).y);
  await page.mouse.down();
  await page.mouse.move(at(640, 280).x + 2 / scale, at(640, 280).y, { steps: 6 });
  await expect(guides).not.toHaveCount(0);
  await page.keyboard.press('Delete');
  await expect(object(page, 'card')).toHaveCount(0);
  await expect(guides).toHaveCount(0);
  await page.mouse.up();
  expect(problems).toEqual([]);
});

test('a snapshot from before new words comes back over a locked card', async ({ page }) => {
  const deck = cards('comparison', ['left', 'right']);
  Object.assign(deck.slides[0]?.objects?.[0] as object, { locks: ['geometry'] });
  await open(page, editable(deck));
  await expect.poll(async () => (await drawn(page)).length).toBe(2);
  const before = await drawn(page);

  await page.getByRole('button', { name: 'History' }).click();
  const panel = page.locator('#ak-ed-history');
  await panel.locator('.ak-ed-snap-name').fill('Before the edit');
  await panel.locator('.ak-ed-snap-form button[type="submit"]').click();
  const row = panel.locator('.ak-ed-snap', { hasText: 'Before the edit' });
  await expect(row).toBeVisible();
  await panel.getByRole('button', { name: 'Close' }).click();

  await object(page, 'card-1').dblclick();
  await page.keyboard.press('ControlOrMeta+End');
  for (const word of ['one', 'two', 'three']) {
    await page.keyboard.press('Enter');
    await page.keyboard.type(`Another line ${word}`);
  }
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await frameOf(page, 'card-0'))?.h).toBeDefined();
  // The box holds; the row may set smaller text now that it has more to fit.
  expect((await drawn(page))[0]?.slice(0, 4)).toEqual(before[0]?.slice(0, 4));

  await page.getByRole('button', { name: 'History' }).click();
  await row.getByRole('button', { name: 'Restore', exact: true }).first().click();
  await row.locator('.ak-ed-confirm .ak-ed-btn--primary').click();
  await expect.poll(() => spec(page)).toEqual(deck);
  await expect.poll(async () => (await drawn(page))[0]).toEqual(before[0]);
});
