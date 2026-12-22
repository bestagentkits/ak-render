/**
 * The first sentence of a passage, for a bullet, in English or Vietnamese. A
 * period after an abbreviation or an initial does not end it, and where there
 * is doubt the longer text is kept: a clipped bullet says so with an ellipsis,
 * a claim cut at "vs." does not.
 */

const ABBREVIATIONS = new Set(
  // English
  (
    'mr mrs ms mx dr prof sr jr st mt vs v no nos fig figs eq vol ed eds al cf approx ca est ' +
    'etc inc ltd co corp dept gov sen rep gen col lt sgt rev hon ave blvd rd min max avg ' +
    'jan feb mar apr jun jul aug sep sept oct nov dec pp resp incl excl ref refs sec ch ' +
    // Vietnamese
    'tp tx tt q p h tr ts ths pgs gs bs ks cn nxb ô kts ds nsnd nsưt trđ đ vv st đc sđt'
  ).split(' '),
);

const END = /(?<![.!?…])[.!?…]+["'”’)\]]*(?=\s+[\p{Lu}\p{Lt}]|\s*$)/gu;
const BEFORE = /[\p{L}\p{M}\p{N}.]*$/u;

/** How far back the word before a period is looked for. */
const WORD = 24;

export function firstSentence(text: string): string {
  for (const found of text.matchAll(END)) {
    const end = found.index + found[0].length;
    if (!found[0].startsWith('.') || found[0].startsWith('..')) return text.slice(0, end);
    const word = BEFORE.exec(text.slice(Math.max(0, found.index - WORD), found.index))?.[0] ?? '';
    const bare = word.normalize('NFC').toLowerCase();
    // An initial, "U.S" or "e.g", or a known abbreviation.
    const short = [...bare].length === 1 && /\p{L}/u.test(bare);
    if (short || /\p{L}\.\p{L}/u.test(bare) || ABBREVIATIONS.has(bare)) continue;
    return text.slice(0, end);
  }
  return text;
}
