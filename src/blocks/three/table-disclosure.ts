/**
 * Long readable tables under a 3D widget fold behind a native disclosure, so a
 * 1,000-node graph does not turn the page into a 1,000-row list.
 *
 * The first rows stay in place; each later row carries `data-ak-3d-more` and
 * hides while the `<details>` right after the table's wrapper is closed (CSS
 * in `three-styles.ts`, no script). A row the widget marks as selected stays
 * visible. Print shows every row and drops the disclosure, so every row stays
 * reachable without JavaScript and on paper.
 */

import { type NumberMarks, withMarks } from '../../data/number-marks.js';
import { chromeFor } from '../../render/chrome-strings.js';

const grouped = (n: number, marks?: NumberMarks) =>
  withMarks(String(n).replace(/\B(?=(\d{3})+(?!\d))/gu, ','), marks);

/** Rows shown before the disclosure. */
export const TABLE_VISIBLE_ROWS = 20;
/** Fold only when it hides more than a handful of rows. */
const FOLD_ABOVE = TABLE_VISIBLE_ROWS + 5;

/**
 * Mark the rows past the visible ones; `rows` are complete `<tr …>` strings.
 * The mark goes last in the start tag (attribute values escape `>`), so each
 * row keeps its own leading attribute.
 */
export function foldRows(rows: readonly string[]): string {
  if (rows.length <= FOLD_ABOVE) return rows.join('');
  return rows
    .map((row, i) =>
      i < TABLE_VISIBLE_ROWS ? row : row.replace(/^<tr\b([^>]*)>/u, '<tr$1 data-ak-3d-more>'),
    )
    .join('');
}

/** The disclosure that follows the table's wrapper, or '' when nothing is folded. */
export function foldDisclosure(total: number, marks?: NumberMarks): string {
  if (total <= FOLD_ABOVE) return '';
  const hidden = total - TABLE_VISIBLE_ROWS;
  const chrome = chromeFor(marks?.language);
  const show = chrome(hidden === 1 ? 'Show {count} more row' : 'Show {count} more rows', {
    count: grouped(hidden, marks),
  });
  const first = chrome('Show the first {count} rows only', { count: TABLE_VISIBLE_ROWS });
  return `<details class="ak-3d-more"><summary><span class="ak-3d-more-show">${show}</span><span class="ak-3d-more-hide">${first}</span></summary></details>`;
}
