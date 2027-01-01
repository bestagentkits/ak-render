import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AxeBuilder } from '@axe-core/playwright';
import { chromium, expect, type Page, test } from '@playwright/test';
import { auditUi } from '../../src/audit/ui-audit.js';
import type { BrowserLike } from '../../src/audit/ui-audit-browser.js';
import { withStillMark } from '../../src/export/export-ready.js';
import { exportPage } from '../../src/export/page-export.js';
import { compile } from '../../src/render/render.js';
import { pngPixels } from '../unit/support/png-pixels.js';
import { browserWorkspace } from './browser-workspace.js';

/**
 * A front page with a summary rail, numbered highlights, linked figures and a
 * ranked list: where the regions sit, that every link lands, that each link is
 * large enough to touch on a phone, and that a figure in the narrow rail is
 * never split inside its digits.
 */

const pagesDir = fileURLToPath(new URL('../../fixtures/pages/', import.meta.url));
const workspace = browserWorkspace('editorial-summary');
const PAGES = ['news-front-rail', 'report-summary'] as const;
const LINKS = '.ak-stat-link, .ak-digest-title-line a';

async function open(page: Page, name: string, width: number): Promise<void> {
  const html = compile(readFileSync(`${pagesDir}${name}.yaml`, 'utf8')).html;
  const target = workspace.write(`${name}-${width}`, html);
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`file://${target}`, { waitUntil: 'load' });
}

const regions = (page: Page) =>
  page.evaluate(() =>
    ['.ak-bs-rail', '.ak-bs-lead', '.ak-bs-aside'].map((selector) => {
      const rect = document.querySelector(selector)?.getBoundingClientRect();
      if (rect === undefined) throw new Error(`no ${selector}`);
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    }),
  );

for (const name of PAGES) {
  test.describe(name, () => {
    test('reads rail, lead, aside across a desktop', async ({ page }) => {
      await open(page, name, 1440);
      const [rail, lead, aside] = await regions(page);
      expect(rail?.right).toBeLessThanOrEqual((lead?.left ?? 0) + 1);
      expect(lead?.right).toBeLessThanOrEqual((aside?.left ?? 0) + 1);
      // The blocks of the aside share its width.
      const widths = await page.$$eval('.ak-bs-aside > .ak-digest', (blocks) =>
        blocks.map((block) => Math.round(block.getBoundingClientRect().width)),
      );
      expect(new Set(widths).size).toBeLessThanOrEqual(1);
    });

    test('puts the rail beside the lead on a tablet, the aside below', async ({ page }) => {
      await open(page, name, 768);
      const [rail, lead, aside] = await regions(page);
      expect(rail?.right).toBeLessThanOrEqual((lead?.left ?? 0) + 1);
      expect(aside?.top).toBeGreaterThanOrEqual((lead?.bottom ?? 0) - 1);
    });

    for (const width of [320, 390]) {
      test(`is one column in reading order with full targets at ${width}px`, async ({ page }) => {
        await open(page, name, width);
        const [rail, lead, aside] = await regions(page);
        expect(lead?.top).toBeGreaterThanOrEqual((rail?.bottom ?? 0) - 1);
        expect(aside?.top).toBeGreaterThanOrEqual((lead?.bottom ?? 0) - 1);
        const boxes = await page.$$eval(LINKS, (links) =>
          links.map((link) => {
            const rect = link.getBoundingClientRect();
            return {
              text: link.textContent,
              width: rect.width,
              top: rect.top,
              bottom: rect.bottom,
            };
          }),
        );
        expect(boxes.length).toBeGreaterThan(0);
        for (const box of boxes) {
          expect(box.width, `${box.text} width`).toBeGreaterThanOrEqual(44);
          expect(box.bottom - box.top, `${box.text} height`).toBeGreaterThanOrEqual(44);
        }
        // No two headline targets of one list share any height.
        const overlaps = await page.$$eval('.ak-digest-list', (lists) =>
          lists.flatMap((list) => {
            const rects = [...list.querySelectorAll('.ak-digest-title-line a')].map((link) =>
              link.getBoundingClientRect(),
            );
            return rects.filter((rect, index) => rect.top < (rects[index - 1]?.bottom ?? 0) - 0.5);
          }),
        );
        expect(overlaps).toHaveLength(0);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
      });
    }

    test('lands every highlight, ranked and figure link on an element', async ({ page }) => {
      await open(page, name, 1440);
      const dangling = await page.$$eval(LINKS, (links) =>
        links
          .map((link) => link.getAttribute('href') ?? '')
          .filter(
            (href) => !href.startsWith('#') || document.getElementById(href.slice(1)) === null,
          ),
      );
      expect(dangling).toEqual([]);
      expect(await page.locator('body [style]').count()).toBe(0);
    });
  });
}

