import { describe, expect, it } from 'vitest';
import { resolveDeck } from '../../src/deck/geometry.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { contrast, inkOn, slideColors, slideSeries } from '../../src/deck/pptx/color.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';
import {
  colorDistance,
  difference2000,
  MIN_CONTRAST,
  MIN_DIFFERENCE,
  MIN_DISTANCE,
  MIN_DISTANCE_COLOR_BLIND,
  markInk,
  rolesOn,
  SERIES_COUNT,
  seriesColors,
  seriesContrast,
  seriesSlot,
} from '../../src/deck/series-colors.js';
import { COLOR_ROLES, type ColorRole } from '../../src/deck/types.js';
import { presetNames } from '../../src/theme/presets.js';

const deck = (theme: string, background = 'background') => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'T' },
  theme: { preset: theme },
  slides: [{ id: 's', layout: 'blank', background, objects: [] }],
});

const BACKGROUNDS: ColorRole[] = ['background', 'accent', 'muted', 'text'];

const themeColors = (theme: string, scheme: 'light' | 'dark') =>
  resolveDeck(deck(theme) as never).theme[scheme] as unknown as Record<ColorRole, string>;

const falls = (a: string, b: string): boolean => {
  const { full, blind, difference } = colorDistance(a, b);
  return full < MIN_DISTANCE || blind < MIN_DISTANCE_COLOR_BLIND || difference < MIN_DIFFERENCE;
};

const shortPairs = (colors: readonly string[]): string[] =>
  colors.flatMap((a, i) =>
    colors.slice(i + 1).flatMap((b, j) => (falls(a, b) ? [`${i + 1}/${i + j + 2}`] : [])),
  );

