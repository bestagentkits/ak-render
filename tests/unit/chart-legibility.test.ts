import { describe, expect, it } from 'vitest';
import { compile } from '../../src/render/render.js';

const chart = (kind: string, labels: string[], series: number[][], extra = ''): string => {
  const result = compile(`version: 1
meta:
  title: Hints
blocks:
  - type: chart
    kind: ${kind}
    title: Hints
    labels: [${labels.join(', ')}]
    series:
${series.map((values, index) => `      - label: S${index}\n        values: [${values.join(', ')}]`).join('\n')}
${extra}`);
  return /<figure class="ak-chart"[^>]*>/u.exec(result.html)?.[0] ?? '';
};

const months = (count: number): string[] => Array.from({ length: count }, (_, i) => `M${i + 1}`);
const values = (count: number): number[] => Array.from({ length: count }, (_, i) => 100 + i);

describe('chart legibility hints', () => {
  it('shows the values of a sparse chart and fits it to a phone', () => {
    const figure = chart('bar', months(3), [values(3)]);
    expect(figure).toContain('data-ak-labels="shown"');
    expect(figure).toContain('data-ak-fit="labels"');
  });

  it('leaves a dense chart to hover and scrolling', () => {
    const names = months(8).map((month) => `September-${month}`);
    const figure = chart('bar', names, [values(8), values(8), values(8)]);
    expect(figure).not.toContain('data-ak-labels');
    expect(figure).not.toContain('data-ak-fit');
  });

  it('labels only a lone line', () => {
    expect(chart('line', months(4), [values(4), values(4)])).not.toContain('data-ak-labels');
  });

  it('adds nothing to a chart with overlays', () => {
    const figure = chart(
      'line',
      months(4),
      [values(4)],
      '    markers:\n      - { x: M2, label: Launch }\n',
    );
    expect(figure).toContain('<figure');
    expect(figure).not.toContain('data-ak-labels');
    expect(figure).not.toContain('data-ak-fit');
  });
});

describe('KPI figure fitting', () => {
  const value = (text: string): string => {
    const { html } = compile(`version: 1
meta:
  title: Kpi
blocks:
  - type: kpi
    items:
      - { label: Figure, value: '${text}' }
`);
    return /<p class="ak-kpi-value"[^>]*>/u.exec(html)?.[0] ?? '';
  };

  it.each([3, 4, 5, 8, 12])('sizes a figure of %i characters to its card', (length) => {
    expect(value('1'.repeat(length))).toContain(`data-ak-len="${length}"`);
  });

  it('lets a phrase of thirteen characters wrap', () => {
    expect(value('1'.repeat(13))).not.toContain('data-ak-len');
  });

  it('counts a wide glyph for more than a digit', () => {
    expect(value('99.9%')).toContain('data-ak-len="6"');
  });
});
