/**
 * The HTML of a report, one tag, comment or run of text at a time. The parser
 * hands over a block of HTML as one string and inline tags as nodes of their
 * own, so what an element hides is decided over this stream, never by searching
 * the report.
 */

export type HtmlToken =
  | { kind: 'text'; value: string; at: number }
  | { kind: 'comment'; closed: boolean; at: number }
  /** A declaration or processing instruction: markup with nothing to show. */
  | { kind: 'other'; at: number }
  /** What starts as a tag and cannot be read as one; `rest` is what it says. */
  | { kind: 'broken'; name: string; rest: string; at: number }
  | {
      kind: 'tag';
      raw: string;
      name: string;
      closing: boolean;
      empty: boolean;
      attributes: string;
      /** Written between backticks, as a mention of the tag. */
      quoted: boolean;
      at: number;
    };

const NAME = /[A-Za-z][A-Za-z0-9-]*/y;
const SPACE = /\s*/y;
const KEY = /[^\s"'=<>`/]+/y;
const EQUALS = /\s*=\s*/y;
const BARE = /[^\s"'=<>`]+/y;
const ATTRIBUTE = /([^\s"'=<>`/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/gu;
const HIDING = /display\s*:\s*none|visibility\s*:\s*hidden/iu;

const past = (pattern: RegExp, text: string, from: number): number => {
  pattern.lastIndex = from;
  return pattern.test(text) ? pattern.lastIndex : from;
};

/**
 * A scanner of the tags of one string, an attribute at a time and of any
 * length. It remembers where a scan failed and where the next quote is, so
 * reading every `<` of the string takes linear time in all.
 */
function tagScanner(html: string) {
  const dead = new Set<number>();
  const quotes = new Map<string, { from: number; at: number }>();
  const nextQuote = (mark: string, from: number): number => {
    const known = quotes.get(mark);
    if (known !== undefined && known.from <= from && (known.at < 0 || known.at >= from)) {
      return known.at;
    }
    const at = html.indexOf(mark, from);
    quotes.set(mark, { from, at });
    return at;
  };
  /** The tag that starts at `at`, or undefined when none is complete there. */
  return (at: number) => {
    const slash = html[at + 1] === '/';
    const start = at + (slash ? 2 : 1);
    const after = past(NAME, html, start);
    if (after === start) return undefined;
    const seen: number[] = [];
    let position = after;
    while (!dead.has(position)) {
      seen.push(position);
      const spaced = past(SPACE, html, position);
      const empty = html.startsWith('/>', spaced);
      if (empty || html[spaced] === '>') {
        return {
          end: spaced + (empty ? 2 : 1),
          name: html.slice(start, after),
          closing: slash,
          empty,
          attributes: html.slice(after, spaced),
        };
      }
      const key = past(KEY, html, spaced);
      if (spaced === position || key === spaced) break;
      position = key;
      const equals = past(EQUALS, html, key);
      if (equals === key) continue;
      const mark = html[equals];
      if (mark === '"' || mark === "'") {
        const close = nextQuote(mark, equals + 1);
        if (close < 0) break;
        position = close + 1;
      } else {
        position = past(BARE, html, equals);
        if (position === equals) break;
      }
    }
    for (const position of seen) dead.add(position);
    return undefined;
  };
}

const BROKEN = /<\/?([A-Za-z][A-Za-z0-9-]*)(?=[\s/"'=`<]|$)/y;

/**
 * An element, or anything with attributes, that is written but never completed.
 * Text such as `a<b` with no attributes is left as text.
 */
function unreadable(html: string, at: number) {
  BROKEN.lastIndex = at;
  const found = BROKEN.exec(html);
  if (found === null) return undefined;
  const name = (found[1] as string).toLowerCase();
  const end = at + found[0].length;
  const rest = html.slice(end, end + 200);
  const element = SILENT.has(name) || MEDIA.has(name) || BLOCK.has(name) || INLINE.has(name);
  const written = element || /^[^<>]*=\s*["']/u.test(rest);
  return written && html[end] !== undefined ? { name, end, rest } : undefined;
}

/** Where a run of text in a block of HTML ends: at a line or at any tag. */
const RUN_END = /\n|<\/?[A-Za-z]/g;
/** A tag the backticks touch, or pad by one space on each side as code is padded. */
const ONE_TAG = /^( ?)<[^<>]*>\1$/u;
const WORD_END = /[\p{L}\p{M}\p{N}]$/u;
/** What stands before and after a code span written in a sentence. */
const OPENS_AFTER = /(?:^|[\s("'“‘[>])$/u;
const CLOSES_BEFORE = /^(?:$|[\s.,;:!?)"'”’\]<])/u;
/** The key or the character a backtick is when an element holds it alone. */
const HELD_OPEN = /<(?:kbd|code)(?:\s[^<>]*)?>[ \t]*$/iu;
const HELD_CLOSE = /^[ \t]*<\/(?:kbd|code)[ \t]*>/iu;

/**
 * The runs of backticks that can quote. One that is all a `<kbd>` or `<code>`
 * holds, or that stands inside a longer code span of one run of text, is a
 * character to be read: it neither pairs nor counts.
 */
function ticks(html: string): RegExpMatchArray[] {
  const runs = [...html.matchAll(/`+/gu)].filter(
    (run) =>
      !HELD_OPEN.test(html.slice(Math.max((run.index as number) - 80, 0), run.index)) ||
      !HELD_CLOSE.test(html.slice((run.index as number) + run[0].length).slice(0, 80)),
  );
  const last = new Map<number, number>();
  const closer: (number | undefined)[] = [];
  for (let i = runs.length - 1; i >= 0; i -= 1) {
    const { length } = (runs[i] as RegExpMatchArray)[0];
    closer[i] = last.get(length);
    last.set(length, i);
  }
  const ends = Array.from(html.matchAll(RUN_END), (found) => found.index);
  let passed = 0;
  const out: RegExpMatchArray[] = [];
  for (let i = 0; i < runs.length; i += 1) {
    const open = runs[i] as RegExpMatchArray;
    out.push(open);
    const next = closer[i];
    if (next === undefined || open[0].length < 2) continue;
    const close = runs[next] as RegExpMatchArray;
    while ((ends[passed] ?? html.length) < (open.index as number)) passed += 1;
    if ((ends[passed] ?? html.length) < (close.index as number)) continue;
    const { length } = open[0];
    for (i += 1; i < next; i += 1) {
      const inner = runs[i] as RegExpMatchArray;
      if (inner[0].length > length) out.push(inner);
    }
    out.push(close);
  }
  return out;
}

/**
 * Where runs of backticks quote what is between them, as [start, end] in order.
 * Runs of one length pair off in order along a line, and both of a pair are used
 * up whether it quotes or not: it quotes when both stand in one run of text, or
 * right around one tag. Around a tag it must also be plain which run opens: not
 * one that ends a word, and not on a line with an odd number of them, where one
 * may be a lone backtick, unless the pair is set off as code in a sentence is.
 * In doubt the tag is real, so struck text is listed.
 */
function quotations(html: string): [number, number][] {
  const runs = ticks(html) as RegExpExecArray[];
  // The next run of the same length, found from the end, once for them all.
  const partner: number[] = [];
  const nearest = new Map<number, number>();
  for (let i = runs.length - 1; i >= 0; i -= 1) {
    const { length } = (runs[i] as RegExpExecArray)[0];
    partner[i] = nearest.get(length) ?? -1;
    nearest.set(length, i);
  }
  const ends = runs.length > 1 ? Array.from(html.matchAll(RUN_END), (found) => found.index) : [];
  const lines = runs.length > 1 ? Array.from(html.matchAll(/\n/gu), (found) => found.index) : [];
  /** The line and length of each run, and how many share them. */
  const alike: string[] = [];
  const count = new Map<string, number>();
  let line = 0;
  for (const [i, run] of runs.entries()) {
    while ((lines[line] ?? html.length) < run.index) line += 1;
    const key = `${line}:${run[0].length}`;
    alike[i] = key;
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  let passed = 0;
  line = 0;
  /** The closing runs of pairs already made. */
  const used = new Set<number>();
  /** Where the last quotation ends. */
  let quotedTo = 0;
  const out: [number, number][] = [];
  for (let i = 0; i < runs.length; i += 1) {
    const open = runs[i] as RegExpExecArray;
    const next = partner[i] as number;
    const close = runs[next];
    if (close === undefined || used.has(i) || open.index < quotedTo) continue;
    const from = open.index + open[0].length;
    while ((ends[passed] ?? html.length) < from) passed += 1;
    while ((lines[line] ?? html.length) < from) line += 1;
    const apart = (ends[passed] ?? html.length) < close.index;
    const mention = () =>
      ONE_TAG.test(html.slice(from, close.index)) &&
      !WORD_END.test(html.slice(Math.max(open.index - 2, 0), open.index)) &&
      ((count.get(alike[i] as string) as number) % 2 === 0 ||
        (OPENS_AFTER.test(html.slice(Math.max(open.index - 2, 0), open.index)) &&
          CLOSES_BEFORE.test(html.slice(close.index + close[0].length).slice(0, 2))));
    if (apart && !mention()) {
      // A run on a later line is not a partner this one uses up.
      if ((lines[line] ?? html.length) > close.index) used.add(next);
      continue;
    }
    out.push([open.index, close.index]);
    used.add(next);
    quotedTo = close.index + 1;
  }
  return out;
}

/** An inline element and the text it holds, without tags. */
const HELD_TEXT =
  /<(a|abbr|b|bdi|bdo|big|cite|code|em|font|i|kbd|mark|q|samp|small|span|strong|sub|sup|tt|u|var)(?=[\s>])[^<>]*>([^<]*)<\/\1\s*>/giu;

/**
 * Whether an inline element holds a backtick that could pair with one outside
 * it. One that is all a `<kbd>` or `<code>` holds pairs with none.
 */
export function loneTick(html: string): boolean {
  for (const [, name = '', held = ''] of html.matchAll(HELD_TEXT)) {
    if (/^(?:kbd|code)$/iu.test(name) && /^[ \t]*`+[ \t]*$/u.test(held)) continue;
    if ((held.match(/`+/gu)?.length ?? 0) % 2 === 1) return true;
  }
  return false;
}

export function htmlTokens(html: string): HtmlToken[] {
  const spans = quotations(html);
  let span = 0;
  const scan = tagScanner(html);
  const out: HtmlToken[] = [];
  let from = 0;
  const text = (to: number) => {
    if (to > from) out.push({ kind: 'text', value: html.slice(from, to), at: from });
  };
  let at = html.indexOf('<');
  while (at >= 0) {
    let end = 0;
    let token: HtmlToken | undefined;
    if (html.startsWith('<!--', at)) {
      const close = html.indexOf('-->', at + 2);
      end = close < 0 ? html.length : close + 3;
      token = { kind: 'comment', closed: close >= 0, at };
    } else if (html[at + 1] === '!' || html[at + 1] === '?') {
      const close = html.indexOf('>', at);
      end = close < 0 ? html.length : close + 1;
      token = { kind: 'other', at };
    } else {
      const found = scan(at);
      while ((spans[span]?.[1] ?? html.length) < at) span += 1;
      const quoted = (spans[span]?.[0] ?? html.length) < at;
      if (found !== undefined) {
        end = found.end;
        token = {
          kind: 'tag',
          quoted,
          raw: html.slice(at, end),
          name: found.name.toLowerCase(),
          closing: found.closing,
          empty: found.empty,
          attributes: found.attributes,
          at,
        };
      } else if (!quoted) {
        const broken = unreadable(html, at);
        if (broken !== undefined) {
          end = broken.end;
          token = { kind: 'broken', name: broken.name, rest: broken.rest, at };
        }
      }
    }
    if (token === undefined) {
      at = html.indexOf('<', at + 1);
      continue;
    }
    text(at);
    out.push(token);
    from = end;
    at = html.indexOf('<', end);
  }
  text(html.length);
  return out;
}

export const hides = (attributes: string): boolean =>
  [...attributes.matchAll(ATTRIBUTE)].some(([, name, value]) => {
    const key = (name as string).toLowerCase();
    return key === 'hidden' || (key === 'style' && HIDING.test(value ?? ''));
  });

const names = (list: string) => new Set(list.split(' '));

/** Text inside these is never shown, and a tag inside them opens nothing. */
export const SILENT = names('script style template');
/** Shown as a picture or a player, which a talk outline does not carry. */
export const MEDIA = names('audio canvas embed iframe img object picture svg video');
export const VOID = names('area base br col embed hr img input link meta source track wbr');
/** Elements that break text apart. */
export const BLOCK = names(
  'address article aside blockquote body br caption center col colgroup dd details dialog dir div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hr html legend li link main menu meta nav noscript ol optgroup option p pre section source summary table tbody td tfoot th thead title tr track ul button label input select textarea',
);
/** Elements within a line of text. */
export const INLINE = names(
  'a abbr b bdi bdo big cite code data del dfn em font i ins kbd mark q rp rt ruby s samp small span strike strong sub sup time tt u var wbr',
);
