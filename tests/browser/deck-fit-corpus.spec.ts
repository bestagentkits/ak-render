/**
 * The fit estimate against a real browser over a seeded corpus. A warning that
 * content does not fit is acceptable near the limit; clipping without one
 * never is.
 */

import { writeFileSync } from 'node:fs';
import { type BrowserContext, expect, test } from '@playwright/test';
import { createModelResolver } from '../../src/assets/model-assets.js';
import { createPointCloudResolver } from '../../src/assets/point-cloud-assets.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { blockDeck } from '../helpers/deck-blocks.js';
import { type Case, CORPUS_TYPES, caseDeck, casesOf, FRAMES } from '../helpers/deck-corpus.js';

/** `DECK_FIT_CORPUS=full` runs every case; the default is a fixed fifth of them. */
const full = process.env.DECK_FIT_CORPUS === 'full';

/** What of the widget the slide does not show: past its frame or cut off inside it. */
async function lost(context: BrowserContext, html: string): Promise<string | undefined> {
  const page = await context.newPage();
  await page.emulateMedia({ media: 'print' });
  await page.setContent(html);
  const found = await page.evaluate(() => {
    const frame = document.querySelector('.ak-obj-block') as HTMLElement;
    if (getComputedStyle(frame).position !== 'absolute') return 'no stylesheet';
    const widget = frame.querySelector('.ak-widget') as HTMLElement;
    const box = frame.getBoundingClientRect();
    const hidden = (element: Element): boolean => {
      for (let at: Element | null = element; at !== null && at !== widget; at = at.parentElement) {
        const style = getComputedStyle(at);
        // Text kept for screen readers only is not part of the drawing.
        if (style.clipPath !== 'none' || style.display === 'none') return true;
      }
      return false;
    };
    const past = (rect: DOMRect): string | undefined =>
      rect.width > 1 && (rect.bottom - box.bottom > 3 || rect.right - box.right > 3)
        ? `${Math.round(rect.right - box.right)}x${Math.round(rect.bottom - box.bottom)}`
        : undefined;
    for (const element of widget.querySelectorAll('*')) {
      if (element.closest('svg') !== null && element.tagName !== 'svg') continue;
      if (hidden(element)) continue;
      const name = `${element.tagName.toLowerCase()}.${element.getAttribute('class') ?? ''}`;
      const out = past(element.getBoundingClientRect());
      if (out) return `${name} ${out}`;
      const style = getComputedStyle(element);
      if (
        element.tagName !== 'svg' &&
        `${style.overflowX} ${style.overflowY}` !== 'visible visible' &&
        (element.scrollWidth > element.clientWidth + 1 ||
          element.scrollHeight > element.clientHeight + 1)
      ) {
        return `${name} scrolls`;
      }
      for (const node of element.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          const text = past(rect);
          if (text) return `text in ${name} ${text}`;
        }
      }
    }
    return undefined;
  });
  await page.close();
  return found;
}

test.use({ viewport: { width: 1280, height: 720 } });

for (const [index, type] of CORPUS_TYPES.entries()) {
  test(`${type}: nothing is clipped without a finding`, async ({ context }) => {
    test.setTimeout(600_000);
    const silent: string[] = [];
    const alarms: string[] = [];
    let drawn = 0;
    let flaggedCount = 0;
    let refused = 0;
    const cases: Case[] = casesOf(type).filter((_, i) => full || (i + index) % 5 === 0);
    for (const item of cases) {
      let result: ReturnType<typeof compileDeck>;
      try {
        result = compileDeck(caseDeck(item), {
          allowOverflow: true,
          modelResolver: createModelResolver('fixtures/3d'),
          pointCloudResolver: createPointCloudResolver('fixtures/3d'),
        });
      } catch {
        // The page schema caps some lists and strings below the long case.
        refused += 1;
        continue;
      }
      const flagged = result.diagnostics.some((d) =>
        /^deck\/block-(?:overflow|tight|likely-cut)$/u.test(String(d.details?.rule)),
      );
      const clipped = await lost(context, result.html);
      const name = `${item.length} ${item.language} ${item.frame.join('x')}`;
      drawn += 1;
      if (flagged) flaggedCount += 1;
      if (flagged && !clipped) alarms.push(name);
      if (!flagged && clipped) silent.push(`${name}: ${clipped}`);
    }
    if (process.env.DECK_FIT_TALLY) {
      writeFileSync(
        `${process.env.DECK_FIT_TALLY}/${type}.json`,
        JSON.stringify({ type, drawn, flagged: flaggedCount, refused, alarms, silent }),
      );
    }
    // A type whose every case is rejected proves nothing about its estimate.
    expect(drawn).toBeGreaterThan(0);
    expect(silent).toEqual([]);
  });
}

