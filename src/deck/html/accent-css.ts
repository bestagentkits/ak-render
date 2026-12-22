/** The accent of each inverted slide background in use, in both schemes. */

import { accentOn, INVERTED, shapeInk } from '../accent-ink.js';
import { fromTokens } from '../series-colors.js';
import type { ColorRole } from '../types.js';

export function accentCss(
  theme: { light: Record<string, string>; dark: Record<string, string> },
  slides: readonly ColorRole[],
): string {
  const used = INVERTED.filter((role) => slides.includes(role));
  if (used.length === 0) return '';
  const rules = (tokens: Record<string, string>, root: string): string => {
    const colors = fromTokens(tokens);
    return used
      .map((role) => {
        const ink = accentOn(colors, role);
        // What is written on an accent fill takes the colour behind a text slide.
        const on = role === 'text' ? `;--ak-color-accent-contrast:${colors.text}` : '';
        return `${root} .ak-bg-${role} .ak-stage{--ak-color-accent:${ink};--ak-deck-accent-text:${ink}${on}}`;
      })
      .join('');
  };
  return [
    rules(theme.light, ':root'),
    `@media (prefers-color-scheme:dark){${rules(theme.dark, ':root:not([data-theme="light"])')}}`,
    rules(theme.dark, ':root[data-theme="dark"]'),
  ].join('');
}

export interface ShapeText {
  /** The element id of the shape object. */
  id: string;
  slide: ColorRole;
  fill: ColorRole;
  wanted: ColorRole;
  /** The author chose the colour, which is then kept and only reported. */
  chosen: boolean;
}

/**
 * The ink of the words on each filled shape, in both schemes: a default colour
 * that does not read against the fill is replaced. `faint` names the shapes
 * whose chosen colour does not read in one of the schemes.
 */
export function shapeInkCss(
  theme: { light: Record<string, string>; dark: Record<string, string> },
  shapes: readonly ShapeText[],
): { css: string; faint: Set<string> } {
  const faint = new Set<string>();
  const rules = (tokens: Record<string, string>, root: string): string => {
    const colors = fromTokens(tokens);
    return shapes
      .map((s) => {
        const { reads, readable } = shapeInk(colors, s.slide, s.fill, s.wanted);
        if (s.chosen) {
          if (!reads) faint.add(s.id);
          return '';
        }
        // A scheme that reads is still written, so it wins over the other one's rule.
        const ink = reads ? inkOfRole(s.wanted) : readable;
        return `${root} #${s.id} .ak-shape-text{--ink:${ink}}`;
      })
      .join('');
  };
  const css = [
    rules(theme.light, ':root'),
    `@media (prefers-color-scheme:dark){${rules(theme.dark, ':root:not([data-theme="light"])')}}`,
    rules(theme.dark, ':root[data-theme="dark"]'),
  ].join('');
  return { css: shapes.some((s) => !s.chosen) ? css : '', faint };
}

const inkOfRole = (role: ColorRole): string =>
  role === 'accent'
    ? 'var(--ak-deck-accent-text)'
    : role === 'muted'
      ? 'var(--ak-color-text-muted)'
      : `var(--ak-color-${role})`;
