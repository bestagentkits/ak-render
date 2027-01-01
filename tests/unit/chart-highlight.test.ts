import { describe, expect, it } from 'vitest';
import { compile, validate } from '../../src/index.js';

const doc = (blocks: unknown[], locale = 'en') => ({
  version: 1,
  meta: { title: 'Highlight', locale },
  blocks,
});

const ONE = [{ label: 'Score', values: [65, 60, 34] }];
const TWO = [
  { label: 'Old', values: [40, 41, 42] },
  { label: 'New', values: [65, 60, 34] },
];
const chart = (extra: Record<string, unknown>) => ({
  type: 'chart',
  kind: 'bar',
  labels: ['Opus', 'Grok', 'Gemini'],
  series: ONE,
  ...extra,
});

const body = (html: string) =>
  html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gu, '');
const figure = (extra: Record<string, unknown>, locale = 'en') =>
  body(compile(doc([chart(extra)], locale)).html);

/** The wide drawing and the narrow one, apart. */
function drawings(html: string): [string, string] {
  const svgs = [...html.matchAll(/<svg[\s\S]*?<\/svg>/gu)].map((match) => match[0]);
  expect(svgs).toHaveLength(2);
  return svgs as [string, string];
}

/** The titles of the marks drawn as highlighted. */
const marked = (svg: string) =>
  [
    ...svg.matchAll(
      /class="[^"]*\bak-chart-hi\b[^"]*"[^>]*?(?:\/>|>(?:<title>([^<]*)<\/title>)?)/gu,
    ),
  ].flatMap((match) => match[1] ?? []);

describe('chart highlight', () => {
  it('accents one category of a single series, wide and narrow, and names it', () => {
    const html = figure({ highlight: 'Grok' });
    expect(html).toContain('data-ak-highlight="label"');
    for (const svg of drawings(html)) expect(marked(svg)).toEqual(['Grok: Score 60']);
    expect(html).toContain(
      '<p class="ak-sr">Score: Opus 65, Grok 60, Gemini 34. Highlighted: Grok.</p>',
    );
    expect(html).toMatch(/aria-label="[^"]*Highlighted: Grok\."/u);
  });

  it('accents a whole series and its legend swatch', () => {
    const html = figure({ series: TWO, highlight: 'New' });
    expect(html).toContain('data-ak-highlight="series"');
    for (const svg of drawings(html)) expect(marked(svg)).toHaveLength(3);
    expect(html).toContain('<span class="ak-chart-swatch ak-chart-s1 ak-chart-hi"></span>New');
    expect(html).toContain('<span class="ak-chart-swatch ak-chart-s0"></span>Old');
  });

  it('keeps the series colours when a category is picked out of several series', () => {
    const html = figure({ series: TWO, highlight: 'Grok' });
    expect(html).toContain('data-ak-highlight="group"');
    for (const svg of drawings(html)) expect(marked(svg)).toHaveLength(2);
  });

  it.each([
    ['line', 'Grok'],
    ['area', 'Grok'],
    ['pie', 'Grok'],
    ['donut', 'Grok'],
    ['progress', 'Grok'],
    ['stacked-bar', 'Grok'],
    ['stacked-bar-100', 'Grok'],
    ['funnel', 'Grok'],
    ['treemap', 'Grok'],
  ])('marks the category on a %s chart', (kind, highlight) => {
    const html = figure({ kind, highlight });
    expect(html).toContain('data-ak-highlight="label"');
    expect(html).toContain('Highlighted: Grok.');
    for (const svg of html.matchAll(/<svg[\s\S]*?<\/svg>/gu)) {
      expect(svg[0]).toContain('ak-chart-hi');
    }
  });

  // The wide funnel writes inside its marks, which carry the outline there;
  // its narrow drawing lists rows, as the bars do.
  it.each([
    ['bar', 2],
    ['stacked-bar', 2],
    ['progress', 2],
    ['funnel', 1],
  ])('sets the words of the named %s category bold', (kind, bold) => {
    const all = drawings(figure({ kind, highlight: 'Grok' }));
    for (const svg of all.slice(all.length - bold)) {
      expect(svg).toMatch(/<text class="ak-chart-label[^"]* ak-chart-hi"[^>]*>Grok</u);
      expect(svg).not.toMatch(/<text class="[^"]*ak-chart-hi"[^>]*>(?:Opus|Gemini)</u);
    }
  });

  it('draws one outline round the whole of a named stack, and none unasked', () => {
    const frames = (extra: Record<string, unknown>) =>
      drawings(figure({ kind: 'stacked-bar', series: TWO, ...extra })).map(
        (svg) => svg.match(/class="ak-chart-frame"/gu)?.length ?? 0,
      );
    expect(frames({ highlight: 'Grok' })).toEqual([1, 1]);
    expect(frames({ highlight: 'New' })).toEqual([0, 0]);
    expect(frames({})).toEqual([0, 0]);
  });

  it('marks a scatter series by name', () => {
    const html = body(
      compile(
        doc([
          {
            type: 'chart',
            kind: 'scatter',
            x: { field: 'x' },
            y: { field: 'y' },
            series: { field: 'team' },
            highlight: 'Blue',
            data: [
              { x: 1, y: 2, team: 'Red' },
              { x: 2, y: 3, team: 'Blue' },
            ],
          },
        ]),
      ).html,
    );
    for (const svg of drawings(html)) expect(marked(svg)).toHaveLength(1);
  });

  it('speaks the page language', () => {
    expect(figure({ highlight: 'Grok' }, 'vi')).toContain('Nổi bật: Grok.');
  });

  it('adds nothing to a chart without one', () => {
    const plain = compile(doc([chart({})])).html;
    expect(plain).not.toContain('data-ak-highlight');
    expect(plain).not.toContain('ak-chart-hi');
    expect(compile(doc([chart({ highlight: 'Grok' })])).html).toContain(
      '.ak-chart[data-ak-highlight]',
    );
  });

  it.each([
    ['a name that matches nothing', { highlight: 'Nobody' }, /matches no/u],
    ['the only series', { highlight: 'Score' }, /matches no/u],
    [
      'a kind whose colour carries the value',
      { kind: 'gauge', labels: ['a'], series: [{ label: 'g', values: [1] }], highlight: 'a' },
      /no effect on a gauge/u,
    ],
  ])('warns about %s and draws the chart as it was', (_, extra, message) => {
    const result = validate(doc([chart(extra)]));
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        severity: 'warning',
        path: '$.blocks[0].highlight',
        message: expect.stringMatching(message),
      }),
    ]);
    expect(compile(doc([chart(extra)])).html).not.toContain('data-ak-highlight');
  });
});
