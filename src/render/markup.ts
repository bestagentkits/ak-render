/**
 * The tags of a compiled document, read once from left to right the way the
 * HTML parser reads them: comments, attribute values and raw-text elements are
 * each taken whole, so nothing written inside one can open or close another.
 * Where a browser could read a document two ways, the stricter reading is used.
 */

export interface Tag {
  name: string;
  closing: boolean;
  /** Every attribute in order, names lower-cased and values decoded. */
  attributes: readonly (readonly [string, string])[];
  /** The text of a `style` element. */
  text?: string;
}

/** Elements whose content is text up to their own end tag. */
const RAW_TEXT = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
]);
/** Inside these, `style` and `title` hold markup rather than text. */
const FOREIGN = new Set(['svg', 'math']);
/** Elements inside SVG and MathML whose content is HTML again. */
const HTML_INSIDE = new Set(['foreignobject', 'desc', 'title', 'mi', 'mo', 'mn', 'ms', 'mtext']);
/** HTML elements that end foreign content when they open inside it. */
const LEAVES_FOREIGN = new Set(
  'b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike sub sup table tt u ul var'.split(
    ' ',
  ),
);

const SPACE = /[\t\n\f\r ]/u;
const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  colon: ':',
  sol: '/',
  bsol: '\\',
  period: '.',
  lpar: '(',
  rpar: ')',
  commat: '@',
  Tab: '\t',
  NewLine: '\n',
  nbsp: '\u00a0',
};

const codePoint = (value: number): string =>
  value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : '\ufffd';

export function decodeEntities(value: string): string {
  return value.replace(
    /&(?:#[xX]([0-9a-fA-F]+);?|#(\d+);?|([a-zA-Z]+);)/gu,
    (whole, hex: string | undefined, decimal: string | undefined, name: string | undefined) => {
      if (hex !== undefined) return codePoint(Number.parseInt(hex, 16));
      if (decimal !== undefined) return codePoint(Number(decimal));
      return NAMED[name ?? ''] ?? whole;
    },
  );
}

/** CSS with its comments removed and its escapes spelled out. */
export function plainCss(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/gu, ' ')
    .replace(
      /\\(?:([0-9a-fA-F]{1,6})\s?|([\s\S]))/gu,
      (_, hex: string | undefined, char: string) =>
        hex === undefined ? char : codePoint(Number.parseInt(hex, 16)),
    );
}

function commentEnd(html: string, from: number): number {
  const short = /^-?>/u.exec(html.slice(from, from + 2));
  if (short !== null) return from + short[0].length;
  const close = /--!?>/gu;
  close.lastIndex = from;
  return close.exec(html) === null ? html.length : close.lastIndex;
}

