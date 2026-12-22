/**
 * The block structure of Markdown, one line at a time and in linear time: just
 * enough of CommonMark to say which lines are code and where quotes, lists and
 * table rows are. Only the reading limits rest on it, never what a deck says.
 * A line is called code only when the parser will read it as code; anything
 * doubtful is prose, which counts.
 */

import { isBlank, trimSpace, trimSpaceStart } from './report-space.js';

export interface Line {
  kind: 'blank' | 'code' | 'break' | 'row' | 'text';
  /** Quote and list markers written on this line. */
  markers: number;
  /** A marker or heading here begins a new passage. */
  starts: boolean;
  /** What follows the containers. */
  text: string;
  /** It reaches inside every quote and list item that was open. */
  inside: boolean;
  /** A line of an HTML block, which the parser does not look into. */
  raw: boolean;
}

type Container = { quote: true } | { quote: false; indent: number };
interface Fence {
  mark: string;
  depth: number;
}
interface Html {
  /** Undefined: ends at a blank line. */
  end: RegExp | undefined;
  depth: number;
}

const QUOTE = /^ {0,3}> ?/u;
const ITEM = /^( {0,3})([-*+]|(\d{1,9})[.)])( *)(?=$|(?<= ))/u;
const FOOTNOTE = /^ {0,3}\[\^[^\] \t]{1,999}\]: */u;
const FENCE = /^ {0,3}(?:(`{3,})[^`]*|(~{3,})[^\n]*)$/u;
const BREAK = /^ {0,3}([-*_])(?: *\1){2,} *$/u;
const HEADING = /^ {0,3}#{1,6}(?: |$)/u;
const UNDERLINE = /^ {0,3}(?:=+|-+) *$/u;
/** One column of a delimiter row. */
const COLUMN = /^ *:?-+:? *$/u;
const INDENT = /^ {0,3}/u;
/** A line that starts no block, so it can stay in a table. */
const ROW_START = /^ {0,3}(?:\||\p{L})/u;
/** A header cell with something in it; the parser makes no table of bare bars. */
const CELL = /[^ |]/u;
/** A backslash and what it escapes. */
const ESCAPED = /\\[\s\S]/gu;
/** Past this many on one line the limits refuse it, so no more are followed. */
const DEEPEST = 64;

const BLOCK_NAMES =
  'address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul';
