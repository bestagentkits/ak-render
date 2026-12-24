/**
 * Deck colours as Office theme colours, so a recoloured Office theme recolours
 * the deck. The six accents are the first six chart series colours, which lets a
 * series added in PowerPoint keep the palette. Roles without a slot of their own are
 * written literally.
 */

import { accentOn, INVERTED } from '../accent-ink.js';
import { markInk, rolesOn, seriesColors, seriesSlot } from '../series-colors.js';
import { textInk } from '../text-ink.js';
import type { ColorRole } from '../types.js';

export type Palette = Record<ColorRole, string> & {
  /** Roles that stand in for others on a slide with a strong background. */
  remap?: Partial<Record<ColorRole, ColorRole>>;
  /** The slide background a chart on this slide is drawn over. */
  slide?: ColorRole;
  /** The accent where the theme's own cannot be read on this slide, as `#rrggbb`. */
  accentInk?: string;
  /** Muted and accent words where the theme's own colour is not used: `#rrggbb` or `text`. */
  ink?: Partial<Record<'muted' | 'accent', string>>;
};

const SLOTS: Readonly<Partial<Record<ColorRole, string>>> = {
  text: 'dk1',
  background: 'lt1',
  muted: 'dk2',
  surface: 'lt2',
  accent: 'accent1',
  success: 'accent3',
  danger: 'accent5',
};

/** Six hex digits from `#rgb`, `#rrggbb` or either with alpha. */
export function hex(color: string): string {
  const digits = color.replace('#', '');
  const full = digits.length <= 4 ? [...digits].map((d) => d + d).join('') : digits;
  return full.slice(0, 6).toUpperCase().padEnd(6, '0');
}

const full = (color: string): string => `#${hex(color).toLowerCase()}`;

export function colorXml(named: ColorRole, palette: Palette): string {
  if (named === 'accent' && palette.accentInk !== undefined) {
    return `<a:srgbClr val="${hex(palette.accentInk)}"/>`;
  }
  const role = palette.remap?.[named] ?? named;
  let slot = SLOTS[role];
  // An accent slot holds a series colour; it stands for a role only if equal.
  const accent = slot?.startsWith('accent') ? Number(slot.slice(6)) : 0;
  if (accent > 1 && themeSeries(palette)[accent - 1] !== full(palette[role])) slot = undefined;
  return slot === undefined
    ? `<a:srgbClr val="${hex(palette[role])}"/>`
    : `<a:schemeClr val="${slot}"/>`;
}

/** The colour `colorXml` draws for a role, as six hex digits. */
export function shownHex(named: ColorRole, palette: Palette): string {
  if (named === 'accent' && palette.accentInk !== undefined) return hex(palette.accentInk);
  return hex(palette[palette.remap?.[named] ?? named]);
}

/**
 * The colour of words in a role. Fills and lines keep `colorXml`: only what is
 * read has to reach the contrast of text.
 */
export function textColorXml(role: ColorRole, palette: Palette): string {
  const ink = role === 'muted' || role === 'accent' ? palette.ink?.[role] : undefined;
  if (ink !== undefined) {
    return ink === 'text' ? colorXml('text', palette) : `<a:srgbClr val="${hex(ink)}"/>`;
  }
  // Muted words on a text-coloured slide take the colour behind it, as on the web.
  const turned = role === 'muted' && palette.slide === 'text' && palette.remap?.muted;
  return colorXml(turned ? 'text' : role, palette);
}

const roleColors = (palette: Palette): Record<ColorRole, string> =>
  Object.fromEntries(
    Object.entries(palette)
      .filter(([role, value]) => typeof value === 'string' && role !== 'slide')
      .map(([role, value]) => [role, full(value as string)]),
  ) as Record<ColorRole, string>;

/** `palette` with the word colours of something drawn on `on`. */
function inked(palette: Palette, on: ColorRole): Palette {
  const { ink: _other, ...own } = palette;
  const colors = roleColors(own);
  const muted = textInk(colors, on, 'muted');
  const accent = textInk(colors, on, 'accent');
  if (muted === undefined && accent === undefined) return own;
  return {
    ...own,
    ink: {
      ...(muted === undefined ? {} : { muted }),
      ...(accent === undefined ? {} : { accent }),
    },
  };
}

export function fillXml(role: ColorRole | 'none', palette: Palette): string {
  return role === 'none' ? '<a:noFill/>' : `<a:solidFill>${colorXml(role, palette)}</a:solidFill>`;
}

/** `width` is in stage units. */
export function lineXml(
  role: ColorRole | 'none',
  width: number,
  palette: Palette,
  extra = '',
): string {
  if (role === 'none' || width <= 0) return '<a:ln><a:noFill/></a:ln>';
  return `<a:ln w="${Math.round(width * 9525)}">${fillXml(role, palette)}${extra}</a:ln>`;
}

const TINTED: readonly ColorRole[] = ['info', 'success', 'warning', 'danger'];

/**
 * The background fill and palette of one slide, matching the web adapter:
 * status colours are a light tint, and on accent, muted or text backgrounds
 * the foreground roles flip so everything stays readable.
 */
