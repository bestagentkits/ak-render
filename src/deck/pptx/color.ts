/**
 * Deck colours as Office theme colours, so a recoloured Office theme recolours
 * the deck. The six accents are the chart series colours, which lets a series
 * added in PowerPoint keep the palette. Roles without a slot of their own are
 * written literally.
 */

import { mixHex, seriesHex } from '../series-colors.js';
import type { ColorRole } from '../types.js';

export type Palette = Record<ColorRole, string> & {
  /** Roles that stand in for others on a slide with a strong background. */
  remap?: Partial<Record<ColorRole, ColorRole>>;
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

export function colorXml(named: ColorRole, palette: Palette): string {
  const role = palette.remap?.[named] ?? named;
  const slot = SLOTS[role];
  return slot === undefined
    ? `<a:srgbClr val="${hex(palette[role])}"/>`
    : `<a:schemeClr val="${slot}"/>`;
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
): { fill: string | undefined; palette: Palette } {
  if (background === 'background') return { fill: undefined, palette };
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
      palette,
    };
  }
  const fill = fillXml(background, palette);
  if (background === 'accent' || background === 'muted') {
    const on = 'accent-contrast' as const;
    return {
      fill,
      palette: { ...palette, remap: { text: on, muted: on, accent: on, [on]: background } },
    };
  }
  if (background === 'text') {
    return { fill, palette: { ...palette, remap: { text: 'background', muted: 'border' } } };
  }
  return { fill, palette };
}

/** `colorXml` at an opacity in percent. */
export function alphaColorXml(role: ColorRole, palette: Palette, alpha: number): string {
  const xml = colorXml(role, palette);
  if (alpha === 100) return xml;
  const tag = xml.slice(1, xml.indexOf(' '));
  return `${xml.slice(0, -2)}><a:alpha val="${alpha * 1000}"/></${tag}>`;
}

const full = (color: string): string => `#${hex(color).toLowerCase()}`;

/** The series colours of a slide as `#rrggbb`, resolved as the web deck does. */
export function slideSeries(palette: Palette): string[] {
  const background = full(palette.background);
  const accent = full(palette[palette.remap?.accent ?? 'accent']);
  let muted = full(palette.muted);
  // On a strong background the web deck makes muted text translucent.
  if (palette.remap?.accent !== undefined) {
    const under = palette.remap['accent-contrast'] as ColorRole;
    muted = mixHex(full(palette['accent-contrast']), full(palette[under]), 82);
  } else if (palette.remap?.muted !== undefined) {
    muted = mixHex(background, full(palette.text), 72);
  }
  return seriesHex({
    accent,
    success: full(palette.success),
    danger: full(palette.danger),
    muted,
    background,
  });
}

/** The colour of one series: a theme accent wherever the slide keeps the theme's. */
export function seriesColorXml(index: number, palette: Palette, alpha = 100): string {
  const at = index % 6;
  const inner = alpha === 100 ? '' : `<a:alpha val="${alpha * 1000}"/>`;
  return palette.remap === undefined
    ? `<a:schemeClr val="accent${at + 1}">${inner}</a:schemeClr>`
    : `<a:srgbClr val="${hex(slideSeries(palette)[at] as string)}">${inner}</a:srgbClr>`;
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
