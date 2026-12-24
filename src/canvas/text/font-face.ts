/**
 * `@font-face` rules of the bundled faces, for drawing what `layoutText` set.
 * Each subset declares what its file really covers, so a browser finds the same
 * glyphs the metrics were read from.
 */
import { EMBEDDED_FONTS } from '../../render/embedded-fonts.generated.js';
import { BUNDLED_FONT_TABLES } from './metrics.generated.js';

/** Without these a browser's advances differ from the font tables. */
export const TEXT_RENDERING_CSS =
  'font-kerning:none;font-variant-ligatures:none;font-synthesis:none;text-rendering:geometricPrecision;white-space:pre';

const unicodeRange = (ranges: ReadonlyArray<[number, number]>): string =>
  ranges.map(([a, b]) => `U+${a.toString(16)}${a === b ? '' : `-${b.toString(16)}`}`).join(',');

/** Rules for the named bundled families; other names are ignored. */
export function canvasFontFaceCss(families: Iterable<string>): string {
  const wanted = new Set(families);
  return BUNDLED_FONT_TABLES.filter((table) => wanted.has(table.family))
    .flatMap((table) => {
      const font = EMBEDDED_FONTS.find((f) => f.family === table.family);
      if (!font) return [];
      return (['latin', 'vietnamese'] as const).map(
        (subset) =>
          `@font-face{font-family:"${font.family}";font-style:normal;font-weight:${font.weight};font-display:block;src:url(data:font/woff2;base64,${font[subset]}) format("woff2");unicode-range:${unicodeRange(table.coverage[subset])}}`,
      );
    })
    .join('\n');
}
