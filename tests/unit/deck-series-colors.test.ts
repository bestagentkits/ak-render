import { describe, expect, it } from 'vitest';
import { resolveDeck } from '../../src/deck/geometry.js';
import { contrast, inkOn, slideColors, slideSeries } from '../../src/deck/pptx/color.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';
import {
  colorDistance,
  MIN_CONTRAST,
  MIN_DISTANCE,
  MIN_DISTANCE_COLOR_BLIND,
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

const shortPairs = (colors: readonly string[]): string[] =>
  colors.flatMap((a, i) =>
    colors.slice(i + 1).flatMap((b, j) => {
      const { full, blind } = colorDistance(a, b);
      return full >= MIN_DISTANCE && blind >= MIN_DISTANCE_COLOR_BLIND
        ? []
        : [`${i + 1}/${i + j + 2} ${full.toFixed(1)}/${blind.toFixed(1)}`];
    }),
  );

/**
 * Slide backgrounds too strong to hold eight colours that far apart. Every
 * colour there is still readable; legend order and value labels tell them apart.
 */
const SHORT = [
  'editorial light muted',
  'editorial light accent',
  'newspaper dark muted',
  'paper-ink light muted',
  'paper-ink dark accent',
  'swiss-clean dark accent',
  'warm-signal light muted',
  'warm-signal light accent',
];

describe('deck series colours', () => {
  it('holds the thresholds it states', () => {
    expect([MIN_CONTRAST, MIN_DISTANCE, MIN_DISTANCE_COLOR_BLIND, SERIES_COUNT]).toEqual([
      3, 12, 8, 8,
    ]);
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

  it('stays readable on every slide background, and names those that crowd', () => {
    const short: string[] = [];
    for (const theme of presetNames()) {
      for (const scheme of ['light', 'dark'] as const) {
        const colors = themeColors(theme, scheme);
        for (const slide of COLOR_ROLES) {
          const roles = rolesOn(colors, slide);
          const series = seriesColors(roles).colors;
          for (const color of series) {
            const where = `${theme} ${scheme} ${slide} ${color}`;
            expect(seriesContrast(color, roles.background), where).toBeGreaterThanOrEqual(3);
          }
          expect(new Set(series).size, `${theme} ${scheme} ${slide}`).toBe(SERIES_COUNT);
          if (shortPairs(series).length > 0) short.push(`${theme} ${scheme} ${slide}`);
        }
      }
    }
    expect(short).toEqual(SHORT);
  }, 300_000);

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
