/**
 * What a reader sees on a slide: labels that stay on the stage, figures on one
 * row, panels no taller than their content, shapes in forced colours and on a
 * phone, and a sideways swipe that scrolls a table instead of the deck.
 */
import { expect, type Page, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';
import { presetNames } from '../../src/theme/presets.js';

test.use({ viewport: { width: 1280, height: 720 } });

type Object_ = Record<string, unknown>;
const deck = (objects: Object_[], slide: Object_ = {}, theme = 'editorial'): string =>
  compileDeck({
    kind: 'deck',
    version: 1,
    meta: { title: 'Drawing' },
    theme,
    slides: [
      { id: 'a', layout: 'blank', ...slide, objects },
      {
        id: 'b',
        layout: 'blank',
        objects: [{ type: 'text', text: 'Next', frame: { x: 40, y: 40, w: 400, h: 80 } }],
      },
    ],
  }).html;

const at = (x: number, y: number, w: number, h: number) => ({ frame: { x, y, w, h } });

async function open(page: Page, html: string): Promise<void> {
  // A new document, so that one deck's content policy does not govern the next.
  await page.goto('about:blank');
  await page.setContent(html);
  await page.evaluate(() => document.fonts.ready);
}

test('a line label stays on the stage', async ({ page }) => {
  await open(
    page,
    deck(
      ['line', 'arrow'].map((shape, i) => ({
        type: 'shape',
        shape,
        text: 'Release date',
        ...at(40 + i * 400, 10, 300, 40),
      })),
    ),
  );
  const tops = await page.evaluate(() => {
    const stage = document.querySelector('.ak-slide .ak-stage') as HTMLElement;
    return [...stage.querySelectorAll('.ak-shape-text p')].map(
      (p) => p.getBoundingClientRect().top - stage.getBoundingClientRect().top,
    );
  });
  expect(tops).toHaveLength(2);
  for (const top of tops) expect(top).toBeGreaterThanOrEqual(0);
});

test('stat values line up under a label that wraps', async ({ page }) => {
  const block = {
    type: 'stats',
    items: [
      { label: 'Monthly active users in every region', value: '42' },
      { label: 'Teams', value: '7' },
    ],
  };
  await open(page, deck([{ type: 'block', block, ...at(40, 40, 460, 400) }]));
  const tops = await page
    .locator('.ak-stat dd')
    .evaluateAll((cells) => cells.map((cell) => Math.round(cell.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
});

test('a panel on an inverted slide ends with its content', async ({ page }) => {
  const block = { type: 'card', title: 'Why', text: 'Fewer pages at night.' };
  await open(
    page,
    deck([{ type: 'block', block, ...at(80, 80, 1120, 456) }], { background: 'accent' }),
  );
  const { panel, card, ring } = await page.evaluate(() => {
    const frame = document.querySelector('.ak-obj-block') as HTMLElement;
    return {
      panel: frame.getBoundingClientRect().height,
      card: (frame.querySelector('.ak-card') as HTMLElement).getBoundingClientRect().height,
      ring: getComputedStyle(frame).boxShadow,
    };
  });
  expect(panel - card).toBeLessThan(2);
  expect(ring).toBe('none');
});

test('forced colours keep shapes and arrows on every background', async ({ page }) => {
  for (const [scheme, background] of ['light', 'dark'].flatMap((s) =>
    ['background', 'muted', 'accent'].map((b) => [s, b] as const),
  )) {
    await page.emulateMedia({ forcedColors: 'active', colorScheme: scheme as 'light' | 'dark' });
    await open(
      page,
      deck(
        [
          { type: 'shape', shape: 'arrow', ...at(80, 200, 300, 40) },
          { type: 'shape', shape: 'rect', text: 'Box', ...at(500, 200, 300, 100) },
        ],
        { background },
      ),
    );
    const drawn = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement('div'));
      probe.style.color = 'CanvasText';
      const ink = getComputedStyle(probe).color;
      return [...document.querySelectorAll('.ak-slide .ak-stage .ak-shape-body')]
        .slice(0, 2)
        .map((shape) => getComputedStyle(shape).stroke === ink);
    });
    expect(drawn, `${scheme} ${background}`).toEqual([true, true]);
  }
});

test('a rounded button keeps round corners on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page, deck([{ type: 'shape', shape: 'round-rect', ...at(500, 500, 280, 64) }]));
  const corners = await page.locator('rect.ak-shape-body').evaluate((rect) => {
    const svg = (rect as SVGRectElement).ownerSVGElement as SVGSVGElement;
    const style = getComputedStyle(rect);
    return {
      rx: style.getPropertyValue('rx'),
      ry: style.getPropertyValue('ry'),
      view: svg.getAttribute('viewBox'),
    };
  });
  expect(corners).toEqual({ rx: '16px', ry: '16px', view: null });
});