describe('deck series colours', () => {
  it('holds the thresholds it states', () => {
    expect([MIN_CONTRAST, MIN_DISTANCE, MIN_DISTANCE_COLOR_BLIND, MIN_DIFFERENCE]).toEqual([
      3, 12, 8, 10,
    ]);
    expect(SERIES_COUNT).toBe(8);
  });

  it('measures CIEDE2000 as published', () => {
    // Pairs from the Sharma, Wu and Dalal test data.
    expect(difference2000([50, 2.6772, -79.7751], [50, 0, -82.7485])).toBeCloseTo(2.0425, 4);
    expect(difference2000([50, 2.5, 0], [73, 25, -18])).toBeCloseTo(27.1492, 4);
    expect(difference2000([2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514])).toBeCloseTo(
      0.9082,
      4,
    );
    // Near black, where the other distance is generous.
    const near = colorDistance('#0a0a0a', '#000000');
    expect(near.full).toBeGreaterThan(MIN_DISTANCE);
    expect(near.difference).toBeLessThan(3);
  });

  it('separates all eight on the page and card colours of every theme and scheme', () => {
    for (const theme of presetNames()) {
      for (const scheme of ['light', 'dark'] as const) {
        const colors = themeColors(theme, scheme);
        for (const slide of ['background', 'surface'] as const) {
          const roles = rolesOn(colors, slide);
          const series = seriesColors(roles).colors;
          const where = `${theme} ${scheme} ${slide}`;
          expect(series, where).toHaveLength(SERIES_COUNT);
          expect(shortPairs(series), where).toEqual([]);
          for (const color of series) {
            expect(seriesContrast(color, roles.background), where).toBeGreaterThanOrEqual(3);
          }
        }
        // The first series is the accent.
        expect(seriesColors(rolesOn(colors, 'background')).colors[0]).toBe(
          colors.accent.toLowerCase(),
        );
      }
    }
  }, 120_000);

  it('tells every pair of 2 to 8 series apart, by colour or by a mark', () => {
    const wrong: string[] = [];
    let marked = 0;
    for (const theme of presetNames()) {
      for (const scheme of ['light', 'dark'] as const) {
        const colors = themeColors(theme, scheme);
        for (const slide of COLOR_ROLES) {
          const roles = rolesOn(colors, slide);
          const { colors: series, marks } = seriesColors(roles);
          const where = `${theme} ${scheme} ${slide}`;
          for (const color of series) {
            expect(seriesContrast(color, roles.background), where).toBeGreaterThanOrEqual(3);
          }
          expect(new Set(series).size, where).toBe(SERIES_COUNT);
          for (let count = 2; count <= SERIES_COUNT; count += 1) {
            for (let a = 0; a < count; a += 1) {
              for (let b = a + 1; b < count; b += 1) {
                const [one, two] = [series[a] as string, series[b] as string];
                if (marks[a] === marks[b] && falls(one, two)) {
                  wrong.push(`${where} ${count}: ${a + 1}/${b + 1}`);
                }
              }
            }
          }
          if (marks.some((mark) => mark > 0)) marked += 1;
          else expect(shortPairs(series), where).toEqual([]);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(marked).toBeGreaterThan(0);
  }, 300_000);

  it('gives a crowded series the same mark in the web deck and the PowerPoint file', () => {
    const input = deck('editorial', 'accent');
    const { marks, colors } = seriesColors(rolesOn(themeColors('editorial', 'light'), 'accent'));
    const first = marks.findIndex((mark) => mark > 0);
    expect(first).toBeGreaterThan(0);
    const names = colors.map((_, i) => `s${i}`);
    (input.slides[0] as { objects: unknown[] }).objects = [
      {
        type: 'chart',
        chart: 'column',
        categories: ['a'],
        series: names.map((name) => ({ name, values: [1] })),
        frame: { x: 0, y: 0, w: 1100, h: 600 },
      },
    ];
    const file = new TextDecoder().decode(exportDeckPptx(input).bytes);
    const dashes = [...file.matchAll(/<a:prstDash val="(\w+)"\/>/gu)].length;
    expect(dashes).toBeGreaterThanOrEqual(marks.filter((mark) => mark > 0).length);
    const ink = markInk(colors[first] as string);
    const html = compileDeck(input).html;
    expect(html).toContain(`--ak-series-ink-${first}:${ink}`);
    expect(file).toContain(
      `<a:srgbClr val="${ink.slice(1).toUpperCase()}"/></a:solidFill><a:prstDash`,
    );
  });

  it('does not give the third series a shade of the first one', () => {
    /** Degrees between the hues of two `#rrggbb` colours. */
    const turn = (a: string, b: string): number => {
      const hue = (color: string): number => {
        const [r, g, blue] = [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16));
        return (
          (Math.atan2(
            Math.sqrt(3) * ((g as number) - (blue as number)),
            2 * (r as number) - (g as number) - (blue as number),
          ) *
            180) /
          Math.PI
        );
      };
      const apart = Math.abs(hue(a) - hue(b));
      return Math.min(apart, 360 - apart);
    };
    for (const theme of presetNames()) {
      for (const scheme of ['light', 'dark'] as const) {
        const [first, , third] = seriesColors(rolesOn(themeColors(theme, scheme), 'background'))
          .colors as [string, string, string];
        expect(turn(first, third), `${theme} ${scheme}`).toBeGreaterThan(20);
      }
    }
  }, 120_000);

  it('never gives the last slice of a pie the colour of the first', () => {
    for (let total = 2; total <= 50; total += 1) {
      expect(seriesSlot(total - 1, total), String(total)).not.toBe(seriesSlot(0, total));
    }
  });

  it('gives every label on a fill 4.5:1, for every theme, scheme and background', () => {
    for (const theme of presetNames()) {
      const resolved = resolveDeck(deck(theme) as never).theme;
      for (const scheme of ['light', 'dark'] as const) {
        for (const background of BACKGROUNDS) {
          const { palette } = slideColors(background, resolved[scheme]);
          for (const fill of slideSeries(palette)) {
            const where = `${theme} ${scheme} ${background} ${fill}`;
            expect(contrast(inkOn(fill, palette), fill), where).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
  });

  it('keeps the roles that share no accent slot as their own colour', () => {
    const shape = (color: string) => ({
      type: 'shape',
      shape: 'rect',
      fill: color,
      frame: { x: 0, y: 0, w: 100, h: 100 },
    });
    const input = deck('editorial');
    const roles = ['info', 'warning', 'border', 'success', 'danger'];
    (input.slides[0] as { objects: unknown[] }).objects = roles.map(shape);
    const result = exportDeckPptx(input);
    const text = new TextDecoder().decode(result.bytes as Uint8Array);
    for (const hex of ['1F4E79', '8A6100', 'E0D9C8']) {
      expect(text).toContain(`<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`);
    }
    // An accent slot stands for a role only where the series colour is that role.
    const slot = (n: number) =>
      new RegExp(`<a:accent${n}><a:srgbClr val="(\\w{6})"`, 'u').exec(text)?.[1];
    for (const [n, hex] of [
      [3, themeColors('editorial', 'light').success],
      [5, themeColors('editorial', 'light').danger],
    ] as const) {
      const value = hex.slice(1).toUpperCase();
      const used = slot(n) === value ? `schemeClr val="accent${n}"` : `srgbClr val="${value}"`;
      expect(text).toContain(`<a:solidFill><a:${used}/></a:solidFill>`);
    }
    expect(text).not.toContain('<a:schemeClr val="accent2"/>');
    expect(text).not.toContain('<a:schemeClr val="accent4"/>');
    expect(text).not.toContain('<a:schemeClr val="accent6"/>');
  });
});
