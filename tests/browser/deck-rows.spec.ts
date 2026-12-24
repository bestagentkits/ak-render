/**
 * Layouts whose CSS gives text its own rows, cards or indent. Every item count,
 * from one to the most a list takes, is either reported as not fitting or stays
 * inside its box on a 720p, 1080p and 4K screen and on paper.
 */

import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';

const MOST = 30;
const WORDS = {
  en: {
    short: 'Where we are',
    long: 'What customers told us about the way their weekly reports reach the people who decide, and why that takes so long today',
    title: 'Agenda',
  },
  vi: {
    short: 'Tình hình hiện tại',
    long: 'Những điều khách hàng chia sẻ về cách báo cáo hằng tuần đến tay người quyết định, và vì sao việc đó đang mất nhiều thời gian đến vậy',
    title: 'Nội dung hôm nay',
  },
} as const;

type Lines = (count: number, text: string) => string[];
const items: Lines = (count, text) => Array.from({ length: count }, () => text);
const heading = (count: number, text: string): string => [text, ...items(count, text)].join('\n');
const title = (text: string) => ({ type: 'text', slot: 'title', text });

const LAYOUTS: Record<string, { most: number; objects(count: number, text: string): unknown[] }> = {
  agenda: {
    most: MOST,
    objects: (n, text) => [{ type: 'text', slot: 'body', items: items(n, text) }],
  },
  'agenda-nested': {
    most: MOST,
    objects: (n, text) => [
      {
        type: 'text',
        slot: 'body',
        items: items(n, text).map((line, i) => ({ text: line, level: i % 2 })),
      },
    ],
  },
  comparison: {
    most: MOST,
    objects: (n, text) => [
      { type: 'text', slot: 'left', text: heading(n, text) },
      { type: 'text', slot: 'right', items: items(n, text) },
    ],
  },
  process: {
    most: 12,
    objects: (n, text) =>
      [0, 1, 2, 3].map(() => ({ type: 'text', slot: 'steps', text: heading(n, text) })),
  },
  roadmap: {
    most: 20,
    objects: (n, text) =>
      [0, 1, 2].map(() => ({ type: 'text', slot: 'phases', text: heading(n, text) })),
  },
  quote: {
    most: 3,
    objects: (n, text) => [
      { type: 'text', slot: 'quote', text },
      { type: 'text', slot: 'attribution', text: items(n, text).join(' ') },
    ],
  },
  section: {
    most: 6,
    objects: (n, text) => [
      { type: 'text', slot: 'kicker', text: items(n, text).join(' ') },
      { type: 'text', slot: 'title', text },
    ],
  },
  chart: {
    most: MOST,
    objects: (n, text) => [
      {
        type: 'table',
        slot: 'chart',
        columns: [text, text, text, text],
        rows: items(n, text).map((line) => [line, 'Yes', 12, 'No']),
      },
    ],
  },
};

const SCREENS = [
  { name: '720p', width: 1280, height: 720 },
  { name: '1080p', width: 1920, height: 1080 },
  { name: '4K', width: 3840, height: 2160 },
  { name: 'print', width: 1280, height: 720 },
];

/** Text of the current slide that leaves its own box, and text under 20px at 1080p. */
function faults(): string[] {
  const slide = document.querySelector('.ak-slide.is-current') as HTMLElement;
  const stage = (slide.querySelector('.ak-stage') as HTMLElement).getBoundingClientRect();
  const k = stage.width / 1280;
  const found: string[] = [];
  for (const object of slide.querySelectorAll<HTMLElement>('.ak-obj')) {
    const box = object.getBoundingClientRect();
    const walker = document.createTreeWalker(object, NodeFilter.SHOW_TEXT);
    let worst = 0;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (node.textContent?.trim() === '' || node.parentElement?.closest('.ak-sr')) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        worst = Math.max(worst, rect.bottom - box.bottom, rect.right - box.right);
      }
      const size = Number.parseFloat(getComputedStyle(node.parentElement as Element).fontSize);
      // 20px on a 1080p screen, the label minimum; 13.5 stage units.
      if (size < 13.4) found.push(`${object.id} has ${size}px text`);
    }
    // A line box may run past its frame by the leading below the last line.
    if (worst > 4 * k) found.push(`${object.id} runs ${Math.round(worst / k)} units out`);
  }
  return found;
}

