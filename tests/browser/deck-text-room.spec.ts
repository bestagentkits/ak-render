/** Text and widgets on a slide get the room the compiler counted for them. */
import { type BrowserContext, expect, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';
import { presetNames } from '../../src/theme/presets.js';
import { slideSpills } from '../helpers/deck-drawn.js';
import { slideDeck } from '../helpers/deck-slides.js';

test.use({ viewport: { width: 1280, height: 720 } });

const SENTENCES = [
  'Customers can now cancel their plan from the settings page without contacting us',
  'The billing export runs every night and reaches the finance team before morning',
  'Support replies within four hours on weekdays and within one day at weekends now',
];
const items = (count: number) => Array.from({ length: count }, (_, i) => SENTENCES[i % 3]);

/** A slide the compiler lets through without a finding has nothing outside its boxes. */
async function silentIsWhole(context: BrowserContext, deck: unknown, label: string) {
  const result = compileDeck(deck, { allowOverflow: true });
  if (result.diagnostics.some((d) => /overflow|tight/u.test(String(d.details?.rule)))) return;
  expect.soft(await slideSpills(context, result.html), label).toEqual([]);
}

test('lists that fill their slot are drawn inside it, or said', async ({ context }) => {
  for (const theme of presetNames()) {
    for (const [layout, count] of [
      ['agenda', 8],
      ['agenda', 10],
      ['title-content', 8],
      ['title-content', 10],
    ] as const) {
      const deck = slideDeck(
        layout,
        [
          { type: 'text', slot: 'title', text: 'Agenda' },
          { type: 'text', slot: 'body', items: items(count) },
        ],
        theme,
      );
      await silentIsWhole(context, deck, `${theme} ${layout} ${count}`);
    }
  }
});

const LONG = [
  'Set NEXT_PUBLIC_TELEMETRY_ENDPOINT_URL',
  'Read https://docs.example.com/guides/releases/canary-and-rollback-procedures',
  'Donaudampfschifffahrtsgesellschaftskapitaensmuetze',
];

// One test a theme: all of them in one take longer than a test may.
for (const theme of presetNames()) {
  test(`a long unbroken word stays inside its card and its frame, ${theme}`, async ({
    context,
  }) => {
    for (const word of LONG) {
      const card = (text: string) => ({ type: 'text', slot: 'steps', text });
      const steps = slideDeck(
        'process',
        [
          card(`Step\n${word}`),
          card('Step\nBuild it'),
          card('Step\nTest it'),
          card('Step\nShip it'),
        ],
        theme,
      );
      await silentIsWhole(context, steps, `${theme} steps ${word}`);
      const sides = slideDeck(
        'comparison',
        [
          { type: 'text', slot: 'left', text: word },
          { type: 'text', slot: 'right', items: [word] },
        ],
        theme,
      );
      await silentIsWhole(context, sides, `${theme} comparison ${word}`);
      const cover = slideDeck(
        'cover',
        [
          { type: 'text', slot: 'title', text: word },
          { type: 'text', slot: 'subtitle', text: word },
          { type: 'text', slot: 'footer', text: word },
        ],
        theme,
      );
      await silentIsWhole(context, cover, `${theme} cover ${word}`);
      const table = slideDeck(
        'title-content',
        [
          {
            type: 'table',
            slot: 'body',
            columns: ['Name', 'Value', 'Note'],
            rows: [[word, word, 'ok']],
          },
        ],
        theme,
      );
      await silentIsWhole(context, table, `${theme} table ${word}`);
    }
  });
}

test('one-item figures take the three columns they fit in', async ({ context }) => {
  const grid = {
    type: 'grid',
    columns: 3,
    blocks: ['Active users', 'New teams', 'Deploys', 'Rollbacks', 'Regions'].map((label) => ({
      type: 'kpi',
      items: [{ label, value: '12,480' }],
    })),
  };
  for (const theme of presetNames()) {
    const deck = slideDeck('image-story', [{ type: 'block', slot: 'body', block: grid }], theme);
    const result = compileDeck(deck, { allowOverflow: true });
    expect
      .soft(
        result.diagnostics.map((d) => d.details?.rule),
        theme,
      )
      .not.toContain('deck/block-overflow');
    expect.soft(await slideSpills(context, result.html), theme).toEqual([]);
  }
});

const tree = {
  type: 'file-tree',
  items: [{ path: 'src/db/schema/events.ts' }, { path: 'src/queue/worker.ts' }],
};

test('a nested file tree is indented on the stage and on a phone', async ({ page }) => {
  const { html } = compileDeck(
    slideDeck('title-content', [{ type: 'block', slot: 'body', block: tree }]),
  );
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 720 });
    await page.setContent(html);
    const starts = await page
      .locator('.ak-tree-name')
      .evaluateAll((names) => names.map((n) => [n.textContent, n.getBoundingClientRect().x]));
    const x = (name: string) => Number(starts.find(([text]) => text === name)?.[1]);
    expect.soft(x('events.ts'), `${width}`).toBeGreaterThan(x('db/schema/') + 8);
    expect.soft(x('queue/'), `${width}`).toBeGreaterThan(x('src/') + 8);
  }
});