export function readTags(html: string): Tag[] {
  const tags: Tag[] = [];
  const length = html.length;
  let foreign = 0;
  /** Open integration points: HTML inside foreign content, which does not end it. */
  let inside = 0;
  let at = 0;
  const skip = (pattern: RegExp): void => {
    while (at < length && pattern.test(html[at] as string)) at += 1;
  };
  const until = (pattern: RegExp): string => {
    const from = at;
    while (at < length && !pattern.test(html[at] as string)) at += 1;
    return html.slice(from, at);
  };

  while (at < length) {
    const open = html.indexOf('<', at);
    if (open < 0) break;
    at = open + 1;
    if (html.startsWith('!--', at)) {
      at = commentEnd(html, at + 3);
      continue;
    }
    const closing = html[at] === '/';
    if (closing) at += 1;
    if (!/[a-z]/iu.test(html[at] ?? '')) {
      // A declaration or a bogus comment ends at the next `>`; a lone `<` is text.
      if (closing || html[at] === '!' || html[at] === '?') {
        const end = html.indexOf('>', at);
        at = end < 0 ? length : end + 1;
      }
      continue;
    }
    const name = until(/[\t\n\f\r />]/u).toLowerCase();
    const attributes: [string, string][] = [];
    let selfClosing = false;
    while (at < length) {
      skip(/[\t\n\f\r ]/u);
      if (html[at] === '/') {
        at += 1;
        selfClosing = html[at] === '>';
        continue;
      }
      if (html[at] === '>' || at >= length) break;
      // A name may begin with `=`, so its first character is taken as it is.
      const first = html[at] as string;
      at += 1;
      const attribute = (first + until(/[\t\n\f\r />=]/u)).toLowerCase();
      skip(SPACE);
      let value = '';
      if (html[at] === '=') {
        at += 1;
        skip(SPACE);
        const quote = html[at];
        if (quote === '"' || quote === "'") {
          at += 1;
          const end = html.indexOf(quote, at);
          value = html.slice(at, end < 0 ? length : end);
          at = end < 0 ? length : end + 1;
        } else {
          value = until(/[\t\n\f\r >]/u);
        }
      }
      attributes.push([attribute, decodeEntities(value)]);
    }
    at += 1;
    const tag: Tag = { name, closing, attributes };
    tags.push(tag);
    // A tag that runs to the end of the file is still reported: the browser
    // drops it, but nothing the compiler writes should look like that.
    // `</p>`, `</br>` and HTML elements end SVG or MathML content in the browser.
    const leaves = closing ? name === 'p' || name === 'br' : LEAVES_FOREIGN.has(name);
    if (foreign > 0 && inside === 0 && leaves) foreign = 0;
    if (closing) {
      if (FOREIGN.has(name)) foreign = Math.max(0, foreign - 1);
      if (HTML_INSIDE.has(name)) inside = Math.max(0, inside - 1);
      if (foreign === 0) inside = 0;
      continue;
    }
    if (foreign > 0 && HTML_INSIDE.has(name) && !selfClosing) inside += 1;
    if (FOREIGN.has(name)) {
      if (!selfClosing) foreign += 1;
      continue;
    }
    if (name === 'plaintext') break;
    if (name === 'noscript' && foreign === 0) {
      // Raw text when scripts run, markup when they do not: read it both ways.
      const close = /<\/noscript(?=[\t\n\f\r />])/giu;
      close.lastIndex = at;
      const end = close.exec(html)?.index ?? length;
      tags.push(...readTags(html.slice(at, end)));
      at = end;
      continue;
    }
    if (!RAW_TEXT.has(name) || (foreign > 0 && name !== 'script')) {
      if (name === 'style') {
        const end = html.indexOf('</style', at);
        tag.text = html.slice(at, end < 0 ? length : end);
      }
      continue;
    }
    const close = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'giu');
    close.lastIndex = at;
    const end = close.exec(html)?.index ?? length;
    if (name === 'style') tag.text = html.slice(at, end);
    at = end;
  }
  return tags;
}

/** Attributes that make the browser fetch, submit or navigate on their own. */
const LOADS = new Set([
  'src',
  'poster',
  'data',
  'action',
  'formaction',
  'background',
  'manifest',
  'ping',
]);
const SETS = new Set(['srcset', 'imagesrcset']);
/** Elements whose `href` is fetched rather than followed. */
const HREF_LOADS = new Set(['link', 'image', 'use', 'feimage', 'script', 'base']);

/** A URL as the browser resolves it: no tabs or newlines, backslashes as slashes. */
const normal = (url: string): string =>
  url
    .replace(/[\t\n\r]/gu, '')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the parser trims them.
    .replace(/^[\u0000- ]+/u, '')
    .replace(/\\/gu, '/');

export const isRemoteUrl = (url: string): boolean =>
  /^(?:https?:|wss?:|ftp:|\/\/)/iu.test(normal(url));
export const isScriptUrl = (url: string): boolean =>
  /^(?:javascript|vbscript):/iu.test(normal(url));

function candidates(set: string): string[] {
  const urls: string[] = [];
  // A URL is a run without spaces, so commas inside a data URL stay with it.
  for (const match of set.matchAll(/[\s,]*(\S+?)(?:,+(?=\s|$)|(?=\s|$))[^,]*/gu)) {
    urls.push(match[1] as string);
  }
  return urls;
}

/** Every URL the tag would load, and every URL it links to. */
export function urlsOf(tag: Tag): { loads: string[]; links: string[] } {
  const loads: string[] = [];
  const links: string[] = [];
  for (const [name, value] of tag.attributes) {
    if (LOADS.has(name)) loads.push(value);
    else if (SETS.has(name)) loads.push(...candidates(value));
    else if (name === 'href' || name === 'xlink:href') {
      (HREF_LOADS.has(tag.name) ? loads : links).push(value);
    }
  }
  return { loads, links };
}

/** Whether a stylesheet, or a style attribute, would fetch from elsewhere. */
export function cssLoadsRemotely(css: string): boolean {
  return /(?:url|image-set|image)\(\s*["']?\s*(?:https?:|\/\/)/iu.test(plainCss(css));
}

export const cssImports = (css: string): boolean => /@import/iu.test(plainCss(css));
