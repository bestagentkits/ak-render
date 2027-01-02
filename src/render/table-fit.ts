/**
 * Tables on a surface that cannot be scrolled. A table wider than its column
 * scrolls sideways while the page is read; a picture of the whole page and paper
 * cannot. There an exporter measures each table and records how far it has to
 * give way (see `fitStill`), and brings the rules that lay out that level with
 * it, so no page carries them. A surface nothing measured, such as paper printed
 * by a reader, takes the fallback in the page's own sheet: wrap, and in a narrow
 * column or with many columns, share the width evenly. A page without a table
 * carries none of the rules.
 */

import { PAPER_FIT, STILL_FIT, STILL_MARK, UNIT } from './style-units.js';

/** Opens the frame of every table; its presence turns on `table-fit`. */
export const TABLE_MARKUP = 'class="ak-table-wrap';

/** Where the exporter records a table's level: on screen, then on paper. */
export const TABLE_MARKS = [STILL_FIT, PAPER_FIT] as const;

/** The last level, at which each row stacks into a card of labelled values. */
export const TABLE_LEVELS = 5;

// The level before the last, at which a table a little too wide sits smaller.
const COMPACT = TABLE_LEVELS - 1;

// Columns narrower than the page on a window that is not a phone's. Each stands
// beside another only from the window width it is listed with.
const NARROW_COLUMNS: readonly (readonly [number, string])[] = [
  [561, '.ak-grid:not([data-ak-columns="1"],[data-ak-columns="2"])'],
  [700, ':is(.ak-bs-secondary,.ak-bs-aside)'],
  [769, ':is(.ak-layout-side,.ak-rail)'],
];
// These stack their rows into cards on a phone and pad the cells themselves.
const CARDS = ':is(.ak-data-table,.ak-bench)';

// `tr>` outranks the sheets that hold a cell of a table to one line.
const cells = (wrap: string): string => `${wrap} tr>:is(th,td)`;

// The parts that give a table its width, once it has to sit tighter. `pill` is
// the size of a status badge: a reader scans that column, so where the fit was
// measured it is no smaller than at the tighter step that follows.
const tightened = (wrap: string, pill: string): string =>
  [
    `${wrap} table{font-size:.875em}`,
    `${cells(wrap)}{padding-inline:calc(var(--ak-space-unit) * .5)}`,
    `${wrap} .ak-badge{gap:.3em;padding-inline:.4em;font-size:${pill}}`,
    `${wrap} .ak-dt-sort-icon{display:none}`,
    `${wrap} :is(meter,svg){max-width:100%}`,
  ].join('');

// The last step before rows stack: smaller type, with no cell's text under 12px.
// Its selector outranks `tightened`'s, whose table size it takes back.
const compacted = (wrap: string): string =>
  [
    `${wrap} table{font-size:max(.75rem,.8em)}`,
    `${wrap} :is(.ak-bench-pct,.ak-bench-better){font-size:.75rem}`,
    `${wrap} code{font-size:max(.75rem,.86em)}`,
    // A right-aligned figure needs the extra room only where words start beside it.
    `${wrap} tr>.ak-num:has(+:not(.ak-num)){padding-inline-end:.75rem}`,
  ].join('');

// The fallback where nothing was measured: wrap at spaces.
const wrapped = (wrap: string): string =>
  `${wrap} table{min-width:0}${cells(wrap)},${cells(wrap)} *{white-space:normal}`;

// And where that is not enough, the columns share the width evenly, so that a
// word is split only where a whole column cannot hold it. A column of code that
// names the rows, as a file path does, takes more.
const squeezed = (wrap: string): string =>
  [
    // Nothing was measured here, so a badge gives way as much as it can.
    tightened(wrap, '.6rem'),
    `${wrap} table{table-layout:fixed}`,
    `${wrap} table:has(tbody th[scope="row"]>code) thead th:first-child{width:38%}`,
    `${cells(wrap)}{overflow-wrap:anywhere}`,
    `${wrap} thead tr>th{font-size:.6rem;letter-spacing:0}`,
    `${wrap} .ak-dt-progress{flex-wrap:wrap}`,
  ].join('');

