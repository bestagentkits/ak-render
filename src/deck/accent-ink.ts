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

/** The roles a slide's background turns around for what is drawn on it. */
function turned(slide: ColorRole): Partial<Record<ColorRole, ColorRole>> {
  if (slide === 'text') {
    return { text: 'background', muted: 'border', 'accent-contrast': 'text' };
  }
  if (slide !== 'accent' && slide !== 'muted') return {};
  const on = 'accent-contrast';
  return { text: on, muted: on, accent: on, [on]: slide };
}

/**
 * The label of a filled shape, decided as the PowerPoint export decides it. A
 * shape whose fill the background leaves alone keeps the theme's own label
 * colours. A default colour under 4.5:1 on the fill gives way to a theme colour
 * that reads; a colour the author chose is kept, and `reads` says so.
 */
export function shapeInk(
  colors: Record<ColorRole, string>,
  slide: ColorRole,
  fill: ColorRole,
  wanted: ColorRole,
  chosen: boolean,
): { reads: boolean; ink: string } {
  const under = paintedOn(colors, slide, fill);
  const reads = (color: string): boolean => contrastRatio(color, under) >= MIN_CONTRAST;
  const remap = turned(slide);
  const role = (remap[fill] === undefined ? undefined : remap[wanted]) ?? wanted;
  let asked = colors[role];
  if (wanted === 'accent' && INVERTED.includes(slide)) {
    // An accent that had to be adjusted for the slide is used on shapes too.
    const adjusted = accentOn(colors, slide);
    if (adjusted !== colors[slide === 'text' ? 'accent' : 'accent-contrast']) asked = adjusted;
  }
  if (reads(asked) || chosen) return { reads: reads(asked), ink: asked };
  const own = [colors['accent-contrast'], colors.text, colors.background];
  // Black or white always reaches 4.5:1 on a colour.
  const plain =
    contrastRatio('#000000', under) > contrastRatio('#ffffff', under) ? '#000000' : '#ffffff';
  return { reads: false, ink: own.find(reads) ?? plain };
}
