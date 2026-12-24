import { describe, expect, it } from 'vitest';
import { compileDeck } from '../../src/deck/html/compile.js';
import { presetNames } from '../../src/theme/presets.js';
import { compiled, slideDeck, words } from '../helpers/deck-slides.js';

/** What a strict compile says: the rules of its findings, errors marked. */
const rules = (deck: unknown): string[] => compiled(deck).map((d) => d.rule);

const chart = (caption: string) => [
  { type: 'text', slot: 'title', text: 'Revenue' },
  {
    type: 'chart',
    slot: 'chart',
    chart: 'bar',
    categories: ['Q1', 'Q2'],
    series: [{ name: 'Revenue', values: [4, 6] }],
  },
  { type: 'text', slot: 'caption', text: caption },
];

describe('a one-line slot uses the width of its frame', () => {
  it.each(presetNames())('takes an ordinary source line and footer in %s', (theme) => {
    for (const length of [66, 89, 120]) {
      expect(rules(slideDeck('chart', chart(words(length)), theme)), `${length}`).toEqual([]);
    }
    const cover = [
      { type: 'text', slot: 'title', text: 'Review' },
      { type: 'text', slot: 'footer', text: words(110) },
    ];
    expect(rules(slideDeck('cover', cover, theme))).toEqual([]);
  });
});

describe('text is refused only when it certainly does not fit', () => {
  it('warns about prose that only the upper bound puts over its frame', () => {
    const url = 'See https://docs.example.com/guides/releases/canary-and-rollback for the steps. ';
    for (let count = 4; count < 30; count += 1) {
      const deck = slideDeck('comparison', [
        { type: 'text', slot: 'left', text: url.repeat(count) },
      ]);
      const found = compiled(deck);
      if (found.length === 0) continue;
      // The first finding on the way to overflow is a warning, not a refusal.
      expect(found.map((d) => d.severity)).not.toContain('error');
      return;
    }
    throw new Error('never found anything to report');
  });
});

describe('a file tree counts the rows that are drawn', () => {
  const tree = {
    type: 'file-tree',
    items: Array.from({ length: 9 }, (_, i) => ({
      path: `apps/worker/src/routes/admin/reports/handlers/file-${i}.ts`,
      status: 'modified',
    })),
  };
  it.each(presetNames())('folds folder chains as the renderer does in %s', (theme) => {
    const deck = slideDeck('title-content', [{ type: 'block', slot: 'body', block: tree }], theme);
    expect(() => compileDeck(deck)).not.toThrow();
  });
});

describe('two metrics blocks', () => {
  const kpi = (slot: string, items: [string, string][]) => ({
    type: 'block',
    slot,
    block: { type: 'kpi', items: items.map(([label, value]) => ({ label, value })) },
  });
  it.each(presetNames())('are not refused when they draw whole in %s', (theme) => {
    const deck = slideDeck(
      'kpi',
      [
        kpi('metrics', [['Satisfaction', '4.7/5']]),
        kpi('metrics', [
          ['Availability', '99.98%'],
          ['Releases', '12,480'],
        ]),
      ],
      theme,
    );
    expect(() => compileDeck(deck)).not.toThrow();
  });
});

describe('a right-to-left paragraph', () => {
  it('is marked as such, and others are left as they were', () => {
    const { html } = compileDeck(
      slideDeck('title-content', [
        { type: 'text', slot: 'title', text: 'خطة الإصدار' },
        { type: 'text', slot: 'body', items: ['نشر تلقائي كل يوم', 'Plain item'] },
      ]),
    );
    expect(html).toMatch(/<h2 dir="rtl">/u);
    expect(html).toMatch(/<li class="ak-level-0" dir="rtl">/u);
    expect(html).toMatch(/<li class="ak-level-0">Plain item/u);
  });
});