export function slideColors(
  background: ColorRole,
  palette: Palette,
): { fill: string | undefined; under: string; palette: Palette } {
  // `under` is the colour of the slide itself, as six hex digits.
  const under = hex(palette[background]);
  if (background === 'background') {
    return { fill: undefined, under, palette: inked(palette, background) };
  }
  if (TINTED.includes(background)) {
    const tint = hex(palette[background]);
    const base = hex(palette.background);
    const mixed = [0, 2, 4]
      .map((at) => {
        const a = Number.parseInt(tint.slice(at, at + 2), 16);
        const b = Number.parseInt(base.slice(at, at + 2), 16);
        return Math.round(a * 0.14 + b * 0.86)
          .toString(16)
          .padStart(2, '0');
      })
      .join('');
    return {
      fill: `<a:solidFill><a:srgbClr val="${mixed.toUpperCase()}"/></a:solidFill>`,
      under: mixed.toUpperCase(),
      palette: inked({ ...palette, slide: background }, background),
    };
  }
  const fill = fillXml(background, palette);
  if (INVERTED.includes(background)) {
    const roles = Object.fromEntries(
      Object.entries(palette)
        .filter(([, value]) => typeof value === 'string')
        .map(([role, value]) => [role, full(value as string)]),
    ) as Record<ColorRole, string>;
    const ink = accentOn(roles, background);
    const usual = roles[background === 'text' ? 'accent' : 'accent-contrast'];
    if (ink !== usual) palette = { ...palette, accentInk: ink };
  }
  if (background === 'accent' || background === 'muted') {
    const on = 'accent-contrast' as const;
    return {
      fill,
      under,
      palette: {
        ...palette,
        slide: background,
        remap: { text: on, muted: on, accent: on, [on]: background },
      },
    };
  }
  if (background === 'text') {
    // What is written on an accent fill takes the colour behind the slide.
    const remap = { text: 'background', muted: 'border', 'accent-contrast': 'text' } as const;
    return { fill, under, palette: { ...palette, slide: background, remap } };
  }
  return { fill, under, palette: inked({ ...palette, slide: background }, background) };
}

/**
 * The palette a shape's fill and stroke are painted with, as the web deck paints
 * them. A turned slide changes the roles written on it, never the theme's
 * contrast colour, which would then be the colour of the slide itself.
 */
export function shapePalette(palette: Palette): Palette {
  const { slide } = palette;
  if (slide === undefined || !INVERTED.includes(slide)) return palette;
  const { 'accent-contrast': _own, ...remap } = palette.remap ?? {};
  const muted = slide === 'text' ? { muted: 'background' as const } : {};
  return { ...palette, remap: { ...remap, ...muted } };
}

/**
 * The theme's own colours, for what is written on a box with its own surface:
 * a card, or the page-coloured panel behind a table.
 */
export function ownSurface(palette: Palette, surface: ColorRole = 'surface'): Palette {
  const { remap: _remap, accentInk: _ink, ...own } = palette;
  return inked(own, surface);
}

/** `colorXml` at an opacity in percent. */
export function alphaColorXml(role: ColorRole, palette: Palette, alpha: number): string {
  const xml = colorXml(role, palette);
  if (alpha === 100) return xml;
  const tag = xml.slice(1, xml.indexOf(' '));
  return `${xml.slice(0, -2)}><a:alpha val="${alpha * 1000}"/></${tag}>`;
}

const seriesOn = (palette: Palette, slide: ColorRole): string[] => {
  const colors = Object.fromEntries(
    Object.entries(palette)
      .filter(([, value]) => typeof value === 'string')
      .map(([role, value]) => [role, full(value as string)]),
  ) as Record<ColorRole, string>;
  return seriesColors(rolesOn(colors, slide)).colors;
};

/** The colours the theme's accents hold: those of a plain slide. */
export const themeSeries = (palette: Palette): string[] => seriesOn(palette, 'background');

/** The series colours of a slide as `#rrggbb`, as the web deck picks them. */
export const slideSeries = (palette: Palette): string[] =>
  seriesOn(palette, palette.slide ?? 'background');

/** The mark of one series on a slide, and the colour it is drawn in. */
export function seriesMark(
  index: number,
  total: number,
  palette: Palette,
): { mark: number; ink: string } {
  const colors = Object.fromEntries(
    Object.entries(palette)
      .filter(([, value]) => typeof value === 'string')
      .map(([role, value]) => [role, full(value as string)]),
  ) as Record<ColorRole, string>;
  const set = seriesColors(rolesOn(colors, palette.slide ?? 'background'));
  const at = seriesSlot(index, total);
  return { mark: set.marks[at] ?? 0, ink: hex(markInk(set.colors[at] as string)) };
}

/** The colour of one series: a theme accent wherever the slide keeps the theme's. */
export function seriesColorXml(
  index: number,
  total: number,
  palette: Palette,
  alpha = 100,
): string {
  const at = seriesSlot(index, total);
  const color = slideSeries(palette)[at] as string;
  const inner = alpha === 100 ? '' : `<a:alpha val="${alpha * 1000}"/>`;
  return at < 6 && themeSeries(palette)[at] === color
    ? `<a:schemeClr val="accent${at + 1}">${inner}</a:schemeClr>`
    : `<a:srgbClr val="${hex(color)}">${inner}</a:srgbClr>`;
}

export function contrast(a: string, b: string): number {
  const light = (color: string) => {
    const [r = 0, g = 0, bl = 0] = [0, 2, 4].map((at) => {
      const v = Number.parseInt(hex(color).slice(at, at + 2), 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [high = 0, low = 0] = [light(a), light(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

/** A text colour with at least 4.5:1 on `fill`, preferring the theme's own. */
export function inkOn(fill: string, palette: Palette): string {
  const own = [palette['accent-contrast'], palette.text, palette.background];
  // Black or white always reaches 4.5:1 on a colour.
  const plain = contrast('#000000', fill) > contrast('#ffffff', fill) ? '#000000' : '#ffffff';
  return own.find((ink) => contrast(ink, fill) >= 4.5) ?? plain;
}
