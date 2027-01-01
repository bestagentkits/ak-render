/**
 * A page whose words are plainly Vietnamese but whose language is not: screen
 * readers then use the wrong voice, lines hyphenate by another language's
 * rules and the compiler's own words come out in English.
 *
 * Only letters peculiar to Vietnamese are counted. Yoruba and Igbo dot below,
 * Kikuyu tildes and the Romanian breve also occur in Vietnamese, so they prove
 * nothing; the horn and a tone stacked on a circumflex or breve do.
 */

import type { IrNode } from '../ir.js';

/** ơ and ư, and every vowel with a tone stacked on a circumflex, breve or horn. */
const DISTINCT = /[ơƠưƯ\u1EA4-\u1EB7\u1EBE-\u1EC7\u1ED0-\u1EE3\u1EE8-\u1EF1]/gu;
const LETTER = /\p{L}/gu;

/**
 * Share of all letters that marks a text as Vietnamese. Running text is near
 * 10%, technical text full of English terms near 5%, and an English page that
 * names a few Vietnamese people stays below 4%.
 */
const MIN_SHARE = 0.04;
const MIN_DISTINCT = 5;
/** Enough to judge a language; the rest of a long page is not read. */
const SAMPLE = 20_000;
/**
 * One run of printable ASCII: a link, id, enum value, number or lone word.
 * None of these says what language the page is in, and links and enum values
 * would otherwise dilute a short page below the share.
 */
const TOKEN = /^[\x21-\x7e]*$/u;

/** The page's phrases, up to the sample length. */
function sample(title: string, nodes: readonly IrNode[]): string {
  const parts = [title];
  let length = title.length;
  const visit = (value: unknown): void => {
    if (length >= SAMPLE) return;
    if (typeof value === 'string') {
      if (TOKEN.test(value)) return;
      parts.push(value);
      length += value.length;
    } else if (value !== null && typeof value === 'object') {
      for (const child of Object.values(value)) visit(child);
    }
  };
  for (const node of nodes) visit(node.props);
  return parts.join(' ').slice(0, SAMPLE).normalize('NFC');
}

export function readsAsVietnamese(title: string, nodes: readonly IrNode[]): boolean {
  const text = sample(title, nodes);
  const distinct = text.match(DISTINCT)?.length ?? 0;
  if (distinct < MIN_DISTINCT) return false;
  return distinct / (text.match(LETTER)?.length ?? 1) >= MIN_SHARE;
}
