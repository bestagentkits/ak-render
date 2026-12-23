/**
 * How wide text is in the faces a theme's font stacks name, as two bounds: the
 * narrowest the text can be drawn and the widest. A bundled face is embedded in
 * the document, so its advance table answers for it; a system stack can resolve
 * to different faces on different machines, so measured extremes answer there.
 */

import { DECK_FONT_TABLES, type DeckFontTable } from '../font-metrics.generated.js';
import { FALLBACK_CHARS, FALLBACK_WIDTHS } from './fallback-widths.generated.js';

export type Bound = 'low' | 'high';

export interface FaceStacks {
  heading: string;
  body: string;
  mono: string;
}

type Widths = Readonly<Record<Bound, ReadonlyMap<string, number>>>;

/** System faces a stack may lead with, which the fallback tables stand for. */
const SYSTEM_FACE =
  /^(?:ui-|system-ui$|-apple-system$|sans-serif$|serif$|monospace$|Georgia$|Cambria$|Times|Arial$|Helvetica|Segoe|Menlo$|Consolas$)/u;

const mapOf = (chars: string, widths: readonly number[], per = 1000): Map<string, number> =>
  new Map([...chars].map((char, i) => [char, ((widths[i] as number) * 1000) / per]));

function widthsOf(stack: string): Widths {
  const families = stack.split(',').map((name) =>
    name
      .trim()
      .replace(/^["']|["']$/gu, '')
      .replace(/^AK /u, ''),
  );
  const bundled: DeckFontTable | undefined = DECK_FONT_TABLES.find((t) =>
    families.includes(t.name),
  );
  if (bundled) {
    return {
      low: mapOf(bundled.chars, bundled.regular, bundled.unitsPerEm),
      high: mapOf(bundled.chars, bundled.bold, bundled.unitsPerEm),
    };
  }
  const generic =
    families.at(-1) === 'monospace' ? 'mono' : families.at(-1) === 'serif' ? 'serif' : 'sans';
  // A named face with no table may be narrower than any measured one.
  const known = SYSTEM_FACE.test(families[0] ?? '');
  return {
    low: known ? mapOf(FALLBACK_CHARS, FALLBACK_WIDTHS[generic].low) : new Map(),
    high: mapOf(FALLBACK_CHARS, FALLBACK_WIDTHS[generic].high),
  };
}

const SYSTEM: FaceStacks = { heading: 'sans-serif', body: 'sans-serif', mono: 'monospace' };
const cache = new Map<string, Widths>();
const cached = (stack: string): Widths => {
  let widths = cache.get(stack);
  if (widths === undefined) {
    widths = widthsOf(stack);
    cache.set(stack, widths);
  }
  return widths;
};

let faces: FaceStacks = SYSTEM;

/** The theme the following measurements are for; a compile is synchronous. */
export function useFaces(stacks: Partial<FaceStacks>, measure = '72ch', scale = '1.2'): void {
  faces = { ...SYSTEM, ...stacks };
  characters = Number.parseFloat(measure) || 72;
  ratio = Number.parseFloat(scale) || 1.2;
}

let ratio = 1.2;

/** The size of the theme's largest figures: the fourth step of its type scale. */
export function displaySize(): number {
  return 16 * ratio ** 4;
}

/**
 * A theme counts its reading measure in figure zeros, whose width belongs to the
 * viewer's face. A slide takes this share of an em for each, so its paragraphs
 * are the same width on every machine and can be measured when it compiles.
 */
const PER_CHARACTER = 0.5;
let characters = 72;

/** The reading measure of a slide, for `--ak-measure`. */
export function proseMeasure(): string {
  return `${Number((characters * PER_CHARACTER).toFixed(2))}em`;
}

/** The most 16 px prose is wide on a slide. */
export function proseWidth(): number {
  return Number((characters * PER_CHARACTER).toFixed(2)) * 16;
}

/**
 * The advance of one character in thousandths of an em. Text on a slide is set
 * in the heading or the body face, so the bound covers both; code takes its own.
 */
export function advance(char: string, mono: boolean, bound: Bound): number {
  const known = mono
    ? cached(faces.mono)[bound].get(char)
    : bound === 'high'
      ? max(cached(faces.body).high.get(char), cached(faces.heading).high.get(char))
      : min(cached(faces.body).low.get(char), cached(faces.heading).low.get(char));
  if (known !== undefined) return known;
  const code = char.codePointAt(0) ?? 0;
  if (/\p{M}|\u200d|\ufe0f/u.test(char)) return 0;
  if (code >= 0x1f000) return bound === 'high' ? 1350 : 1000;
  if (code >= 0x2e80) return 1000;
  if (/\s/u.test(char)) return 250;
  return bound === 'high' ? 1000 : 400;
}

/**
 * The narrowest one character can be drawn, in thousandths of an em. Nothing is
 * known about a character no table lists unless it is a full-width one.
 */
export function narrowest(char: string, mono: boolean): number {
  const known = mono
    ? cached(faces.mono).low.get(char)
    : min(cached(faces.body).low.get(char), cached(faces.heading).low.get(char));
  if (known !== undefined) return known;
  const code = char.codePointAt(0) ?? 0;
  if (/\p{M}|\u200d|\ufe0f/u.test(char)) return 0;
  return code >= 0x2e80 && !(code >= 0xff61 && code <= 0xffdc) ? 1000 : 0;
}

const max = (a: number | undefined, b: number | undefined): number | undefined =>
  a === undefined ? b : b === undefined ? a : Math.max(a, b);
const min = (a: number | undefined, b: number | undefined): number | undefined =>
  a === undefined ? b : b === undefined ? a : Math.min(a, b);
