/**
 * The text a reader sees in one block of inline Markdown. Only complete,
 * recognised markup is removed: emphasis and strikethrough pairs that hug
 * words, code spans, links, images, autolinks, matched HTML elements and a few
 * entities. Everything else, `a < b`, `snake_case`, `Map<string>`, `~5`,
 * `3 * 4`, stays exactly as written. Block-level syntax is the caller's.
 */

import { codeSpans } from './code-spans.js';
import type { Meter } from './hidden-markdown.js';

type Token =
  | { kind: 'text'; value: string }
  /** The start or end of a link's label, which markers do not pair across. */
  | { kind: 'edge'; opens: boolean }
  | { kind: 'delimiter'; raw: string; open: boolean; close: boolean; used: boolean }
  | { kind: 'tag'; raw: string; name: string; closing: boolean; used: boolean };

const ELEMENTS = new Set(
  'a abbr b cite code del dfn div em font i ins kbd mark p q s small span strike strong sub sup u var'.split(
    ' ',
  ),
);

/** Longer than any tag or link target a person writes; a bound keeps the scan linear. */
const REACH = 2000;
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

/** Where each `[` closes, matched in one pass. */
function brackets(source: string): Map<number, number> {
  const open: number[] = [];
  const out = new Map<number, number>();
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] === '\\') i += 1;
    else if (source[i] === '[') open.push(i);
    else if (source[i] === ']') {
      const from = open.pop();
      if (from !== undefined) out.set(from, i);
    }
  }
  return out;
}

const TARGET = /^\(\s*(?:<[^<>]*>|(?:[^\s()]|\([^\s()]*\))*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/u;
const RUN = /`+/y;
const PLAIN = /[^\\`<[\]!&*_~]+/y;

function tokenize(source: string, meter: Meter): Token[] {
  const closes = brackets(source);
  const spanEnd = codeSpans(source);
  /** Where a link's label ends, to where the link does. */
  const skips = new Map<number, number>();
  const tokens: Token[] = [];
  const text = (value: string) => tokens.push({ kind: 'text', value });
  let i = 0;
  while (i < source.length) {
    meter.steps += 1;
    const after = skips.get(i);
    if (after !== undefined) {
      tokens.push({ kind: 'edge', opens: false });
      i = after;
      continue;
    }
    const char = source[i] as string;
    const rest = () => source.slice(i, i + REACH);
    if (char === '\\' && PUNCTUATION.test(source[i + 1] ?? '')) {
      text(source[i + 1] as string);
      i += 2;
      continue;
    }
    if (char === '`') {
      RUN.lastIndex = i;
      const run = RUN.exec(source)?.[0] as string;
      const end = spanEnd(i);
      if (end === undefined) {
        text(run);
        i += run.length;
        continue;
      }
      const code = source.slice(i + run.length, end - run.length);
      text(code.startsWith(' ') && code.endsWith(' ') && code.trim() ? code.slice(1, -1) : code);
      meter.steps += end - i;
      i = end;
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
      const open = char === '!' ? i + 1 : i;
      const close = closes.get(open);
      if (close !== undefined && source[close + 1] === '(') {
        const found = TARGET.exec(source.slice(close + 1, close + 1 + REACH));
        if (found !== null) {
          // The label is read in the same pass, so links nest to any depth.
          skips.set(close, close + 1 + found[0].length);
          tokens.push({ kind: 'edge', opens: true });
          i = open + 1;
          continue;
        }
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
    PLAIN.lastIndex = i;
    const plain = PLAIN.exec(source)?.[0] ?? char;
    text(plain);
    i += plain.length;
  }
  return tokens;
}

/** Openers waiting for a partner, by marker or element name, in order. */
function waiting(meter: Meter) {
  const all: { key: string; at: number }[] = [];
  const by = new Map<string, number[]>();
  return {
    add(key: string, at: number) {
      all.push({ key, at });
      const own = by.get(key) ?? [];
      own.push(at);
      by.set(key, own);
    },
    of: (key: string): readonly number[] => by.get(key) ?? [],
    /** Forget every opener from `at` on. */
    drop(at: number) {
      while ((all.at(-1)?.at ?? -1) >= at) {
        meter.steps += 1;
        by.get((all.pop() as { key: string }).key)?.pop();
      }
    },
  };
}

/** Mark the delimiters and tags that have a partner; the others are text. */
function pair(tokens: Token[], meter: Meter): void {
  const delimiters = waiting(meter);
  const tags = waiting(meter);
  const labels: number[] = [];
  tokens.forEach((token, at) => {
    meter.steps += 1;
    if (token.kind === 'edge') {
      if (token.opens) labels.push(at);
      else delimiters.drop(labels.pop() ?? at);
      return;
    }
    if (token.kind === 'tag') {
      if (!token.closing) {
        tags.add(token.name, at);
        return;
      }
      const from = tags.of(token.name).at(-1);
      if (from === undefined) return;
      (tokens[from] as Extract<Token, { kind: 'tag' }>).used = true;
      token.used = true;
      tags.drop(from);
      return;
    }
    if (token.kind !== 'delimiter') return;
    if (token.close) {
      const openers = delimiters.of(token.raw);
      // Markers side by side hold nothing, so they are no pair.
      const from = openers.at(-1) === at - 1 ? openers.at(-2) : openers.at(-1);
      if (from !== undefined) {
        // `__init__` is a name, not a bold word.
        const only = tokens[from + 1];
        const dunder =
          token.raw === '__' &&
          at - from === 2 &&
          only?.kind === 'text' &&
          /^[A-Za-z0-9]+$/u.test(only.value);
        if (!dunder) {
          (tokens[from] as Extract<Token, { kind: 'delimiter' }>).used = true;
          token.used = true;
          delimiters.drop(from);
          return;
        }
      }
    }
    if (token.open) delimiters.add(token.raw, at);
  });
}

export function inlineText(source: string, meter: Meter = { steps: 0 }): string {
  const tokens = tokenize(source, meter);
  pair(tokens, meter);
  return tokens
    .map((token) => {
      if (token.kind === 'text') return token.value;
      return token.kind === 'edge' || token.used ? '' : token.raw;
    })
    .join('');
}
