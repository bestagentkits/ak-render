import { describe, expect, it } from 'vitest';
import { validate } from '../../src/index.js';
import { wrapText } from '../../src/render/chart-compact.js';
import { clipText } from '../../src/render/chart-svg-parts.js';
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

describe('a bar that reaches the floor of the plot', () => {
  const figures = (values: number[]) => {
    const { html } = compile(
      `version: 1\nmeta: { title: Floor }\nblocks:\n  - { type: chart, kind: bar, labels: [A, B], series: [{ label: Net, values: [${values.join(', ')}] }] }\n`,
    );
    const wide = /<svg viewBox="[^"]*"[\s\S]*?<\/svg>/u.exec(html)?.[0] ?? '';
    const [, category] =
      /<text class="ak-chart-label" x="[\d.]+" y="([\d.]+)" text-anchor="middle">A</u.exec(wide) ??
      [];
    const [, value] =
      /<text class="ak-chart-value[^"]*" x="[\d.]+" y="([\d.]+)"[^>]*>-/u.exec(wide) ?? [];
    return { category: Number(category), value: Number(value) };
  };

  it('keeps its figure clear of the category label', () => {
    for (const values of [
      [-6000, 1800],
      [-5900, 1800],
    ]) {
      const { category, value } = figures(values);
      // A line of chart text is about twelve units.
      expect(category - value, String(values)).toBeGreaterThanOrEqual(12);
    }
  });

  it('writes the figure under a bar that stops short of it', () => {
    expect(figures([-4200, 1800]).value).toBeCloseTo(264 - (1800 / 6000) * 60 + 14, -2);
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
    expect(value('a'.repeat(13))).not.toContain('data-ak-len');
  });

  it.each(['1.250.000.000 ₫', 'US$ 12,480,000.50', '1 250 000 000 ₫'])(
    'keeps the long figure %s on one line',
    (figure) => {
      const paragraph = value(figure);
      expect(paragraph).toContain('data-ak-len=');
      expect(paragraph).not.toContain('data-ak-wrap');
    },
  );

  it('wraps a sentence with figures between words, never inside a number', () => {
    const { html } = compile(`version: 1
meta: { title: Phrase }
blocks:
  - type: kpi
    items:
      - { label: Figure, value: '3 of 5 regions live' }
`);
    expect(html).toContain(
      '<span class="ak-kpi-num">3</span> of <span class="ak-kpi-num">5</span> regions live</p>',
    );
  });

  const sizes = (...values: string[]): string[] => {
    const items = values.map((item) => `      - { label: Figure, value: '${item}' }`).join('\n');
    const { html } = compile(
      `version: 1\nmeta: { title: Sizes }\nblocks:\n  - type: kpi\n    items:\n${items}\n`,
    );
    return [...html.matchAll(/<p class="ak-kpi-value"(?: data-ak-len="(\d+)")?/gu)].map(
      (match) => match[1] ?? '',
    );
  };

  it('shrinks only the very long figure of a row, not its neighbours', () => {
    expect(sizes('128', '1'.repeat(30), '4.8%')).toEqual(['5', '32', '5']);
    expect(sizes('1'.repeat(23), '1'.repeat(40), '42')).toEqual(['24', '40', '2']);
  });

  it('keeps one size across figures of ordinary length', () => {
    expect(sizes('128', '1'.repeat(14))).toEqual(['14', '14']);
  });

  it('counts a wide glyph for more than a digit', () => {
    expect(value('99.9%')).toContain('data-ak-len="6"');
  });
});

describe('text past the edge of a drawing', () => {
  const svg = (heights: number[]): string => {
    const { html } = compile(`version: 1
meta: { title: Gutter }
blocks:
  - type: chart
    kind: bar
    title: Gutter
    labels: [A, B]
    series:
      - label: S
        values: [${heights.join(', ')}]
`);
    const figure = /<figure class="ak-chart"[^>]*>/u.exec(html)?.[0] ?? '';
    return `${figure}${/<svg viewBox="[^"]*"/u.exec(html)?.[0] ?? ''}`;
  };

  it('pads a phone drawing for value ticks wider than the gutter', () => {
    // "30,000" at the phone size is 94 units wide; the ticks end at x=48.
    expect(svg([22000, 14000])).toContain('data-ak-room-start="3"');
    expect(svg([22, 14])).not.toContain('data-ak-room');
  });

  it('widens the view box for ticks too long for any screen', () => {
    expect(svg([22000, 14000])).toContain('viewBox="0 0 800 300"');
    expect(svg([999999999999, 1])).toMatch(/viewBox="-\d+ 0 \d+ 300"/u);
  });
});

