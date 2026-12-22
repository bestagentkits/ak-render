/**
 * The text a reader sees in one block of inline Markdown. Only complete,
 * recognised markup is removed: emphasis and strikethrough pairs that hug
 * words, code spans, links, images, autolinks, matched HTML elements and a few
 * entities. Everything else, `a < b`, `snake_case`, `Map<string>`, `~5`,
 * `3 * 4`, stays exactly as written. Block-level syntax is the caller's.
 */

type Token =
  | { kind: 'text'; value: string }
  | { kind: 'delimiter'; raw: string; open: boolean; close: boolean; used: boolean }
  | { kind: 'tag'; raw: string; name: string; closing: boolean; used: boolean };

const ELEMENTS = new Set(
  'a abbr b cite code del dfn div em font i ins kbd mark p q s small span strike strong sub sup u var'.split(
    ' ',
  ),
);

const TAG =
  /^<(\/?)([A-Za-z][A-Za-z0-9-]*)((?:\s+[A-Za-z_:][\w:.-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/u;
const AUTOLINK = /^<((?:https?|mailto):[^\s<>]*|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)>/u;
const ENTITY = /^&(amp|lt|gt|quot|apos|nbsp|#\d{1,6}|#x[0-9a-fA-F]{1,5});/u;
const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};
const PUNCTUATION = /[!-/:-@[-`{-~]/u;

/** A marker may open after these, and close before those. */
const BEFORE_OPEN = /[\s([{"'“‘«—–:*_~]/u;
const AFTER_CLOSE = /[\s.,;:!?)\]}"'”’»…—–*_~-]/u;
const QUOTE_OR_BRACKET = /[([{}\])"'“”‘’«»]/u;

function entity(name: string): string | undefined {
  if (!name.startsWith('#')) return NAMED[name];
  const code = name.startsWith('#x') ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : undefined;
}

/** `[label](target "title")` at `start`; the label and where the link ends. */
function link(source: string, start: number): { label: string; end: number } | undefined {
  let depth = 0;
  let i = start;
  for (; i < source.length; i += 1) {
    if (source[i] === '\\') i += 1;
    else if (source[i] === '[') depth += 1;
    else if (source[i] === ']') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  if (source[i + 1] !== '(') return undefined;
  const target = /^\(\s*(?:<[^<>]*>|(?:[^\s()]|\([^\s()]*\))*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/u;
  const found = target.exec(source.slice(i + 1));
  if (found === null) return undefined;
  return { label: source.slice(start + 1, i), end: i + 1 + found[0].length };
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const text = (value: string) => tokens.push({ kind: 'text', value });
  let i = 0;
  while (i < source.length) {
    const char = source[i] as string;
    const rest = () => source.slice(i);
    if (char === '\\' && PUNCTUATION.test(source[i + 1] ?? '')) {
      text(source[i + 1] as string);
      i += 2;
      continue;
    }
    if (char === '`') {
      const run = /^`+/u.exec(rest())?.[0] as string;
      const close = new RegExp(`(?<!\`)${run}(?!\`)`, 'u').exec(source.slice(i + run.length));
      if (close === null) {
        text(run);
        i += run.length;
        continue;
      }
      const code = source.slice(i + run.length, i + run.length + close.index);
      text(code.startsWith(' ') && code.endsWith(' ') && code.trim() ? code.slice(1, -1) : code);
      i += run.length * 2 + close.index;
      continue;
    }
    if (char === '<') {
      const auto = AUTOLINK.exec(rest());
      if (auto !== null) {
        text(auto[1] as string);
        i += auto[0].length;
        continue;
      }
      const tag = TAG.exec(rest());
      if (tag !== null) {
        const name = (tag[2] as string).toLowerCase();
        if (name === 'br') text(' ');
        else if (name === 'img') {
          text(/\salt\s*=\s*(?:"([^"]*)"|'([^']*)')/u.exec(tag[3] as string)?.[1] ?? '');
        } else if (ELEMENTS.has(name)) {
          tokens.push({ kind: 'tag', raw: tag[0], name, closing: tag[1] === '/', used: false });
        } else text(tag[0]);
        i += tag[0].length;
        continue;
      }
    }
    if (char === '[' || (char === '!' && source[i + 1] === '[')) {
      const found = link(source, char === '!' ? i + 1 : i);
      if (found !== undefined) {
        text(inlineText(found.label));
        i = found.end;
        continue;
      }
    }
    if (char === '&') {
      const match = ENTITY.exec(rest());
      const value = match === null ? undefined : entity(match[1] as string);
      if (match !== null && value !== undefined) {
        text(value);
        i += match[0].length;
        continue;
      }
    }
    if (char === '*' || char === '_' || char === '~') {
      let length = 1;
      while (source[i + length] === char) length += 1;
      const before = source[i - 1] ?? ' ';
      const after = source[i + length] ?? ' ';
      // A marker quoted or bracketed on its own is being talked about.
      const mentioned = QUOTE_OR_BRACKET.test(before) && QUOTE_OR_BRACKET.test(after);
      const usable = !mentioned && (char === '~' ? length === 2 : length <= 3);
      tokens.push({
        kind: 'delimiter',
        raw: source.slice(i, i + length),
        // `*.ts` and `src/*` are file patterns, not emphasis.
        open: usable && !/[\s./]/u.test(after) && BEFORE_OPEN.test(before),
        close: usable && !/[\s/]/u.test(before) && AFTER_CLOSE.test(after),
        used: false,
      });
      i += length;
      continue;
    }
    const plain = /^[^\\`<[!&*_~]+/u.exec(rest())?.[0] ?? char;
    text(plain);
    i += plain.length;
  }
  return tokens;
}

/** Mark the delimiters and tags that have a partner; the others are text. */
function pair(tokens: Token[]): void {
  const delimiters: number[] = [];
  const tags: number[] = [];
  tokens.forEach((token, at) => {
    if (token.kind === 'tag') {
      if (!token.closing) {
        tags.push(at);
        return;
      }
      for (let n = tags.length - 1; n >= 0; n -= 1) {
        const open = tokens[tags[n] as number] as Extract<Token, { kind: 'tag' }>;
        if (open.name !== token.name) continue;
        open.used = true;
        token.used = true;
        tags.length = n;
        break;
      }
      return;
    }
    if (token.kind !== 'delimiter') return;
    if (token.close) {
      for (let n = delimiters.length - 1; n >= 0; n -= 1) {
        const from = delimiters[n] as number;
        const open = tokens[from] as Extract<Token, { kind: 'delimiter' }>;
        if (open.raw !== token.raw || from === at - 1) continue;
        // `__init__` is a name, not a bold word.
        const inside = tokens.slice(from + 1, at);
        const [only] = inside;
        const dunder =
          token.raw === '__' &&
          inside.length === 1 &&
          only?.kind === 'text' &&
          /^[A-Za-z0-9]+$/u.test(only.value);
        if (dunder) break;
        open.used = true;
        token.used = true;
        delimiters.length = n;
        return;
      }
    }
    if (token.open) delimiters.push(at);
  });
}

export function inlineText(source: string): string {
  const tokens = tokenize(source);
  pair(tokens);
  return tokens
    .map((token) => (token.kind === 'text' ? token.value : token.used ? '' : token.raw))
    .join('');
}
