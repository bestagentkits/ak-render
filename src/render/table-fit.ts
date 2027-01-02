/**
 * Tables on a surface that cannot be scrolled. A table wider than its column
 * scrolls sideways while the page is read; a picture of the whole page and paper
 * cannot, so there it gives up its minimum width and wraps. A page without a
 * table carries none of the rules.
 */

import { STILL_MARK } from './style-units.js';

/** Opens the frame of every table; its presence turns on `table-fit`. */
export const TABLE_MARKUP = 'class="ak-table-wrap';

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

const wrapped = (wrap: string): string =>
  `${wrap} table{min-width:0}${cells(wrap)},${cells(wrap)} *{white-space:normal}`;

// Where wrapping at spaces is not enough, the columns share the width evenly in
// smaller type, so that a word is split only where a whole column cannot hold
// it. A column of code that names the rows, as a file path does, takes more.
const squeezed = (wrap: string): string =>
  [
    `${wrap} table{table-layout:fixed;font-size:.875em}`,
    `${wrap} table:has(tbody th[scope="row"]>code) thead th:first-child{width:38%}`,
    `${cells(wrap)}{padding-inline:calc(var(--ak-space-unit) * .5);overflow-wrap:anywhere}`,
    `${wrap} thead tr>th{font-size:.6rem;letter-spacing:0}`,
    `${wrap} .ak-badge{gap:.3em;padding-inline:.4em;font-size:.6rem}`,
    `${wrap} .ak-dt-sort-icon{display:none}`,
    `${wrap} .ak-dt-progress{flex-wrap:wrap}`,
    `${wrap} :is(meter,svg){max-width:100%}`,
  ].join('');

function rules(media: string, page: string): string {
  const wrap = `${page} .ak-table-wrap`;
  return [
    `@media ${media}{${wrapped(wrap)}}`,
    `@media ${media} and (max-width:560px){${squeezed(`${wrap}:not(${CARDS} *)`)}}`,
    ...NARROW_COLUMNS.map(
      ([width, column]) =>
        `@media ${media} and (min-width:${width}px){${squeezed(`${page} ${column} .ak-table-wrap`)}}`,
    ),
  ].join('');
}

// Printed from the page, paper carries no still mark; a slide has no `.ak-main`.
export const TABLE_FIT_CSS = `${rules('screen', `html[${STILL_MARK}] .ak-main`)}${rules('print', 'html:root .ak-main')}`;
