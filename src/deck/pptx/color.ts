/**
 * Deck colour roles as Office theme slots, so a recoloured Office theme
 * recolours the whole deck. `accent-contrast` has no slot and stays literal.
 */

import type { ColorRole } from '../types.js';

export type Palette = Record<ColorRole, string> & {
  /** Roles that stand in for others on a slide with a strong background. */
  remap?: Partial<Record<ColorRole, ColorRole>>;
};

const SLOTS: Readonly<Record<Exclude<ColorRole, 'accent-contrast'>, string>> = {
  text: 'dk1',
  background: 'lt1',
  muted: 'dk2',
  surface: 'lt2',
  accent: 'accent1',
  info: 'accent2',
  success: 'accent3',
  warning: 'accent4',
  danger: 'accent5',
  border: 'accent6',
};

/** Six hex digits from `#rgb`, `#rrggbb` or either with alpha. */
export function hex(color: string): string {
  const digits = color.replace('#', '');
  const full = digits.length <= 4 ? [...digits].map((d) => d + d).join('') : digits;
  return full.slice(0, 6).toUpperCase().padEnd(6, '0');
}

export function colorXml(named: ColorRole, palette: Palette): string {
  const role = palette.remap?.[named] ?? named;
  return role === 'accent-contrast'
    ? `<a:srgbClr val="${hex(palette[role])}"/>`
    : `<a:schemeClr val="${SLOTS[role]}"/>`;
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

/** Series colours in order; the sixth is the muted text colour. */
export const SERIES_ROLES: readonly ColorRole[] = [
  'accent',
  'info',
  'success',
  'warning',
  'danger',
  'muted',
];
