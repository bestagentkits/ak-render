/**
 * The accent as it reads on a slide's own background. A theme's accent is
 * chosen against its page, so on a filled or inverted slide it can all but
 * vanish. The web deck and the PowerPoint export both ask here.
 */

import { contrastRatio } from '../audit/color-contrast.js';
import { mixHex, rolesOn } from './series-colors.js';
import type { ColorRole } from './types.js';

/** Body text needs this; large figures, which need 3:1, get it too. */
const MIN_CONTRAST = 4.5;

/** The slide backgrounds whose foreground roles are turned around. */
export const INVERTED: readonly ColorRole[] = ['accent', 'muted', 'text'];

/** `colors` and the result are `#rrggbb`. */
export function accentOn(colors: Record<ColorRole, string>, slide: ColorRole): string {
  const { accent, background } = rolesOn(colors, slide);
  const reads = (color: string): boolean => contrastRatio(color, background) >= MIN_CONTRAST;
  // Toward the words of that slide, keeping as much of the accent as still reads.
  const words = slide === 'text' ? colors.background : colors['accent-contrast'];
  for (let share = 100; share >= 0; share -= 5) {
    const color = mixHex(accent, words, share);
    if (reads(color)) return color;
  }
  return contrastRatio('#000000', background) > contrastRatio('#ffffff', background)
    ? '#000000'
    : '#ffffff';
}

/** A role as it is painted on a slide with that background. */
function paintedOn(colors: Record<ColorRole, string>, slide: ColorRole, role: ColorRole): string {
  if (!INVERTED.includes(slide)) return colors[role];
  if (role === 'accent') return accentOn(colors, slide);
  if (role === 'text' || role === 'muted') {
    return slide === 'text' ? colors.background : colors['accent-contrast'];
  }
  return colors[role];
}

/**
 * The words of a filled shape against its fill as painted. `readable` is a
 * theme colour at 4.5:1 or better, to use in place of a default that is not.
 */
export function shapeInk(
  colors: Record<ColorRole, string>,
  slide: ColorRole,
  fill: ColorRole,
  wanted: ColorRole,
): { reads: boolean; readable: string } {
  const under = paintedOn(colors, slide, fill);
  const reads = (color: string): boolean => contrastRatio(color, under) >= MIN_CONTRAST;
  const own = [colors.text, colors.background, colors['accent-contrast']];
  // Black or white always reaches 4.5:1 on a colour.
  const plain =
    contrastRatio('#000000', under) > contrastRatio('#ffffff', under) ? '#000000' : '#ffffff';
  return { reads: reads(paintedOn(colors, slide, wanted)), readable: own.find(reads) ?? plain };
}
