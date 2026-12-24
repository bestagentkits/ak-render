/**
 * Deterministic text measurement and line breaking from font tables.
 *
 * No browser and no system font: widths come from the bundled faces' advance
 * tables. Kerning and shaping are not modelled, so a small safety margin makes
 * the estimate err towards wrapping earlier.
 */

import { DECK_FONT_TABLES, type DeckFontTable } from './font-metrics.generated.js';
import { FALLBACK_CHARS, FALLBACK_WIDTHS } from './html/fallback-widths.generated.js';

/** Widths are multiplied by this before wrapping. */
export const WIDTH_MARGIN = 1.02;
/** Extra margin when the named face has no table and Geist stands in. */
export const FALLBACK_MARGIN = 1.08;

export interface FontChoice {
  /** Family name an adapter writes, without the `AK ` prefix. */
  family: string;
  /** False when widths are estimated from a stand-in face. */
  measured: boolean;
  /** A system keyword leads the stack, so a browser draws whatever it has. */
  system?: 'sans' | 'serif' | 'mono';
}

/** Generic system families have no metrics or Office name; a bundled face stands for each. */
const GENERIC: Readonly<Record<string, string>> = {
  'ui-sans-serif': 'Geist',
  'system-ui': 'Geist',
  '-apple-system': 'Geist',
  'sans-serif': 'Geist',
  'ui-serif': 'Fraunces',
  serif: 'Fraunces',
  'ui-monospace': 'JetBrains Mono',
  monospace: 'JetBrains Mono',
};

/**
 * The face a deck uses for a theme font stack: its first family, with a system
 * keyword replaced by a bundled face so both adapters name the same one.
 */
