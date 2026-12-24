/**
 * Escaping and serialization.
 *
 * Escaping happens at emission, per context. Nothing here is applied at parse
 * time: a value that is safe as text is not automatically safe as an attribute,
 * in a URL, or inside a `script` element, and the compiler must not pretend
 * otherwise.
 */

import { INLINE_MARKS, type InlineSpan, isInlineSpans } from '../inline-text.js';
import type { JsonValue } from '../json.js';

const TEXT_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/&/gu, '&amp;'],
  [/</gu, '&lt;'],
  [/>/gu, '&gt;'],
];

const ATTRIBUTE_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/&/gu, '&amp;'],
  [/</gu, '&lt;'],
  [/>/gu, '&gt;'],
  [/"/gu, '&quot;'],
  [/'/gu, '&#39;'],
  [/`/gu, '&#96;'],
  [/=/gu, '&#61;'],
  [/\r/gu, '&#13;'],
  [/\n/gu, '&#10;'],
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters must be matched in order to be stripped from attribute values
  [/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu, ''],
];

/** Escape text content for an element body. */
export function escapeText(value: string): string {
  let output = value;
  for (const [pattern, replacement] of TEXT_REPLACEMENTS) {
    output = output.replace(pattern, replacement);
  }
  return output;
}

/**
 * A backtick pair on one line, with at least one character between. The class
 * excludes the backtick itself, so each match scans only to the next backtick
 * and matching stays linear in the input length.
 */
const INLINE_CODE = /`([^`\r\n]+)`/gu;

/**
 * A double-asterisk pair on one line whose content neither starts nor ends with
 * whitespace and holds no asterisk. Excluding `*` from the class bounds each
 * attempt at the next asterisk, so matching stays linear in the input length,
 * and the whitespace rule keeps arithmetic such as `2 ** 8 ** 2` literal.
 */
const INLINE_STRONG = /\*\*(?=[^\s*])([^*\r\n]*[^\s*])\*\*/gu;

type CodeSpan = { readonly start: number; readonly end: number; readonly content: string };

function codeSpansOf(value: string): CodeSpan[] {
  const spans: CodeSpan[] = [];
  for (const match of value.matchAll(INLINE_CODE)) {
    const content = match[1] ?? '';
    if (content.trim() === '') continue;
    spans.push({ start: match.index, end: match.index + match[0].length, content });
  }
  return spans;
}

function maskCodeSpans(value: string, spans: readonly CodeSpan[]): string {
  let masked = '';
  let last = 0;
  for (const span of spans) {
    masked += value.slice(last, span.start) + 'x'.repeat(span.end - span.start);
    last = span.end;
  }
  return masked + value.slice(last);
}

/**
 * Escapes consecutive ranges of one value, wrapping the code spans in each
 * range in `<code>`. Ranges must come in order and never split a span.
 */
function codeRangeEscaper(value: string, spans: readonly CodeSpan[]) {
  let next = 0;
  return (start: number, end: number): string => {
    let output = '';
    let last = start;
    for (let span = spans[next]; span !== undefined && span.end <= end; span = spans[++next]) {
      output += escapeText(value.slice(last, span.start));
      output += `<code>${escapeText(span.content)}</code>`;
      last = span.end;
    }
    return output + escapeText(value.slice(last, end));
  };
}

/**
 * Escape prose text, rendering each backtick pair as inline `<code>` and each
 * `**double-asterisk**` pair as `<strong>`.
 *
 * These are the only markup prose text can produce: no other Markdown is
 * recognized. Every segment goes through `escapeText` before it is wrapped, so
 * a span such as `` `<script>` `` stays inert text. Code spans are found first
 * and stay literal inside, so `` `a ** b` `` keeps its asterisks. A strong pair
 * can hold code spans: each span is masked with a neutral character before
 * pairing, so a marker inside a span never pairs with one outside it. Pairing
 * runs left to right; an unpaired marker, an empty pair, or a pair holding only
 * whitespace stays literal.
 */
export function escapeInlineText(value: string): string {
  const spans = codeSpansOf(value);
  const escapeRange = codeRangeEscaper(value, spans);
  let output = '';
  let last = 0;
  for (const match of maskCodeSpans(value, spans).matchAll(INLINE_STRONG)) {
    const end = match.index + match[0].length;
    output += escapeRange(last, match.index);
    output += `<strong>${escapeRange(match.index + 2, end - 2)}</strong>`;
    last = end;
  }
  return output + escapeRange(last, value.length);
}

/** Escape a value for a double-quoted attribute. */
export function escapeAttribute(value: string): string {
  let output = value;
  for (const [pattern, replacement] of ATTRIBUTE_REPLACEMENTS) {
    output = output.replace(pattern, replacement);
  }
  return output;
}

/** Characters that are never valid unescaped in an emitted URL reference. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control and space characters must be percent-encoded, so they must be matched
const URL_UNSAFE = /[\u0000-\u0020"<>\\^`{|}\u007f-\u009f]/gu;

/**
 * Percent-encode a URL for emission.
 *
 * Scheme policy is enforced by the URL policy module before this runs; this
 * function only guarantees that the emitted reference cannot break out of the
 * attribute or introduce a control character.
 */
export function escapeUrl(value: string): string {
  return value.replace(URL_UNSAFE, (character) =>
    Array.from(new TextEncoder().encode(character))
      .map((byte) => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`)
      .join(''),
  );
}

/**
 * Serialize embedded data for a `script type="application/json"` element.
 *
 * `<` and `>` are escaped so a value can never close the element, and the two
 * Unicode line separators are escaped because they terminate a JavaScript line
 * even inside a string literal.
 */
export function serializeJsonForScript(value: unknown): string {
  return JSON.stringify(value ?? null)
    .replace(/</gu, '\\u003c')
    .replace(/>/gu, '\\u003e')
    .replace(/&/gu, '\\u0026')
    .replace(/\u2028/gu, '\\u2028')
    .replace(/\u2029/gu, '\\u2029');
}

/**
 * Serialize a JSON payload for a `data-*` attribute (not for a script body).
 * Kept separate from `serializeJsonForScript` so the two contexts cannot be
 * confused.
 */
export function serializeJsonForAttribute(value: unknown): string {
  return escapeAttribute(JSON.stringify(value ?? null));
}

export interface AttributeValue {
  [name: string]: string | number | boolean | undefined | null;
}

/**
 * Render attributes in a fixed order.
 *
 * Ordering is deterministic regardless of the object's insertion order, so two
 * runs of the compiler cannot differ because of how a renderer happened to
 * build its attribute map.
 */
export function renderAttributes(attributes: AttributeValue): string {
  const names = Object.keys(attributes)
    .filter((name) => {
      const value = attributes[name];
      return value !== undefined && value !== null && value !== false;
    })
    .sort();
  if (names.length === 0) return '';
  const parts: string[] = [];
  for (const name of names) {
    const value = attributes[name];
    if (value === true) {
      parts.push(` ${name}`);
      continue;
    }
    parts.push(` ${name}="${escapeAttribute(String(value))}"`);
  }
  return parts.join('');
}

/**
 * Render one prose value: a string through `escapeInlineText`, byte for byte
 * as before, or typed spans with their marks and links. Span text is escaped
 * literally, so a backtick or `**` inside a span stays as written. Marks nest
 * in a fixed order (strong, em, code) and a link wraps them, so the bytes never
 * depend on the order the author listed the marks in. With `links: false` (a
 * value rendered inside another link) a span keeps its marks and drops its
 * link, since links cannot nest.
 */
export function inlineHtml(
  value: JsonValue | undefined,
  options: { fallback?: string; links?: boolean } = {},
): string {
  if (typeof value === 'string') return escapeInlineText(value);
  if (!isInlineSpans(value)) return escapeInlineText(options.fallback ?? '');
  return value
    .map((span) => {
      const marks = new Set(span.marks ?? []);
      let html = escapeText(span.text);
      for (const mark of [...INLINE_MARKS].reverse()) {
        if (marks.has(mark)) html = `<${mark}>${html}</${mark}>`;
      }
      if (span.href !== undefined && options.links !== false) {
        html = `<a href="${escapeAttribute(escapeUrl(span.href))}" rel="noreferrer noopener">${html}</a>`;
      }
      return html;
    })
    .join('');
}

/**
 * A prose value split into paragraph HTML at blank lines, as `rich-text` and
 * story bodies render it. A string keeps its exact old path; spans split at a
 * blank line inside any span's text, keeping each piece's marks and link. Line
 * breaks inside a paragraph become spaces and empty paragraphs are dropped.
 */
export function inlineParagraphs(value: JsonValue | undefined): string[] {
  if (typeof value === 'string') {
    return value
      .split(/\n{2,}/u)
      .map((part) => part.trim())
      .filter((part) => part !== '')
      .map((part) => escapeInlineText(part.replace(/\n/gu, ' ')));
  }
  if (!isInlineSpans(value)) return [];
  const paragraphs: InlineSpan[][] = [[]];
  for (const span of value as InlineSpan[]) {
    span.text.split(/\n{2,}/u).forEach((piece, index) => {
      if (index > 0) paragraphs.push([]);
      if (piece !== '') paragraphs.at(-1)?.push({ ...span, text: piece.replace(/\n/gu, ' ') });
    });
  }
  return paragraphs
    .map((spans) => {
      const first = spans[0];
      const last = spans.at(-1);
      if (first !== undefined) spans[0] = { ...first, text: first.text.trimStart() };
      if (last !== undefined) spans[spans.length - 1] = { ...last, text: last.text.trimEnd() };
      return spans.filter((span) => span.text !== '');
    })
    .filter((spans) => spans.length > 0)
    .map((spans) => inlineHtml(spans as unknown as JsonValue));
}