test('body text keeps to a readable line in every theme', async ({ page }) => {
  const long = 'Every region now ships on Friday without a manual step in between. '.repeat(4);
  const objects = [
    { type: 'text', text: long, ...at(40, 40, 1200, 220) },
    { type: 'block', block: { type: 'text', text: long }, ...at(40, 300, 1200, 220) },
    { type: 'block', block: { type: 'rich-text', text: long }, ...at(40, 540, 1200, 160) },
  ];
  for (const theme of presetNames()) {
    await open(page, deck(objects, {}, theme));
    const longest = await page.evaluate(() =>
      [...document.querySelectorAll('.ak-slide:first-of-type .ak-obj p')].map((p) => {
        const node = document.createTreeWalker(p, NodeFilter.SHOW_TEXT).nextNode() as Text;
        const range = document.createRange();
        const lines = new Map<number, number>();
        for (let i = 0; i < node.length; i += 1) {
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const top = Math.round(range.getBoundingClientRect().top);
          lines.set(top, (lines.get(top) ?? 0) + 1);
        }
        return Math.max(...lines.values());
      }),
    );
    expect(longest, theme).toHaveLength(3);
    for (const characters of longest) expect(characters, theme).toBeLessThanOrEqual(85);
  }
});

test('a sideways swipe on a wide table scrolls it and stays on the slide', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 800 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  const columns = ['Service', 'Owner', 'Status', 'Region', 'Deployments', 'Incidents'];
  const block = {
    type: 'table',
    columns,
    rows: [columns.map((_, i) => `value-number-${i}`)],
  };
  await open(page, deck([{ type: 'block', block, ...at(40, 40, 1120, 456) }]));
  const wrap = page.locator('.ak-slide.is-current .ak-table-wrap');
  const box = await wrap.boundingBox();
  if (!box) throw new Error('no table');
  const cdp = await context.newCDPSession(page);
  const y = box.y + box.height / 2;
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: x === undefined ? [] : [{ x, y }],
    });
  await touch('touchStart', box.x + box.width - 20);
  for (let step = 1; step <= 5; step += 1)
    await touch('touchMove', box.x + box.width - 20 - step * 40);
  await touch('touchEnd');
  await expect(page.locator('.ak-slide.is-current')).toHaveAttribute('id', 's-a');
  await expect.poll(() => wrap.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  await context.close();
});

test('ordinary file paths stay whole in a half slot, with every column in view', async ({
  page,
}) => {
  const block = {
    type: 'diff-summary',
    items: ['src/deck/html/compile.ts', 'src/cli.ts', 'docs/slides.md'].map((path) => ({
      path,
      status: 'modified',
      additions: 1234,
      deletions: 56,
    })),
  };
  for (const theme of presetNames()) {
    await open(page, deck([{ type: 'block', block, ...at(40, 40, 544, 456) }], {}, theme));
    const { lines, hidden } = await page.evaluate(() => {
      const wrap = document.querySelector('.ak-obj-block .ak-table-wrap') as HTMLElement;
      return {
        lines: [...wrap.querySelectorAll('code')].map((code) => code.getClientRects().length),
        hidden: wrap.scrollWidth - wrap.clientWidth,
      };
    });
    expect(lines, theme).toEqual([1, 1, 1]);
    expect(hidden, theme).toBeLessThanOrEqual(1);
  }
});
