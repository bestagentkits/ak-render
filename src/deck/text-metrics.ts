/**
 * Deterministic text measurement and line breaking from font tables.
 *
 * No browser and no system font: widths come from the bundled faces' advance
 * tables. Kerning and shaping are not modelled, so a small safety margin makes
 * the estimate err towards wrapping earlier.
 */

import { DECK_FONT_TABLES, type DeckFontTable } from './font-metrics.generated.js';

/** Widths are multiplied by this before wrapping. */
export const WIDTH_MARGIN = 1.02;
/** Extra margin when the named face has no table and Geist stands in. */
export const FALLBACK_MARGIN = 1.08;

export interface FontChoice {
  /** Family name an adapter writes, without the `AK ` prefix. */
  family: string;
  /** False when widths are estimated from a stand-in face. */
  measured: boolean;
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
  return { family, measured: DECK_FONT_TABLES.some((table) => table.name === family) };
}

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

export interface Measurer {
  /** Width of a string in stage units at the given size. */
  width(text: string, size: number): number;
  /** Characters the face does not cover, in first-seen order. */
  missing: Set<string>;
}

export function createMeasurer(font: FontChoice, weight: number): Measurer {
  const table =
    DECK_FONT_TABLES.find((entry) => entry.name === font.family) ??
    (DECK_FONT_TABLES[0] as DeckFontTable);
  const widths = widthMap(table, weight);
  const margin = font.measured ? WIDTH_MARGIN : FALLBACK_MARGIN;
  const missing = new Set<string>();
  return {
    missing,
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
        units += (isWide(cp) ? 1 : 0.6) * table.unitsPerEm;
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
