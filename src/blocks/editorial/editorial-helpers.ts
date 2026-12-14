/** Shared pieces of the editorial blocks: ISO date detection and link emission. */

import { escapeAttribute, escapeText, escapeUrl } from '../../render/escape.js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

/** True for a real calendar date written YYYY-MM-DD; pure arithmetic, no clock. */
export function isIsoDate(text: string): boolean {
  if (!ISO_DATE.test(text)) return false;
  const [year, month, day] = text.split('-').map(Number) as [number, number, number];
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

/**
 * A `<time>` for a supplied date. The text is shown as authored; `datetime` is
 * added only when the text is already an ISO date, so the compiler never
 * parses or reformats a date and never reads a clock.
 */
export function timeElement(text: string, className: string): string {
  const attribute = isIsoDate(text) ? ` datetime="${escapeAttribute(text)}"` : '';
  return `<time class="${className}"${attribute}>${escapeText(text)}</time>`;
}

/** A date, optionally with a time and zone, as written: `2026-12-14 08:00 UTC`. */
const DATE_TOKEN =
  /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|\s?UTC|[+-]\d{2}:?\d{2})?)?/gu;

/**
 * Keep a run of escaped text readable when it wraps: a date or timestamp never
 * breaks at its hyphens, and a ` · ` separator stays at the end of the line it
 * closes instead of opening the next one.
 */
export function keepTokensWhole(html: string): string {
  return html
    .replace(DATE_TOKEN, (token) => `<span class="ak-nowrap">${token}</span>`)
    .replace(/ \u00b7 /gu, '\u00a0\u00b7 ');
}

/** An authored link; the label is plain text and the target is escaped. */
export function anchor(href: string, innerHtml: string, className = ''): string {
  const cls = className === '' ? '' : ` class="${className}"`;
  return `<a${cls} href="${escapeAttribute(escapeUrl(href))}" rel="noreferrer noopener">${innerHtml}</a>`;
}
