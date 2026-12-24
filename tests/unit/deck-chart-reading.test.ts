import { describe, expect, it } from 'vitest';
import { contrastRatio } from '../../src/audit/color-contrast.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { fromTokens, rolesOn, seriesColors } from '../../src/deck/series-colors.js';
import { PRESETS } from '../../src/theme/presets.js';

const deckOf = (objects: unknown[]): string =>
  compileDeck({
    kind: 'deck',
    version: 1,
    meta: { title: 'Charts' },
    slides: [{ id: 'c', layout: 'blank', objects }],
  }).html;

const num = (tag: string, name: string): number =>
  Number(new RegExp(` ${name}="([\\d.-]+)"`).exec(tag)?.[1]);

describe('line chart figures', () => {
  // Two series that cross at the first point and pass through zero.
  const values = [
    [-4.2, -1.1, 3.4, 6.5],
    [-3.9, 2.2, -0.6, 5.1],
  ];
  const html = deckOf([
    {
      type: 'chart',
      chart: 'line',
      categories: ['Q1', 'Q2', 'Q3', 'Q4'],
      series: values.map((v, i) => ({ name: `S${i}`, values: v })),
      frame: { x: 40, y: 40, w: 560, h: 420 },
    },
  ]);
  const plot = /<svg class="ak-plot ak-plot--wide".*?<\/svg>/s.exec(html)?.[0] ?? '';
  const points = [...plot.matchAll(/<circle class="ak-chart-point [^>]*>/g)].map(([t]) => ({
    x: num(t, 'cx'),
    y: num(t, 'cy'),
  }));
  const labels = [...plot.matchAll(/<text class="ak-chart-value"[^>]*>([^<]*)<\/text>/g)].map(
    ([t, text]) => ({ x: num(t, 'x'), y: num(t, 'y') - 6, value: Number(text?.replace('−', '-')) }),
  );
  // A figure tied to its point by a line in that series' colour says whose it is.
  const tied = new Set(
    [...plot.matchAll(/<line class="ak-chart-tie ak-chart-s(\d)"[^>]*\/><text[^>]*>([^<]*)</g)].map(
      ([, series, text]) => `${series} ${Number(text?.replace('−', '-'))}`,
    ),
  );
  const axis = num(/<line class="ak-chart-axis"[^>]*>/.exec(plot)?.[0] ?? '', 'y1');

  it('stands no nearer another series point than its own', () => {
    // The first points nearly coincide: a figure that only just favours its own
    // is left out, and with it the rest of that series.
    expect(labels.length).toBeGreaterThan(4);
    for (const label of labels) {
      const series = values.findIndex((v) => v.includes(label.value));
      const at = values[series]?.indexOf(label.value) as number;
      if (tied.has(`${series} ${label.value}`)) continue;
      const from = (s: number): number => {
        const p = points[s * 4 + at] as { x: number; y: number };
        return Math.hypot(p.x - label.x, p.y - label.y);
      };
      expect(from(series), String(label.value)).toBeLessThanOrEqual(from(1 - series) + 1);
    }
  });

  it('is never struck through by the zero line', () => {
    for (const label of labels) expect(Math.abs(label.y - axis)).toBeGreaterThan(5);
  });
});

describe('paired share charts', () => {
  const chart = (kind: string, x: number, categories: string[]) => ({
    type: 'chart',
    chart: kind,
    categories,
    series: [{ name: 'Share', values: categories.map((_, i) => i + 2) }],
    frame: { x, y: 120, w: 540, h: 480 },
  });
  const html = deckOf([
    chart('pie', 60, ['Direct', 'Partner', 'Online']),
    chart('doughnut', 660, ['Americas', 'Europe', 'Asia', 'Other']),
  ]);
  const plots = [...html.matchAll(/<svg class="ak-plot ak-plot--wide".*?<\/svg>/gs)].map(
    ([s]) => s,
  );
  const shape = (plot: string) => ({
    arc: /d="M([\d.]+,[\d.]+) A([\d.]+)/.exec(plot)?.slice(1),
    swatch: [...plot.matchAll(/<rect class="ak-chart-swatch [^>]*>/g)].map(([t]) => num(t, 'x'))[0],
    rows: [...plot.matchAll(/<rect class="ak-chart-swatch [^>]*>/g)].map(([t]) => num(t, 'y')),
    share: num(/<text class="ak-chart-share"[^>]*>/.exec(plot)?.[0] ?? '', 'x'),
  });

  it('share diameter, centre line, legend place and row pitch', () => {
    const [pie, ring] = plots.map(shape);
    expect(ring?.arc).toEqual(pie?.arc);
    expect(ring?.swatch).toBe(pie?.swatch);
    expect(ring?.rows.slice(0, 3)).toEqual(pie?.rows);
    expect(ring?.share).toBe(pie?.share);
    expect((pie?.share ?? 0) - (pie?.swatch ?? 0)).toBeLessThan(320);
  });
});

describe('series on a filled slide', () => {
  it('differ by 2:1 or by mark', () => {
    for (const [name, theme] of Object.entries(PRESETS)) {
      for (const tokens of [theme.light, theme.dark]) {
        for (const slide of ['accent', 'muted'] as const) {
          const set = seriesColors(rolesOn(fromTokens(tokens), slide));
          const [a = '', b = ''] = set.colors;
          expect(
            contrastRatio(a, b) >= 2 || set.marks[0] !== set.marks[1],
            `${name} ${slide}`,
          ).toBe(true);
        }
      }
    }
  });
});
