/**
 * Fits what a picture or a sheet of paper cannot scroll to its column. The
 * page's own sheets cannot know whether a table or a flow fits, so the exporter
 * measures each one and marks how far it has to give way:
 *
 * 0. fits as it reads, and is left alone
 * 1. gives up its minimum width
 * 2. wraps at spaces
 * 3. sits tighter
 * 4. sits smaller, its text still 12px or more
 * 5. stacks each row into a card of labelled values
 *
 * From level 2 on, figures and dates are held whole. Below it they are held as
 * soon as one of them is set on two lines, and the table measured again.
 *
 * A flow that does not fit in a row runs top to bottom, and a board that does not
 * fit wraps its columns. Screen and paper are
 * marked apart, so a measure taken on one never lays out the other.
 */

import { STILL_FIT } from '../render/style-units.js';
import { TABLE_LEVEL_CSS, TABLE_LEVELS, TABLE_MARKS } from '../render/table-fit.js';

// A board that does not fit wraps its columns. Only a fitted page is marked.
const BOARD_CSS = `@media screen{html .ak-kanban[${STILL_FIT}]{overflow:visible;scroll-snap-type:none}html .ak-kanban[${STILL_FIT}] .ak-kanban-cols{grid-auto-flow:row;grid-template-columns:repeat(auto-fit,minmax(min(100%,232px),1fr))}}`;

/** The rules for what the fit marks. The page does not carry them itself. */
export const STILL_FIT_CSS = `${TABLE_LEVEL_CSS}${BOARD_CSS}`;

/**
 * Runs inside the page. It is serialized, so it refers to nothing outside its
 * own body and its arguments.
 */