/** Notes an author adds take height, which the estimate has to count. */
const NOTES = {
  short: { why: 'It halves the cost.', caveat: 'Vendor figures.', status: ['new'] },
  long: {
    why: 'Các nhóm phát hành hằng tuần mà độ trễ vẫn nằm trong ngân sách ở mọi khu vực, nên chi phí vận hành giảm.',
    caveat: 'Measured by the vendor on its own corpus; no independent run has been published yet.',
    status: ['vendor-reported', 'unconfirmed', 'developing'],
  },
} as const;

test('annotated cards: nothing is clipped without a finding', async ({ context }) => {
  test.setTimeout(600_000);
  const silent: string[] = [];
  let drawn = 0;
  for (const [length, notes] of Object.entries(NOTES)) {
    const blocks = [
      { type: 'card', title: 'Gateway', text: 'One binary.', ...notes },
      {
        type: 'card-grid',
        items: ['Cost', 'Speed', 'Reach'].map((title) => ({ title, text: 'Short.', ...notes })),
      },
    ];
    for (const block of blocks) {
      for (const [w, h] of FRAMES) {
        const deck = blockDeck(block) as { slides: { objects: Record<string, unknown>[] }[] };
        const object = deck.slides[0]?.objects[1];
        if (object) object.frame = { x: 40, y: 40, w, h };
        const result = compileDeck(deck, { allowOverflow: true });
        const flagged = result.diagnostics.some((d) =>
          /^deck\/block-(?:overflow|tight|likely-cut)$/u.test(String(d.details?.rule)),
        );
        const clipped = await lost(context, result.html);
        drawn += 1;
        if (!flagged && clipped) silent.push(`${block.type} ${length} ${w}x${h}: ${clipped}`);
      }
    }
  }
  expect(drawn).toBe(20);
  expect(silent).toEqual([]);
});

/** Short Vietnamese content and long unbroken tokens in the half columns. */
const HALF_COLUMNS: Record<string, Record<string, unknown>> = {
  'risk rows': {
    type: 'risk-matrix',
    title: 'Rủi ro chính',
    items: ['Hạ tầng', 'Dữ liệu', 'Nhân sự'].map((area) => ({
      area,
      impact: 'high',
      likelihood: 'low',
      note: 'Theo dõi hằng tuần',
    })),
  },
  'long path': {
    type: 'diff-summary',
    title: 'Changes',
    items: [
      {
        path: 'src/deck/html/internationalisation-helpers.ts',
        status: 'modified',
        additions: 4,
        deletions: 1,
      },
    ],
  },
  'long link': {
    type: 'table',
    columns: ['Name'],
    rows: [['https://example.com/a/very/long/unbroken/path/segment/that/goes/on/and/on']],
  },
  'two long links': {
    type: 'table',
    columns: ['Name', 'Địa chỉ'],
    rows: [['Cổng', 'https://example.com/a/very/long/unbroken/path/segment/that/goes/on']],
  },
  'long comparison': {
    type: 'comparison',
    left: { label: 'Trước', items: ['internationalisation_of_every_configuration_value'] },
    right: { label: 'Sau', items: ['Triển khai hằng tuần cho mọi khu vực'] },
  },
};

for (const [name, block] of Object.entries(HALF_COLUMNS)) {
  test(`${name} in a half column fits or is reported`, async ({ context }) => {
    for (const layout of ['comparison', 'image-story']) {
      for (const h of [undefined, 240]) {
        const body = layout === 'comparison' ? 'left' : 'body';
        const result = compileDeck(
          {
            kind: 'deck',
            version: 1,
            meta: { title: 'Half' },
            slides: [
              {
                id: 'a',
                layout,
                objects: [
                  { type: 'text', slot: 'title', text: 'Block in a half column' },
                  { type: 'block', slot: body, block, ...(h ? { frame: { h } } : {}) },
                ],
              },
            ],
          },
          { allowOverflow: true },
        );
        if (result.diagnostics.some((d) => /^deck\/block-/u.test(String(d.details?.rule))))
          continue;
        expect(await lost(context, result.html), `${layout} ${h ?? 'full'}`).toBeUndefined();
      }
    }
  });
}
