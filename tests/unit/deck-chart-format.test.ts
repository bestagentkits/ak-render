import { describe, expect, it } from 'vitest';
import { formatValue, tickFormat, valueNumberFormat } from '../../src/deck/chart-format.js';
import { fitLabel, omittedLabelFinding, slideChart } from '../../src/deck/html/charts.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { textWidth } from '../../src/deck/html/fit.js';
import { validateDeck } from '../../src/deck/validate.js';
import { niceBounds } from '../../src/render/chart-scales.js';

const chart = (kind: 'column' | 'line' | 'area' | 'pie' | 'doughnut', values: number[]) => ({
  type: 'chart' as const,
  chart: kind,
  categories: values.map((_, i) => `C${i + 1}`),
  series: [{ name: 'S', values }],
});

const box = { w: 1120, h: 500 };
const wide = (html: string): string => html.split('ak-plot--compact')[0] as string;
const written = (html: string): string[] =>
  [...wide(html).matchAll(/class="ak-chart-value"[^>]*>([^<]*)</gu)].map((m) => m[1] as string);

describe('slide chart numbers', () => {
  it('keeps small values apart and above zero', () => {
    for (const values of [
      [0.001, 0.002, 0.0035],
      [1e-9, 2e-9, 3e-9],
    ]) {
      const shown = written(slideChart(chart('column', values), 'c', box).html);
      expect(shown).toEqual(values.map((value) => formatValue(value)));
      expect(new Set(shown).size).toBe(3);
      expect(shown).not.toContain('0');
      const bounds = niceBounds([{ label: 'S', values }]);
      const { format } = tickFormat(bounds);
      const ticks = [0, 1, 2].map((i) => format(bounds.min + i * bounds.step));
      expect(new Set(ticks).size).toBe(3);
    }
    expect(valueNumberFormat(0.0035)).toBe('#,##0.0000');
    expect(valueNumberFormat(2e-9)).toBe('0E+0');
  });

  it('writes large ticks in a stated unit', () => {
    const millions = tickFormat({ min: 0, max: 1_500_000, step: 500_000 });
    expect(millions.format(1_500_000)).toBe('1.5M');
    expect(millions.numberFormat).toBe('#,##0.0,,"M";-#,##0.0,,"M";0');
    expect(tickFormat({ min: 0, max: 4e9, step: 1e9 }).format(4e9)).toBe('4B');
    expect(tickFormat({ min: 0, max: 4e15, step: 1e15 }).format(3e15)).toBe('3e+15');
  });
});

describe('slide chart value labels', () => {
  it('draws the last point of a line and an area', () => {
    for (const kind of ['line', 'area'] as const) {
      for (const values of [
        [0, 0, 100],
        [-10, -20, -15, -30],
        [1000.1, 1000.2, 1000.3],
      ]) {
        const { html, issues } = slideChart(chart(kind, values), 'c', box);
        expect(written(html), `${kind} ${values}`).toHaveLength(values.length);
        expect(issues.omitted).toEqual([]);
      }
    }
  });

  it('reports each value it cannot write, by series and category', () => {
    const values = Array.from({ length: 30 }, (_, i) => 1_234_567 + i);
    const { html, issues } = slideChart(chart('column', values), 'c', box);
    expect(written(html).length + issues.omitted.length).toBe(30);
    expect(issues.omitted[0]).toMatchObject({ series: 'S' });
    const finding = omittedLabelFinding(issues, { path: 'p', nodeId: 'n', slide: 's' });
    expect(finding?.details?.rule).toBe('deck/chart-label-omitted');
    expect(finding?.message).toContain('value labels are left out');
    expect(finding?.message).toContain('S at C');
  });

  it('wraps month names before it thins them', () => {
    const months = Array.from({ length: 18 }, (_, i) => `Jan ${2000 + i}`);
    const { issues } = slideChart(
      {
        ...chart(
          'column',
          months.map(() => 5),
        ),
        categories: months,
      },
      'c',
      box,
    );
    expect(issues.dense).toBe(false);
  });

  it('breaks a very long word in a number of measurements that grows with its length', () => {
    const measured = (length: number): number => {
      let characters = 0;
      const { lines } = fitLabel('x'.repeat(length), 300, 18, 3, (text) => {
        characters += text.length;
        return textWidth(text);
      });
      expect(lines).toHaveLength(3);
      return characters;
    };
    expect(measured(64_000)).toBeLessThan(measured(4_000) * 24);
    expect(measured(64_000)).toBeLessThan(64_000 * 4);
  });
});

describe('pie and doughnut values', () => {
  const problems = (kind: 'pie' | 'doughnut', values: number[]) =>
    validateDeck({
      kind: 'deck',
      version: 1,
      meta: { title: 'P' },
      slides: [
        {
          layout: 'blank',
          objects: [{ ...chart(kind, values), frame: { x: 0, y: 0, w: 600, h: 400 } }],
        },
      ],
    }).diagnostics.filter((d) => d.details?.rule === 'deck/chart-values');

  it.each(['pie', 'doughnut'] as const)('refuses negative or all-zero %s data', (kind) => {
    for (const values of [
      [60, -40, 10],
      [0, 0],
    ]) {
      const [finding] = problems(kind, values);
      expect(finding?.severity).toBe('error');
      expect(finding?.message).toContain('"bar"');
    }
    expect(problems(kind, [0, 3])).toEqual([]);
  });
});

describe('a value label the web deck leaves out', () => {
  it('is reported by the compiler as a warning', () => {
    const categories = Array.from({ length: 30 }, (_, i) => `C${i}`);
    const deck = {
      kind: 'deck',
      version: 1,
      meta: { title: 'Labels' },
      slides: [
        {
          id: 'a',
          layout: 'title-content',
          objects: [
            { type: 'text', text: 'Title' },
            {
              type: 'chart',
              chart: 'column',
              categories,
              series: [{ name: 'S', values: categories.map((_, i) => 1_234_567 + i) }],
            },
          ],
        },
      ],
    };
    const { diagnostics } = compileDeck(deck, { allowOverflow: true });
    const found = diagnostics.filter((d) => d.details?.rule === 'deck/chart-label-omitted');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'warning', path: 'slides[0].objects[1]' });
  });
});
