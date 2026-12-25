/**
 * A search on a page whose language groups digits with a space or an apostrophe.
 *
 * The page writes a no-break space or a typographic apostrophe inside a figure,
 * a keyboard types the plain ones, so both sides of a match are made plain. A
 * page in any other language ships its search script untouched.
 */

import type { NumberMarks } from '../data/number-marks.js';

const PLAIN = `.replace(/[\\u00a0\\u202f]/g,' ').replace(/\\u2019/g,"'")`;

/** The lower-cased query and row text in the search scripts. */
const MATCHED = [
  "String(query || '').trim().toLowerCase()",
  "String(input.value || '').trim().toLowerCase()",
  "(row.textContent || '').toLowerCase()",
  "(entry.item.textContent || '').toLowerCase()",
  'haystack.toLowerCase()',
];

export function localizeSearch(code: string, marks: NumberMarks): string {
  if (marks.group !== '\u00a0' && marks.group !== '\u2019') return code;
  return MATCHED.reduce((out, text) => out.replaceAll(text, () => text + PLAIN), code);
}
