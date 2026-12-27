import { describe, expect, it } from 'vitest';
import { numberMarks, toEnglishMarks, withMarks } from '../../src/data/number-marks.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { validateDeck } from '../../src/deck/validate.js';
import { compile } from '../../src/index.js';
import { slideDeck } from '../helpers/deck-slides.js';

const page = (blocks: unknown[], locale?: string, datasets?: unknown) =>
  compile({
    akRender: '1',
    meta: { title: 'Numbers', ...(locale === undefined ? {} : { locale }) },
    ...(datasets === undefined ? {} : { datasets }),
    blocks,
  });

const chart = {
  type: 'chart',
  kind: 'bar',
  labels: ['Q1', 'Q2'],
  series: [{ label: 'Sales', values: [1480, 12.5] }],
};

describe('number marks', () => {
  it('chooses marks from the language tag alone', () => {
    const marked = (lang: string | undefined) => withMarks('1,480.5', numberMarks(lang));
    for (const lang of ['vi', 'vi-VN', 'de', 'es-ES', 'pt-BR', 'it', 'id']) {
      expect(marked(lang), lang).toBe('1.480,5');
    }
    for (const lang of ['fr', 'fr-FR', 'pt-PT']) expect(marked(lang), lang).toBe('1\u00a0480,5');
    expect(marked('de-CH')).toBe('1\u2019480.5');
    for (const lang of [undefined, 'en', 'en-DE', 'es-MX', 'ja', 'zz']) {
      expect(marked(lang), String(lang)).toBe('1,480.5');
    }
  });

  it('reads a figure written in the language', () => {
    expect(toEnglishMarks('1.480,5 ms', numberMarks('vi'))).toBe('1,480.5 ms');
    expect(toEnglishMarks('1 480,5', numberMarks('fr'))).toBe('1,480.5');
  });
});

describe('a page in another language', () => {
  it('writes chart, table and filled figures with its marks', () => {
    const datasets = { sales: [{ region: 'North', amount: 1480.5 }] };
    const { html } = page(
      [
        chart,
        {
          type: 'kpi',
          items: [
            { label: 'Total', cite: { dataRef: 'sales', field: 'amount', format: 'number' } },
          ],
        },
        {
          type: 'data-table',
          dataRef: 'sales',
          columns: [{ key: 'region' }, { key: 'amount', format: 'number' }],
        },
        { type: 'kpi', items: [{ label: 'Written', value: '1,480 sold' }] },
      ],
      'vi',
      datasets,
    );
    expect(html).toContain('>1.480</text>');
    expect(html).toContain('>12,5</text>');
    expect(html).toContain('1.480,5');
    expect(html).not.toContain('1,480.5');
    // The sort key stays a machine number, and an authored string stays as written.
    expect(html).toContain('data-sort="1480.5"');
    expect(html).toContain('1,480 sold');
    expect(html).toContain('akOwn');
  });

  it('leaves an English page exactly as a page without a language', () => {
    const english = page([chart], 'en').html;
    expect(english).toBe(page([chart]).html);
    expect(english).toContain('>1,480</text>');
    expect(english).not.toContain('akOwn');
  });

  it('reads a typed straight apostrophe as the Swiss group mark', () => {
    const swiss = numberMarks('de-CH');
    expect(toEnglishMarks("1'480.5", swiss)).toBe('1,480.5');
    expect(toEnglishMarks('1\u2019480.5', swiss)).toBe('1,480.5');
  });

  it('never reads the digits after a leading zero as a group', () => {
    const vi = numberMarks('vi');
    expect(toEnglishMarks('0.125', vi)).toBe('0.125');
    expect(toEnglishMarks('-0.125', vi)).toBe('-0.125');
    expect(toEnglishMarks('10.125', vi)).toBe('10,125');
    expect(toEnglishMarks('1.000.480', vi)).toBe('1,000,480');
    for (const sep of [' ', '\u00a0', '\u202f']) {
      const text = ['T4', '0', '125'].join(sep);
      expect(toEnglishMarks(text, numberMarks('fr'))).toBe(text);
      expect(toEnglishMarks(['10', '000', '125'].join(sep), numberMarks('fr'))).toBe('10,000,125');
    }
    expect(toEnglishMarks('0 125', numberMarks('fr'))).toBe('0 125');
    expect(toEnglishMarks('10 000 000', numberMarks('fr'))).toBe('10,000,000');
    expect(toEnglishMarks('1 000 000', numberMarks('fr'))).toBe('1,000,000');
    expect(toEnglishMarks("CHF 1'000'480", numberMarks('de-CH'))).toBe('CHF 1,000,480');
  });

  it('accepts an authored cited figure written either way', () => {
    const datasets = { sales: [{ amount: 1480 }] };
    for (const value of ['1.480', '1480']) {
      const { warnings } = page(
        [
          {
            type: 'kpi',
            items: [{ label: 'Total', value, cite: { dataRef: 'sales', field: 'amount' } }],
          },
        ],
        'vi',
        datasets,
      );
      expect(
        warnings.filter((d) => d.details?.rule === 'kpi-cite'),
        value,
      ).toEqual([]);
    }
    const wrong = page(
      [
        {
          type: 'kpi',
          items: [{ label: 'Total', value: '1.580', cite: { dataRef: 'sales', field: 'amount' } }],
        },
      ],
      'vi',
      datasets,
    );
    expect(wrong.warnings.map((d) => d.details?.rule)).toContain('kpi-cite');
  });
});

describe('a deck in another language', () => {
  const object = {
    type: 'chart',
    slot: 'body',
    chart: 'column',
    categories: ['Q1'],
    series: [{ name: 'Sales', values: [1480] }],
  };
  const deck = (lang: string) => {
    const made = slideDeck('title-content', [{ type: 'text', slot: 'title', text: 'Bán' }, object]);
    return { ...made, meta: { ...made.meta, lang } };
  };

  it('writes chart figures with its marks', () => {
    const { html } = compileDeck(deck('vi'));
    expect(html).toContain('1.480');
    expect(html).not.toContain('1,480');
  });

  it('cannot have marks written into a chart', () => {
    const made = slideDeck('title-content', [{ ...object, marks: { group: 'x', decimal: 'y' } }]);
    expect(validateDeck(made).diagnostics.length).toBeGreaterThan(0);
  });
});