/** How each kind of HTML block starts, and what ends it. */
const HTML: readonly (readonly [RegExp, RegExp | undefined])[] = [
  [/^ {0,3}<(?:script|pre|style|textarea)(?: |>|$)/iu, /<\/(?:script|pre|style|textarea)>/iu],
  [/^ {0,3}<!--/u, /-->/u],
  [/^ {0,3}<\?/u, /\?>/u],
  [/^ {0,3}<!\[CDATA\[/u, /\]\]>/u],
  [/^ {0,3}<![A-Za-z]/u, />/u],
  [new RegExp(`^ {0,3}</?(?:${BLOCK_NAMES})(?: |/?>|$)`, 'iu'), undefined],
];
/** Any other tag alone on its line, which cannot interrupt a paragraph. */
const LONE_TAG =
  /^ {0,3}<\/?[A-Za-z][A-Za-z0-9-]*(?: +[A-Za-z_:][A-Za-z0-9_.:-]*(?: *= *(?:"[^"]*"|'[^']*'|[^ "'=<>`]+))?)* *\/?> *$/u;

/** Tabs as the spaces they stand for. */
function untab(line: string): string {
  if (!line.includes('\t')) return line;
  const out: string[] = [];
  let column = 0;
  for (const part of line.split(/(\t)/u)) {
    const piece = part === '\t' ? ' '.repeat(4 - (column % 4)) : part;
    out.push(piece);
    column += piece.length;
  }
  return out.join('');
}

const indentOf = (text: string): number => text.length - trimSpaceStart(text).length;

/** Whether a line can make a table of the line above. */
function delimits(text: string): boolean {
  const columns = text.replace(INDENT, '').split('|');
  if (columns.length > 1 && columns[0] === '') columns.shift();
  if (columns.length > 1 && isBlank(columns.at(-1) as string)) columns.pop();
  return columns.every((column) => COLUMN.test(column));
}
const cells = (row: string): number =>
  trimSpace(row.replace(ESCAPED, ''))
    .replace(/^\||\|$/gu, '')
    .split('|').length;
/** Whether a line could be a row: it holds a pipe and starts nothing else. */
const rowlike = (text: string): boolean =>
  ROW_START.test(text) && text.replace(ESCAPED, '').includes('|');

export function* readLines(source: string): Generator<Line> {
  let open: Container[] = [];
  let fence: Fence | undefined;
  let html: Html | undefined;
  /** The paragraph line a delimiter row would make a header. */
  let paragraph: string | undefined;
  let table = false;
  /** The paragraph line may head a table: it is the first of its paragraph. */
  let headed = false;
  /** The line before was blank or a heading. */
  let fresh = true;
  /** The open paragraph starts like a link definition, so it may be one. */
  let defining = false;
  // The parser has habits around lazy lines and raw HTML in quotes and lists
  // that are not followed here. After either, no line is passed over as code:
  // counting too much refuses a little early, counting too little does not end.
  let contained = false;
  let doubt = false;
  let blankBefore = true;
  /** Indented code came last, which the parser is not done with. */
  let indented = false;

  for (const raw of source.split('\n')) {
    const line = untab(raw.endsWith('\r') ? raw.slice(0, -1) : raw);
    let at = 0;
    let matched = 0;
    let markers = 0;
    for (const container of open) {
      const rest = line.slice(at);
      if (container.quote) {
        const found = QUOTE.exec(rest);
        if (found === null) break;
        at += found[0].length;
        markers += 1;
      } else if (!isBlank(rest)) {
        if (indentOf(rest) < container.indent) break;
        at += container.indent;
      }
      matched += 1;
    }
    let rest = line.slice(at);
    const inside = open.length > 0 && matched === open.length;
    const blank = isBlank(line);
    if (!blank && !blankBefore && matched < open.length) doubt = true;
    blankBefore = blank;
    const begins = fresh;
    fresh = blank;
    const say = (kind: Line['kind'], starts = false): Line => ({
      kind: kind === 'code' && doubt ? 'text' : kind,
      markers,
      starts,
      text: rest,
      inside,
      raw: false,
    });

    if (fence !== undefined) {
      if (matched >= fence.depth) {
        const closing = trimSpace(rest);
        if (
          indentOf(rest) <= 3 &&
          closing.startsWith(fence.mark) &&
          closing === (fence.mark[0] as string).repeat(closing.length)
        ) {
          fence = undefined;
        }
        yield say('code');
        continue;
      }
      fence = undefined;
    }
    if (html !== undefined) {
      if (matched >= html.depth && !(html.end === undefined && isBlank(rest))) {
        if (html.end?.test(rest)) html = undefined;
        yield { ...say('text'), raw: true };
        continue;
      }
      html = undefined;
    }

    const continuing = paragraph !== undefined || indented;
    // Indented code runs on over blank lines.
    if (!isBlank(rest)) indented = false;

    // Containers this line opens.
    const opened: Container[] = [];
    while (markers <= DEEPEST) {
      const quote = QUOTE.exec(rest);
      if (quote !== null) {
        opened.push({ quote: true });
        markers += 1;
        rest = rest.slice(quote[0].length);
        continue;
      }
      if (BREAK.test(rest)) break;
      const footnote = FOOTNOTE.exec(rest);
      if (footnote !== null) {
        opened.push({ quote: false, indent: 4 });
        markers += 1;
        rest = rest.slice(footnote[0].length);
        continue;
      }
      const item = ITEM.exec(rest);
      if (item === null) break;
      const [whole, lead, marker, start, space] = item as unknown as string[];
      const empty = rest.length === (whole as string).length;
      // What may not interrupt a paragraph is a line of it.
      // The parser holds every container opened on such a line to this.
      const interrupting = continuing && matched === open.length;
      if (interrupting && (empty || (start !== undefined && start !== '1'))) break;
      const gap = empty || (space as string).length > 4 ? 1 : (space as string).length;
      opened.push({
        quote: false,
        indent: (lead as string).length + (marker as string).length + gap,
      });
      markers += 1;
      rest = rest.slice((lead as string).length + (marker as string).length + gap);
    }

    if (isBlank(rest)) {
      open = [...open.slice(0, matched), ...opened];
      paragraph = undefined;
      table = false;
      yield say('blank');
      continue;
    }

    contained ||= open.length > 0 || opened.length > 0;
    const fenced = FENCE.exec(rest);
    const breaks = BREAK.test(rest);
    const heading = HEADING.test(rest);
    const block = HTML.find(([start]) => start.test(rest));
    if (opened.length === 0 && matched < open.length) {
      // A line of an open paragraph continues it without its markers. A tag
      // alone on such a line does not: it starts HTML outside the container.
      const starting = block !== undefined || LONE_TAG.test(rest);
      if (paragraph !== undefined && !fenced && !breaks && !heading && !starting) {
        paragraph = rest;
        // A table takes no lazy line.
        table = false;
        headed = false;
        yield say('text');
        continue;
      }
      open = open.slice(0, matched);
      paragraph = undefined;
      table = false;
    } else if (opened.length > 0) {
      open = [...open.slice(0, matched), ...opened];
      paragraph = undefined;
      table = false;
    }
    const starts = opened.length > 0;

    if (indentOf(rest) >= 4 && paragraph === undefined) {
      indented = true;
      yield say('code', starts);
      continue;
    }
    if (fenced !== null) {
      fence = { mark: (fenced[1] ?? fenced[2]) as string, depth: open.length };
      paragraph = undefined;
      table = false;
      yield say('code', starts);
      continue;
    }
    // In doubt a line is no row, so its passage keeps being counted.
    const here = !doubt && !starts && matched === open.length && indentOf(rest) <= 3;
    if (table) table = here && rowlike(rest);
    else if (here && headed && paragraph !== undefined && rest.includes('|') && delimits(rest)) {
      table = cells(paragraph) === cells(rest);
    }
    headed = false;
    // Under a definition alone this is text, not a heading's underline.
    if (paragraph !== undefined && !defining && UNDERLINE.test(rest)) {
      paragraph = undefined;
      table = false;
      yield say('break');
      continue;
    }
    if (breaks) {
      paragraph = undefined;
      table = false;
      yield say('break');
      continue;
    }
    if (heading) {
      fresh = true;
      paragraph = undefined;
      table = false;
      yield say('text', true);
      continue;
    }
    const lone = paragraph === undefined && LONE_TAG.test(rest);
    if (block !== undefined || lone) {
      doubt ||= contained;
      const end = block?.[1];
      if (!end?.test(rest)) html = { end, depth: open.length };
      paragraph = undefined;
      table = false;
      yield { ...say('text', starts), raw: true };
      continue;
    }
    defining = paragraph === undefined ? trimSpaceStart(rest).startsWith('[') : defining;
    headed =
      paragraph === undefined && begins && indentOf(rest) <= 3 && rowlike(rest) && CELL.test(rest);
    paragraph = rest;
    yield say(table ? 'row' : 'text', starts);
  }
}