describe('long category names on the wide drawing', () => {
  const names = (labels: string[]): string[] => {
    const { html } = compile(
      `version: 1\nmeta: { title: Names }\nblocks:\n  - { type: chart, kind: bar, labels: [${labels.join(', ')}], series: [{ label: Net, values: [${labels.map((_, i) => i + 1).join(', ')}] }] }\n`,
    );
    const wide = /<svg viewBox="[^"]*"[\s\S]*?<\/svg>/u.exec(html)?.[0] ?? '';
    return [
      ...wide.matchAll(/<text class="ak-chart-label"[^>]*text-anchor="middle">([^<]*)</gu),
    ].map((match) => match[1] as string);
  };

  it('are clipped only where neighbours would run into each other', () => {
    const long = Array.from({ length: 5 }, (_, i) => `Department of regional operations ${i}`);
    for (const name of names(long)) expect(name).toMatch(/…$/u);
  });

  it('stay whole when they fit, however long one of them is', () => {
    const lone = ['Department of regional operations', 'Department of customer care'];
    expect(names(lone)).toEqual(lone);
  });
});

describe('a donut or pie with a value below zero', () => {
  const warnings = (kind: string, values: number[]) =>
    validate(
      `version: 1\nmeta: { title: Parts }\nblocks:\n  - { type: chart, kind: ${kind}, labels: [A, B, C], series: [{ label: Net, values: [${values.join(', ')}] }] }\n`,
    )
      .diagnostics.filter((item) => item.severity === 'warning')
      .map((item) => item.message);

  it('says the value is left out', () => {
    expect(warnings('donut', [60, 30, -20])).toContainEqual(
      expect.stringContaining('left out of the slices and the total'),
    );
    expect(warnings('pie', [60, 30, -20]).join()).toMatch(/left out of the slices$/u);
    expect(warnings('donut', [60, 30, 20]).join()).not.toContain('below zero');
  });
});

describe('clipping only what collides', () => {
  const names = (labels: string[]): string[] => {
    const { html } = compile(
      `version: 1\nmeta: { title: Names }\nblocks:\n  - { type: chart, kind: bar, labels: [${labels.map((label) => JSON.stringify(label)).join(', ')}], series: [{ label: Net, values: [${labels.map((_, i) => i + 1).join(', ')}] }] }\n`,
    );
    const wide = /<svg viewBox="[^"]*"[\s\S]*?<\/svg>/u.exec(html)?.[0] ?? '';
    return [
      ...wide.matchAll(/<text class="ak-chart-label"[^>]*text-anchor="middle">([^<]*)</gu),
    ].map((match) => match[1] as string);
  };

  it('leaves a label that reaches no neighbour whole', () => {
    const labels = [
      'Chăm sóc khách hàng doanh nghiệp',
      'Phát triển sản phẩm',
      'Vận hành hệ thống',
      'Tài chính kế toán',
      'Nhân sự',
      'Pháp chế và tuân thủ',
    ];
    const shown = names(labels);
    expect(shown[0]).toMatch(/…$/u);
    expect(shown.slice(2)).toEqual(labels.slice(2));
  });

  it('measures decomposed Vietnamese as the letters a reader sees', () => {
    const labels = Array.from({ length: 5 }, (_, i) => `Chăm sóc khách hàng ${i}`);
    expect(names(labels)).toEqual(labels);
    const decomposed = labels.map((label) => label.normalize('NFD'));
    expect(names(decomposed).join()).not.toContain('…');
  });
});

describe('cutting text', () => {
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
  const family = '👨‍👩‍👧';

  it('never splits an emoji or a letter from its marks', () => {
    for (let max = 1; max < 16; max += 1) {
      const clipped = clipText(`ab${family}${family}ế`.normalize('NFD'), max);
      expect(clipped).not.toMatch(lone);
      expect(clipped.replaceAll(family, '')).not.toMatch(/[\u200d👨👩👧]/u);
    }
  });

  it('wraps a long word between whole characters', () => {
    const word = `a${family.repeat(12)}🇻🇳🇻🇳`;
    const lines = wrapText(word, 90, 9);
    expect(lines.join('')).toBe(word);
    for (const line of lines) {
      expect(line).not.toMatch(lone);
      expect(line.replaceAll(family, '').replaceAll('🇻🇳', '')).toMatch(/^a?$/u);
    }
  });
});

describe('markers that stand close on a wide chart', () => {
  const heights = (markers: string): string[] => {
    const { html } = compile(
      `version: 1\nmeta: { title: Marks }\nblocks:\n  - { type: chart, kind: line, labels: [Jan, Feb, Mar, Apr, May, Jun], series: [{ label: Net, values: [1, 2, 3, 4, 5, 6] }], markers: [${markers}] }\n`,
    );
    const wide = /<svg viewBox="[^"]*"[\s\S]*?<\/svg>/u.exec(html)?.[0] ?? '';
    return [...wide.matchAll(/<text class="ak-chart-marker-label" x="[\d.]+" y="([\d.]+)"/gu)].map(
      (match) => match[1] as string,
    );
  };

  it('put their labels on separate lines', () => {
    const [first, second] = heights(
      '{ x: Feb, label: Public launch of the new plan }, { x: Mar, label: Price change }',
    );
    expect(first).not.toBe(second);
  });

  it('share the top line when the labels fit', () => {
    const [first, second] = heights('{ x: Jan, label: Launch }, { x: Apr, label: Price }');
    expect(first).toBe(second);
  });
});