// Ordinary amounts, up to one in the billions.
const AMOUNTS = ['$48,200', '128,400', '$1,250,000', '$1,250,000,000'];

const railFigures = (preset: string) => ({
  version: 1,
  meta: { title: 'Figures in the rail' },
  theme: { preset },
  blocks: [
    {
      type: 'editorial-layout',
      rail: [
        {
          type: 'stats',
          items: AMOUNTS.map((value) => ({ label: 'Linked revenue', value, href: '#lead' })),
        },
        { type: 'stats', items: AMOUNTS.map((value) => ({ label: 'Plain revenue', value })) },
      ],
      lead: [{ type: 'story', id: 'lead', title: 'A story about a release', summary: 'One.' }],
      aside: [{ type: 'digest-list', title: 'Briefs', items: [{ title: 'A brief' }] }],
    },
  ],
});

for (const preset of ['newspaper', 'editorial', 'executive-report']) {
  test(`a figure in the rail stays whole and on one line (${preset})`, async ({ page }) => {
    const target = workspace.write(`rail-${preset}`, compile(railFigures(preset) as never).html);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`file://${target}`, { waitUntil: 'load' });
    for (const width of [320, 700, 768, 1100, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const found = await page.$$eval('.ak-bs-rail .ak-stat dd', (values) =>
        values.map((value) => {
          const range = document.createRange();
          range.selectNodeContents(value.querySelector('a') ?? value);
          const rects = [...range.getClientRects()];
          const card = value.closest('.ak-stat')?.getBoundingClientRect();
          return {
            text: value.textContent,
            linked: value.querySelector('a') !== null,
            lines: new Set(rects.map((rect) => Math.round(rect.top))).size,
            inside: rects.every(
              (rect) => rect.left >= (card?.left ?? 0) - 1 && rect.right <= (card?.right ?? 0) + 1,
            ),
            size: Number.parseFloat(getComputedStyle(value).fontSize),
          };
        }),
      );
      expect(found).toHaveLength(AMOUNTS.length * 2);
      for (const figure of found) {
        const kind = figure.linked ? 'linked' : 'plain';
        const at = `${kind} ${figure.text} at ${width}px`;
        expect(figure.lines, at).toBe(1);
        expect(figure.inside, `${at} stays in its cell`).toBe(true);
        expect(figure.size, `${at} stays readable`).toBeGreaterThanOrEqual(16);
      }
      const over = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(over, `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
}

test('a long word in a rail label is not clipped', async ({ page }) => {
  const spec = railFigures('newspaper');
  const label = 'Telekommunikationsinfrastrukturanbieterverband';
  Object.assign(spec.blocks[0]?.rail?.[1] ?? {}, { items: [{ label, value: '12' }] });
  const target = workspace.write('rail-label', compile(spec as never).html);
  await page.goto(`file://${target}`, { waitUntil: 'load' });
  for (const width of [320, 700, 1100, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const over = await page.$$eval(
      '.ak-bs-rail .ak-stat dt',
      (labels, wanted) =>
        labels
          .filter((found) => found.textContent === wanted)
          .map((found) => {
            const range = document.createRange();
            range.selectNodeContents(found);
            const right = Math.max(...[...range.getClientRects()].map((rect) => rect.right));
            return right - (found.closest('.ak-stat')?.getBoundingClientRect().right ?? 0);
          }),
      label,
    );
    expect(over).toHaveLength(1);
    expect(over[0], `label past its cell at ${width}px`).toBeLessThanOrEqual(1);
  }
});

test('a linked highlight is marked as a link without hovering', async ({ page }) => {
  const spec = {
    version: 1,
    meta: { title: 'Highlights' },
    blocks: [
      {
        type: 'digest-list',
        variant: 'highlights',
        items: [{ title: 'Linked', href: '#lead' }, { title: 'Not linked' }],
      },
      { type: 'story', id: 'lead', title: 'A story', summary: 'One.' },
    ],
  };
  const target = workspace.write('highlight-links', compile(spec as never).html);
  await page.goto(`file://${target}`, { waitUntil: 'load' });
  const lines = await page.$$eval('.ak-digest-title-line', (titles) =>
    titles.map((title) => {
      const link = title.querySelector('a');
      return {
        linked: link !== null,
        underlined: getComputedStyle(link ?? title).textDecorationLine.includes('underline'),
      };
    }),
  );
  expect(lines).toEqual([
    { linked: true, underlined: true },
    { linked: false, underlined: false },
  ]);
});

/** A front page whose columns run far past the window, beside the given rail. */
const longFront = (preset: string, rail: object[]) => {
  const body = Array.from(
    { length: 5 },
    () =>
      'The maintainers describe a snapshot taken after module initialisation. A new instance maps that snapshot and continues from it, so the work of starting is paid once.',
  ).join('\n\n');
  const story = (number: number) => ({
    type: 'story',
    id: `story-${number}`,
    title: `Story ${number}: a release changes how short functions start`,
    body,
  });
  return {
    version: 1,
    meta: { title: 'A long front page' },
    theme: { preset },
    blocks: [
      {
        type: 'editorial-layout',
        rail,
        lead: [1, 2, 3, 4].map(story),
        secondary: [5, 6, 7, 8].map(story),
      },
    ],
  };
};

const highlights = (count: number, linked = true) => ({
  type: 'digest-list',
  variant: 'highlights',
  title: 'Highlights',
  items: Array.from({ length: count }, (_, index) => ({
    title: `A shared result format lets one lab re-score another, part ${index + 1}`,
    ...(linked ? { href: `#story-${index + 1}` } : {}),
  })),
});

const linkedFigures = {
  type: 'stats',
  items: AMOUNTS.map((value, index) => ({
    label: 'Revenue this quarter',
    value,
    href: `#story-${index + 1}`,
  })),
};

async function show(
  page: Page,
  name: string,
  spec: object,
  width: number,
  height: number,
): Promise<void> {
  const target = workspace.write(name, compile(spec as never).html);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width, height });
  await page.goto(`file://${target}`, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
}

/**
 * Focuses each link of the rail from the top of the page and says where it came
 * to rest: its place in the window, and its focus ring's place in the rail.
 */
const focusEachRailLink = (page: Page) =>
  page.evaluate(() => {
    const rail = document.querySelector('.ak-bs-rail') as HTMLElement;
    return [...rail.querySelectorAll<HTMLAnchorElement>('a[href]')].map((link) => {
      (document.activeElement as HTMLElement | null)?.blur();
      window.scrollTo(0, 0);
      rail.scrollTop = 0;
      link.focus();
      const style = getComputedStyle(link);
      const ring = Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
      const box = link.getBoundingClientRect();
      const frame = rail.getBoundingClientRect();
      const clips = getComputedStyle(rail).overflowY !== 'visible';
      return {
        text: link.textContent,
        ringed: style.outlineStyle !== 'none',
        above: -box.top,
        below: box.bottom - innerHeight,
        cut: clips
          ? Math.max(
              frame.left - (box.left - ring),
              box.right + ring - (frame.left + rail.clientWidth),
              frame.top - (box.top - ring),
              box.bottom + ring - (frame.top + rail.clientHeight),
            )
          : 0,
      };
    });
  });

const railBox = (page: Page) =>
  page.evaluate(() => {
    const rail = document.querySelector('.ak-bs-rail') as HTMLElement;
    const style = getComputedStyle(rail);
    return {
      position: style.position,
      maxHeight: style.maxHeight,
      overflowY: style.overflowY,
      hidden: rail.scrollHeight - rail.clientHeight,
      sideways: rail.scrollWidth - rail.clientWidth,
    };
  });

for (const preset of ['newspaper', 'executive-report']) {
  for (const [width, height] of [
    [1100, 800],
    [1440, 800],
    [1440, 900],
  ] as const) {
    test(`every link of a tall rail comes into the window (${preset}, ${width}x${height})`, async ({
      page,
    }) => {
      await show(
        page,
        `tall-${preset}-${width}x${height}`,
        longFront(preset, [highlights(8), linkedFigures]),
        width,
        height,
      );
      const links = await focusEachRailLink(page);
      expect(links).toHaveLength(12);
      for (const link of links) {
        expect(link.ringed, `${link.text} shows focus`).toBe(true);
        expect(link.above, `${link.text} is not above the window`).toBeLessThanOrEqual(0.5);
        expect(link.below, `${link.text} is not below the window`).toBeLessThanOrEqual(0.5);
        expect(link.cut, `${link.text} keeps its focus ring whole`).toBeLessThanOrEqual(0.5);
      }
      const box = await railBox(page);
      expect(box.position).toBe('sticky');
      expect(box.sideways).toBeLessThanOrEqual(0);
      const audit = await new AxeBuilder({ page })
        .withRules(['scrollable-region-focusable'])
        .analyze();
      expect(audit.violations).toEqual([]);
    });
  }
}

test('a focus ring at the edge of a scrolling rail is not clipped', async ({ page }) => {
  const opening = { type: 'story', title: 'First', href: '#story-1' };
  const closing = { type: 'story', title: 'Last', href: '#story-2' };
  await show(
    page,
    'rail-edges',
    longFront('newspaper', [opening, highlights(8), linkedFigures, closing]),
    1440,
    800,
  );
  for (const link of await focusEachRailLink(page)) {
    expect(link.cut, `${link.text} keeps its focus ring whole`).toBeLessThanOrEqual(0.5);
  }
});

test('a short rail rides down the page without a scroll box', async ({ page }) => {
  await show(page, 'short-rail', longFront('newspaper', [highlights(3)]), 1440, 780);
  await page.evaluate(() => window.scrollTo(0, 1200));
  const top = await page.evaluate(
    () => (document.querySelector('.ak-bs-rail') as Element).getBoundingClientRect().top,
  );
  expect(top).toBeGreaterThanOrEqual(0);
  expect(top).toBeLessThanOrEqual(20);
  expect(await railBox(page)).toMatchObject({ position: 'sticky', hidden: 0 });
});

test('a tall rail prints whole and in place', async ({ page }) => {
  await show(page, 'rail-print', longFront('newspaper', [highlights(8), linkedFigures]), 1100, 800);
  await page.emulateMedia({ media: 'print' });
  expect(await railBox(page)).toMatchObject({
    position: 'static',
    maxHeight: 'none',
    overflowY: 'visible',
    hidden: 0,
  });
});

test('a rail with nothing to focus never becomes a scroll box', async ({ page }) => {
  await show(page, 'rail-unlinked', longFront('newspaper', [highlights(8, false)]), 1440, 600);
  expect(await railBox(page)).toMatchObject({
    position: 'static',
    maxHeight: 'none',
    overflowY: 'visible',
  });
});

/**
 * Runs `work` and reads `probe` from the page each time a screenshot is taken of
 * it: the state of the page the picture is made from. The exporter and the audit
 * drive the same Playwright page class as this test, so their pages are read too.
 */
async function atEveryShot<T>(
  page: Page,
  probe: () => T,
  work: () => Promise<unknown>,
): Promise<T[]> {
  const shared = Object.getPrototypeOf(page) as Pick<Page, 'screenshot'>;
  const { screenshot } = shared;
  const seen: T[] = [];
  shared.screenshot = async function (this: Page, options) {
    seen.push((await this.evaluate(probe)) as T);
    return screenshot.call(this, options);
  };
  try {
    await work();
  } finally {
    shared.screenshot = screenshot;
  }
  return seen;
}

/** What the rail holds out of sight, and where its fourth figure is on the page. */
const railAtShot = () => {
  const rail = document.querySelector('.ak-bs-rail') as HTMLElement;
  const figure = rail.querySelectorAll('.ak-stat dd')[3] as HTMLElement;
  const box = figure.getBoundingClientRect();
  return {
    hidden: rail.scrollHeight - rail.clientHeight,
    figure: { x: box.x, y: box.y + scrollY, width: box.width, height: box.height },
  };
};

/** The share of a box of the image that stands clearly apart from the box's corner. */
function inked(
  image: ReturnType<typeof pngPixels>,
  box: { x: number; y: number; width: number; height: number },
  scale: number,
): number {
  const channels = image.pixels.length / (image.width * image.height);
  const [left, top, right, bottom] = [box.x, box.y, box.x + box.width, box.y + box.height].map(
    (edge) => Math.round(edge * scale),
  ) as [number, number, number, number];
  expect(bottom, 'the box is inside the image').toBeLessThanOrEqual(image.height);
  const ground = (top * image.width + left) * channels;
  let marked = 0;
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const at = (y * image.width + x) * channels;
      const apart = [0, 1, 2].reduce(
        (sum, channel) =>
          sum + Math.abs((image.pixels[at + channel] ?? 0) - (image.pixels[ground + channel] ?? 0)),
        0,
      );
      if (apart > 150) marked += 1;
    }
  }
  return marked / ((right - left) * (bottom - top));
}

for (const preset of ['newspaper', 'executive-report']) {
  test(`a PNG export holds the whole of a tall rail (${preset})`, async ({ page }) => {
    test.setTimeout(90_000);
    const html = compile(longFront(preset, [highlights(8), linkedFigures]) as never).html;
    const out = join(workspace.dir(), `rail-export-${preset}.png`);
    // The default size: a 1440 by 900 window at two pixels to one.
    const shots = await atEveryShot(page, railAtShot, () =>
      exportPage({ html, format: 'png', out }),
    );
    expect(shots.length).toBeGreaterThan(0);
    for (const shot of shots) expect(shot.hidden).toBe(0);
    const figure = shots[0]?.figure ?? { x: 0, y: 0, width: 0, height: 0 };
    expect(inked(pngPixels(readFileSync(out)), figure, 2)).toBeGreaterThan(0.03);
  });
}

test('the audit evidence shots hold the whole of a tall rail', async ({ page }, info) => {
  test.setTimeout(90_000);
  const evidenceDir = info.outputPath('evidence');
  const executablePath = info.project.use.launchOptions?.executablePath;
  const shots = await atEveryShot(page, railAtShot, () =>
    auditUi(longFront('newspaper', [highlights(8), linkedFigures]), {
      preset: 'publication',
      evidenceDir,
      launch: () =>
        chromium.launch(
          executablePath === undefined ? {} : { executablePath },
        ) as unknown as Promise<BrowserLike>,
    }),
  );
  expect(shots.length).toBeGreaterThan(0);
  expect(shots.map((shot) => shot.hidden)).toEqual(shots.map(() => 0));
});

/** A figure of each kind that keeps what it cannot fit behind a sideways scroll. */
const WIDE_EXHIBITS = [
  {
    type: 'chart',
    kind: 'bar',
    title: 'Requests by week',
    labels: Array.from({ length: 70 }, (_, index) => `W${index + 1}`),
    series: [
      { label: 'Requests', values: Array.from({ length: 70 }, (_, index) => 10 + (index % 23)) },
    ],
  },
  {
    type: 'data-table',
    title: 'Latency by region',
    columns: [
      'Region',
      'Median latency',
      'Ninety-ninth percentile',
      'Requests served',
      'Error budget',
      'Availability',
    ].map((label, index) => ({ key: `c${index}`, label })),
    data: [
      {
        c0: 'Southeast',
        c1: '128,400 ms',
        c2: '$1,250,000',
        c3: '48,200,000',
        c4: 'Exhausted',
        c5: '99.995%',
      },
    ],
  },
  {
    type: 'benchmark-comparison',
    title: 'Cold start against a prewarmed pool',
    baseline: { label: 'Baseline runtime' },
    candidate: { label: 'Snapshot runtime' },
    metrics: [
      {
        label: 'Median time to first response',
        baseline: 417_300,
        candidate: 5517,
        better: 'lower',
        format: 'integer',
      },
    ],
  },
];

const exhibitStory = (id: string) => ({
  type: 'story',
  id,
  title: 'A release changes how short functions start',
  summary: 'The work of starting is paid once.',
  blocks: WIDE_EXHIBITS,
});

/** Front pages with wide figures in narrow columns, with a rail and without one. */
const NARROW_FIGURES = {
  'in and beside a rail': {
    rail: [highlights(2, false), ...WIDE_EXHIBITS],
    lead: [exhibitStory('lead')],
    aside: WIDE_EXHIBITS,
  },
  'in stories of three columns': {
    lead: [exhibitStory('lead')],
    secondary: [exhibitStory('second')],
    aside: [exhibitStory('third')],
  },
};

const clippedAtShot = () => {
  const boxes = [...document.querySelectorAll<HTMLElement>('.ak-chart-canvas, .ak-table-wrap')];
  return {
    boxes: boxes.length,
    clipped: boxes
      .map((box) => ({
        column: box.closest('.ak-bs-rail, .ak-bs-lead, .ak-bs-secondary, .ak-bs-aside')?.className,
        box: box.className,
        across: box.scrollWidth - box.clientWidth,
        down: box.scrollHeight - box.clientHeight,
      }))
      .filter((box) => box.across > 1 || box.down > 1),
  };
};

for (const preset of ['newspaper', 'executive-report']) {
  for (const [where, regions] of Object.entries(NARROW_FIGURES)) {
    test(`a PNG export cuts no chart or table ${where} (${preset})`, async ({ page }) => {
      test.setTimeout(90_000);
      const spec = {
        version: 1,
        meta: { title: 'Wide figures in narrow columns' },
        theme: { preset },
        blocks: [{ type: 'editorial-layout', ...regions }],
      };
      const out = join(workspace.dir(), `narrow-${preset}-${Object.keys(regions).length}.png`);
      const shots = await atEveryShot(page, clippedAtShot, () =>
        exportPage({ html: compile(spec as never).html, format: 'png', out, scale: 1 }),
      );
      expect(shots.length).toBeGreaterThan(0);
      expect(shots[0]?.boxes).toBeGreaterThanOrEqual(6);
      expect(shots[0]?.clipped).toEqual([]);
    });
  }
}

test('a page without a rail whose figures already fit is captured as it reads', async ({
  page,
}) => {
  const html = compile(readFileSync(`${pagesDir}report-exhibits.yaml`, 'utf8')).html;
  const still = withStillMark(html);
  expect(still).not.toBe(html);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const shots: Buffer[] = [];
  for (const [name, source] of [
    ['read', html],
    ['still', still],
  ] as const) {
    await page.goto(`file://${workspace.write(`exhibits-${name}`, source)}`, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    shots.push(await page.screenshot({ fullPage: true }));
  }
  const [read, captured] = shots as [Buffer, Buffer];
  expect(captured.equals(read)).toBe(true);
});
