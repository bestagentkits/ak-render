/**
 * Typed inline text.
 *
 * A prose (`text`) prop takes either a string, which keeps the backtick and
 * `**bold**` rendering it always had, or a list of typed spans:
 *
 *   [{ text: 'Read the ' }, { text: 'guide', href: 'docs/guide.html', marks: ['strong'] }]
 *
 * A span's text is always literal: no markup is recognized inside it, and the
 * marks and the link are the only structure. There is no raw HTML form.
 * Validation lives with the prop schema; this module holds the shape, the
 * plain-text projection every non-HTML reader uses, and nothing that renders.
 */

import { isPlainObject, type JsonValue } from './json.js';

/** Marks a span may carry, in the order they nest when rendered (outermost first). */
export const INLINE_MARKS = ['strong', 'em', 'code'] as const;
export type InlineMark = (typeof INLINE_MARKS)[number];

/** The keys a span may carry. */
export const INLINE_SPAN_KEYS = ['text', 'marks', 'href'] as const;

/** Most spans in one text value. */
export const MAX_INLINE_SPANS = 200;

export interface InlineSpan {
  text: string;
  marks?: InlineMark[];
  href?: string;
}

/**
 * True for a validated span list: a non-empty array of objects that each hold
 * a string `text` and no key outside `text`, `marks` and `href`. The key check
 * keeps an ordinary list of `{ text, done }` items from reading as spans.
 */
export function isInlineSpans(value: unknown): value is InlineSpan[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (span) =>
        isPlainObject(span) &&
        typeof span.text === 'string' &&
        Object.keys(span).every((key) => (INLINE_SPAN_KEYS as readonly string[]).includes(key)),
    )
  );
}

/**
 * The plain text of a prose value: the string itself, or the spans' text
 * joined with nothing between. Undefined for any other value.
 */
export function inlinePlainText(value: JsonValue | undefined): string | undefined {
  if (typeof value === 'string') return value;
  if (isInlineSpans(value)) return value.map((span) => span.text).join('');
  return undefined;
}

/** The `$defs/inlineSpan` entry of the Page Spec JSON Schema. */
export const INLINE_SPAN_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['text'],
  properties: {
    text: { type: 'string', minLength: 1 },
    marks: { type: 'array', uniqueItems: true, items: { enum: [...INLINE_MARKS] } },
    href: {
      type: 'string',
      minLength: 1,
      description: 'Link target: a relative path, #anchor, or an http, https or mailto URL.',
    },
  },
} as const;
