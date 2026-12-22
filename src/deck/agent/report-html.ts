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

const TAG =
  /<(\/?)([A-Za-z][A-Za-z0-9-]*)((?:\s+[^\s"'=<>`/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/y;
const ATTRIBUTE = /([^\s"'=<>`/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/gu;
const HIDING = /display\s*:\s*none|visibility\s*:\s*hidden/iu;
/** Longer than any tag a person writes; a bound keeps the scan linear. */
const REACH = 4000;

/** Where runs of backticks pair up, as [start, end] in order. */
function quotations(html: string): [number, number][] {
  const runs = [...html.matchAll(/`+/gu)];
  const out: [number, number][] = [];
  const unmatched = new Set<number>();
  for (let i = 0; i < runs.length; i += 1) {
    const open = runs[i] as RegExpExecArray;
    const { length } = open[0];
    if (unmatched.has(length)) continue;
    let j = i + 1;
    while (j < runs.length && (runs[j] as RegExpExecArray)[0].length !== length) j += 1;
    const close = runs[j];
    if (close === undefined) unmatched.add(length);
    else {
      out.push([open.index, close.index]);
      i = j;
    }
  }
  return out;
}

export function htmlTokens(html: string): HtmlToken[] {
  const spans = quotations(html);
  let span = 0;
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
      TAG.lastIndex = 0;
      const found = TAG.exec(html.slice(at, at + REACH));
      if (found !== null) {
        const [raw, slash, name, attributes, self] = found as unknown as [
          string,
          string,
          string,
          string,
          string,
        ];
        end = at + raw.length;
        while ((spans[span]?.[1] ?? html.length) < at) span += 1;
        token = {
          kind: 'tag',
          quoted: (spans[span]?.[0] ?? html.length) < at,
          raw,
          name: name.toLowerCase(),
          closing: slash === '/',
          empty: self === '/',
          attributes,
          at,
        };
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