export function fontFromStack(stack: string): FontChoice {
  const first = (stack.split(',')[0] ?? '').trim().replace(/^["']|["']$/gu, '');
  const family = GENERIC[first] ?? first.replace(/^AK /u, '');
  return {
    family,
    measured: DECK_FONT_TABLES.some((table) => table.name === family),
    ...(GENERIC[first] === undefined ? {} : { system: KIND[first] ?? 'sans' }),
  };
}

const KIND: Readonly<Record<string, 'sans' | 'serif' | 'mono'>> = {
  'ui-serif': 'serif',
  serif: 'serif',
  'ui-monospace': 'mono',
  monospace: 'mono',
};

/**
 * Room a face may save on the advances listed for it: kerning, ligatures and
 * pixel hinting all set a line a little narrower than its glyphs add up to.
 */
const KERNING = 0.95;

const caches = new Map<string, Map<string, number>>();

function widthMap(table: DeckFontTable, weight: number): Map<string, number> {
  const key = `${table.name}|${weight >= 600}`;
  let map = caches.get(key);
  if (map === undefined) {
    const widths = weight >= 600 ? table.bold : table.regular;
    map = new Map([...table.chars].map((char, index) => [char, widths[index] as number]));
    caches.set(key, map);
  }
  return map;
}

const isWide = (cp: number): boolean =>
  (cp >= 0x2e80 && cp <= 0x9fff) ||
  (cp >= 0xac00 && cp <= 0xd7a3) ||
  (cp >= 0xf900 && cp <= 0xfaff) ||
  (cp >= 0xff00 && cp <= 0xff60) ||
  (cp >= 0x1f300 && cp <= 0x1faff);

/** Wide characters that every face sets on a whole em; half-width kana are not. */
const isFullWidth = (cp: number): boolean => isWide(cp) && !(cp >= 0xff61 && cp <= 0xffdc);

export interface Measurer {
  /** Width of a string in stage units at the given size. */
  width(text: string, size: number): number;
  /**
   * The narrowest any face that may draw the string could set it. A character no
   * table lists takes nothing, unless it is a full-width one: nothing is known
   * about how narrow another script draws.
   */
  least(text: string, size: number): number;
  /** Characters the face does not cover, in first-seen order. */
  missing: Set<string>;
}

/**
 * A hinted browser rounds a mono advance to a whole pixel, 9.6 to 10 at 16px,
 * and every character of the line carries it.
 */
const widthMargin = (table: DeckFontTable): number =>
  table.name.endsWith('Mono') ? 1.045 : WIDTH_MARGIN;

/**
 * Whether the reference face says anything about how wide `text` is drawn: the
 * face itself where it is embedded, the bundled stand-in for a system stack. A
 * named face without a table, or a script the face does not cover, has none.
 */
export function hasReference(font: FontChoice, text: string): boolean {
  if (!font.measured && font.system === undefined) return false;
  const table = DECK_FONT_TABLES.find((entry) => entry.name === font.family);
  if (table === undefined) return false;
  const widths = widthMap(table, 400);
  return [...text].every(
    (char) =>
      widths.has(char) ||
      /\s|\p{M}|\u200d|\ufe0f/u.test(char) ||
      isFullWidth(char.codePointAt(0) as number),
  );
}

/** `reference` measures as the reference face sets it, not as the widest might. */
export function createMeasurer(font: FontChoice, weight: number, reference = false): Measurer {
  const table =
    DECK_FONT_TABLES.find((entry) => entry.name === font.family) ??
    (DECK_FONT_TABLES[0] as DeckFontTable);
  const widths = widthMap(table, weight);
  const margin =
    !reference && (!font.measured || font.system) ? FALLBACK_MARGIN : widthMargin(table);
  const missing = new Set<string>();
  // A system stack resolves to a face of its kind; a bundled face is embedded.
  // Any other named face has no table, so only its full-width glyphs are known.
  const narrow = font.system
    ? new Map(
        [...FALLBACK_CHARS].map((char, i) => [
          char,
          (FALLBACK_WIDTHS[font.system as 'sans'].low[i] as number) / 1000,
        ]),
      )
    : font.measured
      ? new Map([...widths].map(([char, width]) => [char, width / table.unitsPerEm]))
      : new Map<string, number>();
  return {
    missing,
    least(text, size) {
      let em = 0;
      for (const char of text) {
        const known = narrow.get(char);
        if (known !== undefined) em += known;
        else if (isFullWidth(char.codePointAt(0) as number)) em += 1;
      }
      return em * size * KERNING;
    },
    width(text, size) {
      let units = 0;
      for (const char of text) {
        const known = widths.get(char);
        if (known !== undefined) {
          units += known;
          continue;
        }
        const cp = char.codePointAt(0) as number;
        // Combining marks and variation selectors add no advance.
        if (/\p{M}|\u200d|\ufe0f/u.test(char)) continue;
        if (!/\s/u.test(char)) missing.add(char);
        // Another face draws it; a proportional one runs wider than a mono cell.
        units += (isWide(cp) ? 1 : 0.7) * table.unitsPerEm;
      }
      return (units / table.unitsPerEm) * size * margin;
    },
  };
}

/** Break opportunities: after spaces and hyphens, and around wide (CJK) characters. */
function segments(paragraph: string): string[] {
  const out: string[] = [];
  let current = '';
  for (const char of paragraph) {
    if (isWide(char.codePointAt(0) as number)) {
      if (current !== '') out.push(current);
      out.push(char);
      current = '';
      continue;
    }
    current += char;
    if (char === ' ' || char === '-') {
      out.push(current);
      current = '';
    }
  }
  if (current !== '') out.push(current);
  return out;
}

/**
 * Greedy wrap of one paragraph to `maxWidth`; a word wider than the line is
 * split, and a line break the author wrote is always one.
 */
export function wrapParagraph(
  paragraph: string,
  maxWidth: number,
  size: number,
  measurer: Measurer,
): string[] {
  const written = paragraph.split(/\r\n|\r|\n/u);
  if (written.length > 1) {
    return written.flatMap((one) => wrapParagraph(one, maxWidth, size, measurer));
  }
  const lines: string[] = [];
  let line = '';
  const push = (): void => {
    lines.push(line.trimEnd());
    line = '';
  };
  for (const segment of segments(paragraph.normalize('NFC'))) {
    if (measurer.width((line + segment).trimEnd(), size) <= maxWidth) {
      line += segment;
      continue;
    }
    if (line !== '') push();
    if (measurer.width(segment.trimEnd(), size) <= maxWidth) {
      line = segment;
      continue;
    }
    for (const char of segment) {
      if (line !== '' && measurer.width(line + char, size) > maxWidth) push();
      line += char;
    }
  }
  push();
  return lines;
}

/**
 * The fewest lines `paragraph` can take in `room`, however a browser breaks it:
 * each written line filled to its end with the narrowest glyphs. `spacing` is
 * what letter spacing adds after every character, in units.
 */
export function certainLines(
  paragraph: string,
  room: number,
  size: number,
  measurer: Measurer,
  spacing = 0,
): number {
  // The space a line breaks at is not drawn, so it is given back to each line.
  const space = measurer.least(' ', size) + spacing;
  return paragraph.split(/\r\n|\r|\n/u).reduce((total, line) => {
    const shown = line.trim();
    const wide = measurer.least(shown, size) + spacing * [...shown].length;
    return total + Math.max(1, Math.ceil((wide + space) / (room + space)));
  }, 0);
}
