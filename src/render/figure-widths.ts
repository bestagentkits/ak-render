/**
 * How wide a figure is in the faces the compiler ships, so a figure is shrunk
 * only when it would not fit. A heading stack that starts with any other face
 * has no table here, and its figures are estimated wide.
 */

import type { ResolvedTheme } from '../theme/load-theme.js';

/** The extra characters each table ends with, after printable ASCII. */
const EXTRAS = '\u2009\u202f\u20ac\u00a3\u00a5\u00d7\u2013\u2212';
const FIRST = 32;
const PRINTABLE = 95;

/** The loosest letter spacing the sheets give a figure, in thousandths. */
const TRACKING = 35;

/**
 * Advance widths at the weight of a figure, in thousandths of an em without
 * letter spacing: printable ASCII from the space on, then `EXTRAS`. A glyph a
 * face draws wider between digits has that width, and U+202F that of the system
 * face a browser takes it from once letters are spaced. A browser spec holds
 * every face to them.
 */
// biome-ignore format: one row per face reads as the table it is.
const ADVANCES: Readonly<Record<string, readonly number[]>> = {
  'AK Geist': [
    228, 257, 390, 589, 670, 825, 706, 203, 323, 323, 422, 570, 236, 417, 236, 522, 636, 636, 636, 636, 636, 636, 636, 636, 636, 636, 311, 311, 550, 552, 550, 591, 962, 730, 703, 734, 723, 622, 604, 738, 721, 300, 627, 689, 589, 915, 750, 776, 672, 769, 697, 681, 608, 709, 730, 1015, 688, 650, 594, 390, 501, 390, 461, 561, 278, 594, 634, 598, 634, 605, 447, 634, 611, 281, 331, 647, 313, 900, 611, 618, 634, 634, 425, 570, 445, 607, 609, 849, 650, 586, 583, 408, 294, 408, 523,
    // U+2009 U+202F U+20AC U+00A3 U+00A5 U+00D7 U+2013 U+2212
    200, 350, 765, 647, 631, 540, 595, 544,
  ],
  'AK Fraunces': [
    210, 332, 410, 672, 617, 824, 782, 198, 381, 381, 623, 565, 310, 404, 298, 502, 702, 489, 641, 591, 662, 609, 645, 549, 653, 647, 300, 312, 523, 565, 523, 569, 952, 760, 741, 712, 817, 675, 631, 774, 876, 433, 555, 828, 648, 954, 772, 800, 731, 800, 790, 628, 721, 758, 737, 1089, 742, 699, 652, 366, 502, 375, 476, 505, 271, 580, 629, 539, 640, 545, 424, 596, 662, 333, 333, 638, 340, 983, 662, 608, 643, 629, 505, 509, 414, 650, 570, 860, 575, 587, 510, 414, 305, 414, 639,
    // U+2009 U+202F U+20AC U+00A3 U+00A5 U+00D7 U+2013 U+2212
    200, 350, 723, 655, 700, 536, 552, 565,
  ],
  'AK Bricolage Grotesque': [
    231, 293, 386, 626, 641, 977, 755, 203, 321, 316, 458, 528, 196, 355, 245, 361, 622, 622, 622, 622, 622, 622, 622, 622, 622, 622, 244, 220, 528, 528, 528, 436, 987, 710, 683, 680, 700, 621, 593, 721, 723, 294, 374, 687, 509, 939, 776, 723, 646, 743, 678, 661, 607, 728, 690, 1017, 708, 667, 592, 324, 357, 319, 572, 555, 283, 586, 638, 565, 638, 586, 413, 602, 631, 277, 284, 590, 274, 946, 631, 609, 638, 638, 434, 553, 409, 622, 593, 891, 585, 602, 531, 349, 271, 342, 528,
    // U+2009 U+202F U+20AC U+00A3 U+00A5 U+00D7 U+2013 U+2212
    115, 350, 745, 718, 629, 528, 537, 528,
  ],
  'AK Inter Tight': [
    199, 314, 527, 617, 622, 827, 640, 309, 344, 344, 532, 647, 266, 436, 265, 357, 648, 648, 648, 648, 647, 648, 648, 648, 648, 648, 305, 263, 647, 647, 647, 530, 998, 714, 628, 719, 694, 580, 552, 728, 713, 247, 537, 657, 535, 883, 702, 749, 615, 750, 624, 622, 636, 697, 714, 1003, 682, 692, 634, 344, 357, 344, 455, 444, 432, 551, 598, 555, 598, 563, 355, 600, 594, 240, 240, 549, 240, 881, 591, 581, 598, 598, 376, 529, 355, 589, 553, 817, 647, 553, 539, 439, 341, 439, 647,
    // U+2009 U+202F U+20AC U+00A3 U+00A5 U+00D7 U+2013 U+2212
    122, 350, 653, 639, 539, 647, 500, 647,
  ],
  'AK Plus Jakarta Sans': [
    178, 371, 498, 915, 647, 1046, 793, 311, 379, 379, 540, 660, 357, 600, 378, 506, 600, 600, 600, 600, 600, 600, 600, 600, 600, 600, 378, 398, 660, 660, 660, 583, 927, 712, 691, 774, 740, 595, 586, 808, 733, 279, 393, 679, 543, 893, 741, 878, 648, 878, 661, 647, 542, 718, 697, 1020, 661, 660, 571, 416, 506, 416, 660, 663, 381, 580, 672, 608, 672, 612, 406, 652, 593, 252, 252, 577, 252, 924, 593, 652, 672, 672, 374, 514, 413, 593, 566, 883, 558, 586, 481, 398, 395, 398, 660,
    // U+2009 U+202F U+20AC U+00A3 U+00A5 U+00D7 U+2013 U+2212
    205, 350, 770, 663, 660, 660, 655, 660,
  ],
  'AK JetBrains Mono': [
    ...new Array<number>(PRINTABLE).fill(600),
    200, 600, 600, 600, 600, 600, 600, 600,
  ],
};

/** The width in em of one glyph, or `undefined` when the face does not say. */
export type FaceWidths = (glyph: string) => number | undefined;

const firstFamily = (stack: string | undefined): string =>
  (stack ?? '')
    .split(',')[0]
    ?.trim()
    .replace(/^["']|["']$/gu, '') ?? '';

function lookup(advances: readonly number[], glyph: string): number | undefined {
  // A no-break space is as wide as a space, an accented letter as its base.
  const plain = glyph === '\u00a0' ? ' ' : (glyph.normalize('NFD')[0] as string);
  const code = plain.charCodeAt(0) - FIRST;
  const extra = EXTRAS.indexOf(plain);
  const index = code >= 0 && code < PRINTABLE ? code : extra < 0 ? -1 : PRINTABLE + extra;
  return index < 0 ? undefined : advances[index];
}

/** The widths of the bundled face both schemes of a theme head with, if one. */
export function headingWidths(theme: ResolvedTheme): FaceWidths | undefined {
  const family = firstFamily(theme.light['font-heading']);
  const advances = ADVANCES[family];
  if (advances === undefined || firstFamily(theme.dark['font-heading']) !== family) {
    return undefined;
  }
  return (glyph) => {
    const advance = lookup(advances, glyph);
    return advance === undefined ? undefined : (advance - TRACKING) / 1000;
  };
}