for (const locale of ['en', 'vi'] as const) {
  for (const [name, layout] of Object.entries(LAYOUTS)) {
    test(`${locale} ${name} rows fit or are reported`, async ({ browser }) => {
      test.setTimeout(120_000);
      const words = WORDS[locale];
      const cases = (['short', 'long'] as const).flatMap((kind) =>
        Array.from({ length: layout.most }, (_, i) => ({ kind, count: i + 1 })),
      );
      const slides = cases.map(({ kind, count }) => ({
        id: `${kind}-${count}`,
        layout: name.replace('-nested', ''),
        objects: [
          ...(name === 'quote' || name === 'section' ? [] : [title(words.title)]),
          ...layout.objects(count, words[kind]),
        ],
      }));
      const { html, diagnostics } = compileDeck(
        { kind: 'deck', version: 1, meta: { title: name, lang: locale }, slides } as never,
        { allowOverflow: true },
      );
      const reported = new Set(
        diagnostics
          .filter((d) => /overflow|likely-cut/.test(String(d.details?.rule)))
          .map((d) => String(d.details?.slide)),
      );
      // The smallest case is never an error.
      expect(reported.has('short-1')).toBe(false);
      const file = test.info().outputPath('rows.html');
      writeFileSync(file, html);
      const clipped: string[] = [];
      for (const screen of SCREENS) {
        const page = await browser.newPage({ viewport: screen, reducedMotion: 'reduce' });
        await page.goto(pathToFileURL(file).href);
        if (screen.name === 'print') await page.emulateMedia({ media: 'print' });
        for (const { id } of slides) {
          if (reported.has(id)) continue;
          await page.evaluate((slideId) => {
            (window as unknown as { akDeck: { freeze(t: unknown): void } }).akDeck.freeze({
              slideId,
            });
          }, id);
          for (const fault of await page.evaluate(faults)) {
            clipped.push(`${screen.name} ${id}: ${fault}`);
          }
        }
        await page.close();
      }
      expect(clipped.slice(0, 12), `${clipped.length} in all`).toEqual([]);
    });
  }
}

test('a Vietnamese agenda stays inside its box up to the most entries the slide accepts', async ({
  page,
}) => {
  const entry = (i: number) => `Kế hoạch triển khai cho khu vực thứ ${i + 1}`;
  const deck = (count: number) => ({
    kind: 'deck',
    version: 1,
    meta: { title: 'Nội dung' },
    slides: [
      {
        id: 'a',
        layout: 'agenda',
        objects: [
          { type: 'text', slot: 'title', text: 'Nội dung trình bày' },
          { type: 'text', slot: 'body', items: Array.from({ length: count }, (_, i) => entry(i)) },
        ],
      },
    ],
  });
  const clean = Array.from({ length: 30 }, (_, i) => i + 1).filter(
    (count) => compileDeck(deck(count), { allowOverflow: true }).diagnostics.length === 0,
  );
  expect(clean.length).toBeGreaterThanOrEqual(5);
  for (const size of [
    { width: 1280, height: 720 },
    { width: 1920, height: 1080 },
    { width: 3840, height: 2160 },
  ]) {
    await page.setViewportSize(size);
    for (const count of clean) {
      const file = test.info().outputPath(`agenda-${size.width}-${count}.html`);
      writeFileSync(file, compileDeck(deck(count)).html);
      await page.goto(pathToFileURL(file).href);
      const past = await page.evaluate(() => {
        const body = document.querySelector('.ak-slot-body') as HTMLElement;
        const box = body.getBoundingClientRect();
        return [...body.querySelectorAll('ul, li')]
          .map((part) => Math.round(part.getBoundingClientRect().bottom - box.bottom))
          .filter((over) => over > 2);
      });
      expect(past, `${count} entries at ${size.width}`).toEqual([]);
    }
  }
});

test('on a phone a bare line shows only when it joins two visible shapes', async ({ page }) => {
  const shape = (id: string, extra: Record<string, unknown>) => ({ id, type: 'shape', ...extra });
  const frame = (x: number) => ({ x, y: 300, w: 160, h: 80 });
  const { html } = compileDeck({
    kind: 'deck',
    version: 1,
    meta: { title: 'Shapes' },
    slides: [
      {
        id: 'a',
        layout: 'blank',
        objects: [
          shape('one', { shape: 'rect', text: 'One', frame: frame(40) }),
          shape('join', { shape: 'arrow', frame: frame(220) }),
          shape('two', { shape: 'ellipse', alt: 'Two', frame: { x: 400, y: 300, w: 120, h: 60 } }),
          shape('loose', { shape: 'line', frame: frame(600) }),
        ],
      },
    ],
  });
  const file = test.info().outputPath('phone.html');
  writeFileSync(file, html);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(pathToFileURL(file).href);
  const drawn = await page
    .locator('.ak-obj-shape')
    .evaluateAll((list) => list.map((element) => getComputedStyle(element).display !== 'none'));
  expect(drawn).toEqual([true, true, true, false]);
  const ellipse = await page.locator('.ak-ellipse .ak-shape').boundingBox();
  expect((ellipse?.width ?? 0) / (ellipse?.height ?? 1)).toBeCloseTo(2, 1);
});

for (const theme of ['swiss-clean', 'editorial', 'crimson-press']) {
  test(`${theme}: five, six and eight agenda entries end inside the body`, async ({ page }) => {
    for (const count of [5, 6, 8]) {
      const file = test.info().outputPath(`agenda-${count}.html`);
      const items = Array.from({ length: count }, (_, i) => `Topic number ${i + 1}`);
      writeFileSync(
        file,
        compileDeck({
          kind: 'deck',
          version: 1,
          theme,
          meta: { title: 'Agenda' },
          slides: [
            {
              id: 'a',
              layout: 'agenda',
              objects: [
                { type: 'text', slot: 'title', text: 'Agenda' },
                { type: 'text', slot: 'body', items },
              ],
            },
          ],
        }).html,
      );
      await page.goto(pathToFileURL(file).href);
      const past = await page.evaluate(() => {
        const body = document.querySelector('.ak-slot-body') as HTMLElement;
        const last = body.querySelector('li:last-child') as HTMLElement;
        return last.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom;
      });
      expect(past, `${count} entries`).toBeLessThanOrEqual(1);
    }
  });
}