export function fitStill(marks: readonly [string, string], levels: number, css: string): void {
  const main = document.querySelector('.ak-main');
  if (main === null) return;
  // A constructed sheet is not held back by the page's style policy.
  const added = 'data-ak-fit-rules';
  if (!document.documentElement.hasAttribute(added)) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    document.documentElement.setAttribute(added, '');
  }
  const [screen, paper] = marks;
  const mark = window.matchMedia('print').matches ? paper : screen;
  for (const held of main.querySelectorAll(`[${screen}],[${paper}]`)) {
    if (held.classList.contains('ak-flow')) held.classList.remove('ak-flow-tall');
    held.removeAttribute(screen);
    held.removeAttribute(paper);
  }
  const page = document.documentElement;
  const over = (box: Element): boolean =>
    box.scrollWidth - box.clientWidth > 1 ||
    box.getBoundingClientRect().right > page.clientWidth + 1;

  const textsOf = (table: Element): Text[] => {
    const walker = document.createTreeWalker(table, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (node.parentElement?.style.whiteSpace !== 'nowrap') texts.push(node as Text);
    }
    return texts;
  };

  // A text with its spaced digit groups and signs joined. Only spaces change, so
  // it is as long as it was.
  const joinedOf = (data: string): string =>
    data
      .replace(/(?<=\d) (?=\d{3}(?!\d))/gu, '\u00a0')
      .replace(/(?<=\d) (?=[\p{Sc}%‰])/gu, '\u00a0')
      .replace(/(?<=\p{Sc}) (?=\d)/gu, '\u00a0');

  // Whether a figure or a date is itself set on more than one line. A number
  // whose unit takes the next line is not parted by that.
  const parted = (table: Element): boolean =>
    textsOf(table).some((text) => {
      for (const match of joinedOf(text.data).matchAll(/[^\t\n\f\r ]*\d[^\t\n\f\r ]*/gu)) {
        if (match[0].length > 24) continue;
        const range = document.createRange();
        range.setStart(text, match.index);
        range.setEnd(text, match.index + match[0].length);
        const lines = [...range.getClientRects()].filter((rect) => rect.width > 0);
        if (new Set(lines.map((rect) => Math.round(rect.top))).size > 1) return true;
      }
      return false;
    });

  // Holds a figure to one line: what `joinedOf` joins, a date or a range that a
  // line could break at a hyphen, and the whole of a cell short enough to be one
  // figure, such as a date or a number with its unit.
  const hold = (table: Element): void => {
    for (const text of textsOf(table)) {
      const cell = text.parentElement?.closest('th,td')?.textContent?.trim() ?? '';
      const figure = cell.length <= 14 && /\d/u.test(cell);
      const joined = joinedOf(text.data).replace(figure ? /(?<=\S) (?=\S)/gu : /(?!)/gu, '\u00a0');
      if (joined !== text.data) text.data = joined;
      const parts = joined.split(/([^\t\n\f\r ]*\d[^\t\n\f\r ]*)/u);
      if (!parts.some((part, index) => index % 2 === 1 && /[-–/]/u.test(part))) continue;
      const pieces = parts.map((part, index) => {
        if (index % 2 === 0 || !/[-–/]/u.test(part) || part.length > 24) return part;
        const whole = document.createElement('span');
        whole.style.whiteSpace = 'nowrap';
        whole.textContent = part;
        return whole;
      });
      text.replaceWith(...pieces);
    }
  };

  // The label each cell of a stacked row is read by.
  const label = (table: HTMLTableElement): void => {
    const heads: string[] = [];
    for (const head of table.tHead?.rows[table.tHead.rows.length - 1]?.cells ?? []) {
      for (let span = 0; span < head.colSpan; span += 1) heads.push(head.textContent?.trim() ?? '');
    }
    for (const row of table.querySelectorAll<HTMLTableRowElement>('tbody tr, tfoot tr')) {
      let column = 0;
      for (const cell of row.cells) {
        const name = cell.getAttribute('data-label') ?? heads[column] ?? '';
        cell.setAttribute('data-ak-label', name);
        // A value of many words, or of one long one, takes the card's width.
        const value = cell.textContent?.trim() ?? '';
        if (value.length > 40 || /[^ \t\n\f\r]{17}/u.test(value)) {
          cell.setAttribute('data-ak-long', '');
        }
        column += cell.colSpan;
      }
    }
  };

  for (const wrap of main.querySelectorAll('.ak-table-wrap')) {
    const table = wrap.querySelector('table');
    // A closed panel has no size to fit to, and is not in the picture.
    if (table === null || wrap.clientWidth === 0) continue;
    let held = false;
    for (let level = 0; level <= levels; level += 1) {
      if (level === levels) label(table);
      wrap.setAttribute(mark, String(level));
      if (!held && (level >= 2 || parted(table))) {
        hold(table);
        held = true;
      }
      if (!over(wrap)) break;
    }
  }

  // A board wraps its columns; paper wraps them by its own rules.
  for (const board of main.querySelectorAll('.ak-kanban')) {
    if (board.clientWidth > 0 && over(board)) board.setAttribute(mark, '1');
  }

  for (const flow of main.querySelectorAll<HTMLElement>('.ak-flow:not(.ak-flow-tall)')) {
    if (flow.closest('.ak-widget') !== null || flow.clientWidth === 0) continue;
    if (getComputedStyle(flow).flexDirection === 'column') continue;
    // An edge narrower than its words lays them over the nodes beside it.
    const crowded = [...flow.querySelectorAll('.ak-flow-edge-label')].some(
      (words) =>
        words.getBoundingClientRect().width >
        (words.parentElement?.getBoundingClientRect().width ?? 0) + 0.5,
    );
    if (!crowded && !over(flow)) continue;
    flow.classList.add('ak-flow-tall');
    flow.setAttribute(mark, '1');
  }
}

/**
 * The fit as a script, for a page that is evaluated in or that carries it. A
 * bundler that keeps function names may emit `__name(...)` calls inside the
 * serialized function; the shim keeps them harmless.
 */
export const stillFitScript = (): string =>
  `(function(){var __name=function(f){return f};(${fitStill.toString()})(${JSON.stringify(TABLE_MARKS)},${TABLE_LEVELS},${JSON.stringify(STILL_FIT_CSS)})})();`;

/** True when the page holds something the fit can act on. */
export const needsStillFit = (html: string): boolean =>
  /class="(?:[^"]* )?ak-(?:table-wrap|flow|kanban)[" ]/u.test(html);

/** The width an A4 sheet leaves between the exporter's side margins, in CSS pixels. */
export const PAPER_WIDTH = 672;

/** The part of a Playwright page the fit needs. */
export interface FitPage {
  evaluate(expression: string): Promise<unknown>;
}

/** Fits what the page holds to the surface it is about to be captured on. */
export async function settleStillFit(page: FitPage): Promise<void> {
  await page.evaluate(stillFitScript());
}
