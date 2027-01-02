import { describe, expect, it } from 'vitest';
import { headingWidths } from '../../src/render/figure-widths.js';
import { joinFigureParts, statFit } from '../../src/render/long-text.js';

const face = (light: string, dark = light) =>
  headingWidths({ light: { 'font-heading': light }, dark: { 'font-heading': dark } } as never);

const fraunces = face('AK Fraunces, Georgia, serif');

const fitted = (...values: string[]) =>
  statFit(
    values.map((value) => ({ label: 'Figure', value })),
    fraunces,
  );

const size = (value: string): number => Number(/data-ak-em="(\d+)"/u.exec(value)?.[1] ?? 0);

describe('fitting long figures', () => {
  it('measures a figure grouped with no-break spaces as one run', () => {
    for (const space of ['\u00a0', '\u202f', '\u2007']) {
      const grouped = ['12', '500', '000,00'].join(space);
      const [value] = fitted(`${grouped}\u00a0€`).values;
      // Wider than its longest group of digits by far: it cannot wrap.
      expect(size(value as string), JSON.stringify(space)).toBeGreaterThan(20);
    }
    expect(fitted('12 500 000').values).toEqual(['']);
  });

  it('joins the digit groups of a spaced number and nothing else', () => {
    expect(joinFigureParts('1 250 000')).toBe('1\u00a0250\u00a0000');
    expect(joinFigureParts('1 200 of 1 500 checks')).toBe('1\u00a0200 of 1\u00a0500 checks');
    for (const plain of ['Q3 2026', 'In 2026 150 joined', '12 of 14', '3 1000', '47 min']) {
      expect(joinFigureParts(plain)).toBe(plain);
    }
  });

  it('holds a currency or percent sign with its number', () => {
    const held: Record<string, string> = {
      '12 500 000,00 €': '12\u00a0500\u00a0000,00\u00a0€',
      '€ 1 250 000': '€\u00a01\u00a0250\u00a0000',
      '62 %': '62\u00a0%',
      '% 62': '%\u00a062',
      'from $ 5 to $ -8': 'from $\u00a05 to $\u00a0-8',
      '4 ‰ of 5 €': '4\u00a0‰ of 5\u00a0€',
      // A sign that already closes a number does not also open the next.
      '5 € 10': '5\u00a0€ 10',
      '50 % 62': '50\u00a0% 62',
      'Save $ today': 'Save $ today',
    };
    for (const [value, joined] of Object.entries(held)) {
      expect(joinFigureParts(value), value).toBe(joined);
    }
  });

  it('sizes a phrase that holds a spaced number by its widest part', () => {
    const phrase = joinFigureParts('1 200 of 1 500 checks passed');
    const widest = Math.max(...phrase.split(' ').map((part) => size(fitted(part).values[0] ?? '')));
    expect(size(fitted(phrase).values[0] as string)).toBe(widest);
    // The phrase as one line would be several times as wide.
    expect(size(fitted(phrase.replaceAll(' ', '\u00a0')).values[0] as string)).toBeGreaterThan(
      widest * 2,
    );
  });

  it('names the width of the list only when a figure is fitted', () => {
    expect(fitted('$1,250,000', '60').list).toContain('data-ak-room="6"');
    const labelled = statFit([{ label: 'Internationalisation', value: '12' }], fraunces);
    expect(labelled.list).toContain('data-ak-fit');
    expect(labelled.list).not.toContain('data-ak-room');
    expect(fitted('60', '7').list).toBe('');
  });

  it('fits a short word that a narrow cell would split, as a phrase list', () => {
    for (const phrase of ['light + dark', '3.1 times', '$4 a month']) {
      const fit = fitted(phrase);
      expect(fit.list, phrase).toContain('data-ak-fit="phrase"');
      expect(size(fit.values[0] as string), phrase).toBeGreaterThan(0);
    }
    expect(fitted('47 min', '2 of 3', 'on + off').list).toBe('');
    // One long figure makes the whole list long.
    expect(fitted('$1,250,000', '3.1 times').list).toMatch(/^ data-ak-fit /u);
  });

  it('sets every value of a list at one size, worded ones too', () => {
    const grouped = joinFigureParts('12 500 000,00 €');
    const mixed = fitted('$1,250,000,000', grouped, '47 min', 'light + dark').values.map(size);
    expect(mixed[0]).toBeGreaterThan(20);
    expect(mixed).toEqual(mixed.map(() => mixed[0]));
    // A long worded value sets the size of short figures in turn.
    const [word, figure] = fitted('Recommended', '60').values.map(size);
    expect(word).toBeGreaterThan(20);
    expect(figure).toBe(word);
    // A value past the shared limit keeps its own size, so the rest stay readable.
    const [wide, first, second] = fitted('Internationalisation', '$1,250,000', '60').values.map(
      size,
    );
    expect(first).toBe(second);
    expect(wide).toBeGreaterThan(first as number);
  });

  it('uses the widths of a bundled face only when both schemes head with it', () => {
    expect(fraunces).toBeDefined();
    expect(face('AK Fraunces, serif', 'AK Geist, sans-serif')).toBeUndefined();
    expect(face('Georgia, serif')).toBeUndefined();
    // A face with no table is estimated wider than a bundled one.
    const items = [{ label: 'Reads', value: '$4,200,000' }];
    expect(size(statFit(items).values[0] as string)).toBeGreaterThan(
      size(statFit(items, fraunces).values[0] as string),
    );
  });
});