// What each level the exporter records lays out.
function levels(page: string, mark: string): string {
  const at = (...not: number[]): string =>
    `${page} .ak-table-wrap[${mark}]:not(${not.map((level) => `[${mark}="${level}"]`).join(',')})`;
  const only = (level: number): string => `${page} .ak-table-wrap[${mark}="${level}"]`;
  const wraps = at(0, 1);
  const tight = at(0, 1, 2);
  const card = only(TABLE_LEVELS);
  // A row with no header of its own is titled by its first cell.
  const title = `${card} tr:not(:has(>th))>td:first-child`;
  const body = `${card} :is(tbody,tfoot)`;
  const row = `${body} tr:not([hidden],[data-ak-dt-miss])`;
  return [
    `${at(0)} table{min-width:0}`,
    // Words and figures stay whole; only the spaces between them break.
    `${cells(wraps)},${cells(wraps)} *{white-space:normal;overflow-wrap:normal}`,
    `${wraps} .ak-dt-progress{flex-wrap:wrap}`,
    tightened(tight, '.75rem'),
    // The heading stays at 11px or more, and a figure apart from the next column.
    `${tight} thead tr>th{font-size:.69rem;letter-spacing:0}`,
    `${only(3)} tr>.ak-num:not(:last-child){padding-inline-end:1rem}`,
    `${tight} meter{width:3em}${tight} .ak-dt-spark{width:3.5em}`,
    compacted(`${only(COMPACT)}[${mark}]`),
    `${card}{position:relative;overflow:visible}`,
    `${card} table,${body},${body} tr>*{display:block;width:auto;min-width:0}`,
    `${card} thead{position:absolute;width:1px;height:1px;margin:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap}`,
    `${row}{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,8rem),1fr));gap:${UNIT(1)} ${UNIT(2)};padding:${UNIT(1.5)} ${UNIT(2)};border-bottom:var(--ak-border-width) solid var(--ak-color-border)}`,
    `${card} table > :last-child tr:last-child{border-bottom:0}`,
    `${cells(card)}{padding:0;border:0!important;text-align:left;overflow-wrap:break-word;box-shadow:none!important}`,
    `${card} tr>th[scope="row"],${title}{grid-column:1/-1;font-family:var(--ak-font-heading)}`,
    `${title}{font-size:1.05em;font-weight:600}`,
    `${card} tr>td[data-ak-long]{grid-column:1/-1}`,
    `${card} tr>td::before{content:attr(data-ak-label);display:block;max-width:none;margin-bottom:.2em;text-align:left;font-family:var(--ak-font-mono);font-size:.69rem;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--ak-color-text-muted)}`,
    `${card} tr>td[data-ak-label=""]::before,${title}::before{display:none}`,
  ].join('');
}

function fallback(media: string, page: string, mark: string): string {
  const unmeasured = `.ak-table-wrap:not([${mark}])`;
  const wrap = `${page} ${unmeasured}`;
  return [
    wrapped(wrap),
    `@media (max-width:560px){${squeezed(`${wrap}:not(${CARDS} *)`)}}`,
    ...NARROW_COLUMNS.map(
      ([width, column]) =>
        `@media (min-width:${width}px){${squeezed(`${page} ${column} ${unmeasured}`)}}`,
    ),
    // Seven columns or more do not fit a sheet of paper at their own widths.
    media === 'print' ? squeezed(`${wrap}:has(thead tr>:nth-child(7))`) : '',
  ].join('');
}

// Printed from the page, paper carries no still mark; a slide has no `.ak-main`.
const SCREEN = `html[${STILL_MARK}] .ak-main`;
const PAPER = 'html:root .ak-main';

export const TABLE_FIT_CSS = [
  // A date is read as one thing, so a column is never narrower than it.
  '.ak-table-wrap .ak-whole{white-space:nowrap}',
  `@media screen{${fallback('screen', SCREEN, STILL_FIT)}}`,
  `@media print{${fallback('print', PAPER, PAPER_FIT)}}`,
  // No row is cut, and a header is never the last thing on a sheet.
  '@media print{.ak-table-wrap thead{break-after:avoid}.ak-table-wrap tbody tr{break-inside:avoid}.ak-table-wrap tbody tr:first-child{break-before:avoid}}',
].join('');

/** The layout of each recorded level, which the exporter adds to a page it fits. */
export const TABLE_LEVEL_CSS = [
  `@media screen{${levels(SCREEN, STILL_FIT)}}`,
  `@media print{${levels(PAPER, PAPER_FIT)}}`,
].join('');