test('the closing ring stays below the words', async ({ context }) => {
  const subtitles = [
    'Everything on stage this week',
    'Try both on your own data, and compare results with the team before the end of the month',
  ];
  // Each preset as it ships, and with its own design off, which draws the ring.
  const themes = presetNames().flatMap((preset) => [preset, { preset, recipes: { skin: 'none' } }]);
  for (const theme of themes) {
    for (const subtitle of subtitles) {
      const { html } = compileDeck(
        slideDeck(
          'closing',
          [
            { type: 'text', slot: 'title', text: 'Thank you' },
            { type: 'text', slot: 'subtitle', text: subtitle },
          ],
          theme,
        ),
      );
      const page = await context.newPage();
      await page.emulateMedia({ media: 'print' });
      await page.setContent(html);
      const gap = await page.evaluate(() => {
        const ring = document.querySelector('.ak-orb') as HTMLElement | null;
        if (ring === null) return 0;
        const words = [...document.querySelectorAll('.ak-obj p, .ak-obj h2')];
        const bottom = Math.max(...words.map((w) => w.getBoundingClientRect().bottom));
        return ring.getBoundingClientRect().top - bottom;
      });
      expect.soft(gap, `${JSON.stringify(theme)} ${subtitle}`).toBeGreaterThanOrEqual(0);
      await page.close();
    }
  }
});

test('accordion items are as wide as their list on a phone', async ({ page }) => {
  const accordion = {
    type: 'accordion',
    items: ['One', 'Two', 'A third'].map((title) => ({
      title,
      blocks: [{ type: 'text', text: 'ok' }],
    })),
  };
  const { html } = compileDeck(
    slideDeck('title-content', [{ type: 'block', slot: 'body', block: accordion }]),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.setContent(html);
  const short = await page
    .locator('.ak-obj details')
    .evaluateAll((all) =>
      all.map(
        (d) => (d.parentElement as HTMLElement).clientWidth - d.getBoundingClientRect().width,
      ),
    );
  expect(short).toHaveLength(3);
  for (const missing of short) expect.soft(missing).toBeLessThanOrEqual(1);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`charts stay visible under forced colours, ${scheme}`, async ({ context }) => {
    const chart = (chart: string) => ({
      type: 'chart',
      chart,
      categories: ['Jan', 'Feb', 'Mar'],
      series: [
        { name: 'North', values: [1, 5, 3] },
        { name: 'South', values: [3, 2, 6] },
      ],
    });
    for (const background of ['background', 'muted', 'accent', 'text']) {
      const deck = slideDeck('blank', [
        { ...chart('bar'), id: 'bar', frame: { x: 60, y: 60, w: 560, h: 500 } },
        { ...chart('line'), id: 'line', frame: { x: 660, y: 60, w: 560, h: 250 } },
        {
          ...chart('pie'),
          id: 'pie',
          series: [{ name: 'Share', values: [1, 2, 3] }],
          frame: { x: 660, y: 340, w: 560, h: 320 },
        },
      ]);
      Object.assign(deck.slides[0] as object, { background });
      const page = await context.newPage();
      await page.emulateMedia({
        forcedColors: 'active',
        colorScheme: scheme,
        reducedMotion: 'reduce',
      });
      await page.setContent(compileDeck(deck, { allowOverflow: true }).html);
      const unseen = await page.evaluate(() => {
        const canvas = document.createElement('div');
        canvas.style.background = 'Canvas';
        document.body.append(canvas);
        const ground = getComputedStyle(canvas).backgroundColor;
        const light = (colour: string) => {
          const [r, g, b] = (colour.match(/[\d.]+/gu) ?? []).slice(0, 3).map((v) => {
            const x = Number(v) / 255;
            return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
          }) as [number, number, number];
          return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
        };
        const against = (a: string, b: string) =>
          Math.max(light(a), light(b)) / Math.min(light(a), light(b));
        const hidden: string[] = [];
        const marks = document.querySelectorAll(
          '.ak-obj svg :is(text,rect,path,line,circle,polyline):not(.ak-chart-grid)',
        );
        for (const mark of marks) {
          const style = getComputedStyle(mark);
          const paints = [style.fill, style.stroke].filter(
            (paint) => paint !== 'none' && paint !== 'rgba(0, 0, 0, 0)',
          );
          if (paints.length > 0 && paints.every((paint) => against(paint, ground) < 1.5)) {
            hidden.push(`${mark.tagName} ${mark.getAttribute('class')}`);
          }
        }
        return [...new Set(hidden)];
      });
      expect.soft(unseen, background).toEqual([]);
      await page.close();
    }
  });
}

const widgetSlide = {
  id: 'board',
  layout: 'title-content',
  objects: [
    {
      type: 'block',
      slot: 'body',
      block: { type: 'checklist', items: [{ text: 'Press briefing', done: true }] },
    },
  ],
};

test('short lists in two cards stay inside them on every slide background', async ({ context }) => {
  for (const theme of ['warm-signal', 'swiss-clean', 'terminal-mono']) {
    for (const background of ['background', 'muted', 'accent', 'text']) {
      const deck = slideDeck(
        'comparison',
        [
          { type: 'text', slot: 'title', text: 'Before and after' },
          {
            type: 'text',
            slot: 'left',
            items: ['Screenshots pasted into slides', 'Numbers checked', 'Versions in chat'],
          },
          { type: 'text', slot: 'right', items: ['Charts from data', 'One source', 'One file'] },
        ],
        theme,
      );
      Object.assign(deck.slides[0] as object, { background });
      // A widget elsewhere in the deck brings the page's own list rules with it.
      (deck.slides as unknown[]).push(widgetSlide);
      const { html } = compileDeck(deck);
      expect.soft(await slideSpills(context, html), `${theme} on ${background}`).toEqual([]);
    }
  }
});
