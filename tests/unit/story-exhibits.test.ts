import { describe, expect, it } from 'vitest';
import { compile, validate } from '../../src/index.js';

const doc = (blocks: unknown[]) => ({ version: 1, meta: { title: 'Exhibits' }, blocks });

/** The page's body, without its stylesheet and scripts. */
const body = (html: string) =>
  html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gu, '');

const STATS = { type: 'stats', title: 'Figures', items: [{ label: 'Score', value: '60' }] };
const CHART = {
  type: 'chart',
  kind: 'bar',
  title: 'Index',
  labels: ['A', 'B'],
  series: [{ label: 'Score', values: [65, 60] }],
};
const QUOTE = { type: 'quote', text: 'It ships today.', cite: 'A maker' };

const story = (blocks: unknown[], extra: Record<string, unknown> = {}) => ({
  type: 'story',
  id: 'a-story',
  title: 'A story',
  summary: 'Standfirst.',
  body: 'First paragraph.',
  blocks,
  ...extra,
});

const errors = (blocks: unknown[]) =>
  validate(doc(blocks)).diagnostics.filter((item) => item.severity === 'error');

describe('story exhibits', () => {
  it('sets them after the standfirst and before the body, in the order written', () => {
    const html = body(compile(doc([story([STATS, CHART, QUOTE])])).html);
    const at = (needle: string) => {
      expect(html).toContain(needle);
      return html.indexOf(needle);
    };
    const order = [
      'class="ak-story-summary"',
      '<div class="ak-story-exhibits"',
      'class="ak-stats"',
      'class="ak-chart"',
      'class="ak-block ak-quote"',
      'class="ak-story-body"',
    ].map(at);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // All of it is inside the article.
    expect(html.indexOf('</article>')).toBeGreaterThan(order.at(-1) as number);
  });

  it('accepts the blocks that illustrate a story', () => {
    const blocks = [
      { type: 'data-table', columns: [{ key: 'name' }], data: [{ name: 'One' }] },
      {
        type: 'benchmark-comparison',
        baseline: { label: 'Before' },
        candidate: { label: 'After' },
        metrics: [{ label: 'Latency', unit: 'ms', baseline: 20, candidate: 10, better: 'lower' }],
      },
      { type: 'kpi', items: [{ label: 'Users', value: '75k' }] },
      { type: 'image', src: 'shot.png', alt: 'A shot' },
    ];
    expect(errors([story(blocks)])).toEqual([]);
    expect(
      errors([
        story([
          { type: 'callout', title: 'Note', text: 'Read this.' },
          { type: 'text', text: 'More.' },
        ]),
      ]),
    ).toEqual([]);
  });

  it('refuses a block that does not illustrate, and a fifth exhibit', () => {
    expect(errors([story([{ type: 'card', title: 'No' }])]).map((item) => item.path)).toEqual([
      '$.blocks[0].blocks[0].type',
    ]);
    const five = Array.from({ length: 5 }, () => QUOTE);
    expect(errors([story(five)]).map((item) => item.path)).toEqual(['$.blocks[0].blocks']);
  });

  it('titles an exhibit one level below the headline', () => {
    const open = body(compile(doc([story([STATS])])).html);
    expect(open).toMatch(/<h2 class="ak-story-title"/u);
    expect(open).toContain('<h3>Figures</h3>');
    const sectioned = body(
      compile(doc([{ type: 'section', title: 'Part', blocks: [story([STATS])] }])).html,
    );
    expect(sectioned).toMatch(/<h3 class="ak-story-title"/u);
    expect(sectioned).toContain('<h4>Figures</h4>');
  });

  it('leaves a block title outside a story at its own level', () => {
    const html = body(compile(doc([{ type: 'section', title: 'Part', blocks: [STATS] }])).html);
    expect(html).toContain('<h2>Figures</h2>');
  });

  it('adds its sheet only when a story has an exhibit', () => {
    const plain = compile(doc([story([])])).html;
    expect(plain).not.toContain('.ak-story-exhibits');
    expect(plain).not.toContain('class="ak-story-exhibits"');
    expect(compile(doc([story([QUOTE])])).html).toContain('.ak-story-exhibits{');
  });

  // A story column is rarely wide enough for the full-page drawing to keep its
  // labels readable, so a chart inside a story asks for the narrow one sooner.
  it('adds the narrow-drawing rule only when a story holds a chart', () => {
    const rule = '.ak-story-exhibits[data-ak-charted]';
    const charted = compile(doc([story([STATS, CHART])])).html;
    expect(charted).toContain('<div class="ak-story-exhibits" data-ak-charted>');
    expect(charted).toContain(rule);
    const outside = compile(doc([story([QUOTE]), CHART])).html;
    expect(outside).not.toContain('data-ak-charted>');
    expect(outside).not.toContain(rule);
  });
});
