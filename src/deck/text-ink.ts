/**
 * Muted and accent words as they read on a slide's background. The web deck
 * states the same rule in CSS: muted is mixed toward the words, the accent used
 * as text too, and on a border slide both are the words themselves. Slides
 * whose foreground is turned around are `accent-ink.ts`'s.
 */

import { contrastRatio } from '../audit/color-contrast.js';
import { INVERTED } from './accent-ink.js';
import { mixHex, rolesOn } from './series-colors.js';
import type { ColorRole } from './types.js';

/** How much of the muted and of the accent colour stays, the rest being text. */
export const MUTED_SHARE = 65;
export const ACCENT_TEXT_SHARE = 72;

/** Backgrounds close enough to the theme's quieter colours to always need it. */
const ALWAYS: readonly ColorRole[] = ['info', 'success', 'warning', 'danger', 'border'];

/**
 * The colour of muted or accent words on `slide`: `#rrggbb`, `text` for the
 * words' own colour, or `undefined` where the theme's own colour reads and is
 * kept. `colors` are `#rrggbb`.
 */
export function textInk(
  colors: Record<ColorRole, string>,
  slide: ColorRole,
  role: 'muted' | 'accent',
): string | undefined {
  if (INVERTED.includes(slide)) return undefined;
  if (slide === 'border') return 'text';
  const under = rolesOn(colors, slide).background;
  const reads = (color: string): boolean => contrastRatio(color, under) >= 4.5;
  if (!ALWAYS.includes(slide) && reads(colors[role])) return undefined;
  const share = role === 'muted' ? MUTED_SHARE : ACCENT_TEXT_SHARE;
  const mixed = mixHex(colors[role], colors.text, share);
  return reads(mixed) ? mixed : 'text';
}
