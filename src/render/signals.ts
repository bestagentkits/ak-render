/**
 * Signals of a story: counts or measures one source gave about it, each saying
 * whether the source reported it or the author inferred it. They are listed as
 * written, never added or ranked, and a page that states none carries none of
 * this markup or its sheet.
 */

import { formatValue } from '../data/format-value.js';
import type { NumberMarks } from '../data/number-marks.js';
import type { JsonValue } from '../json.js';
import { enumStr, list, num, obj, str } from '../registry/define-helpers.js';
import type { PropSchema } from '../registry/prop-schema.js';
import type { Chrome, ChromeKey } from './chrome-strings.js';
import { escapeText } from './escape.js';

export const SIGNAL_BASES = ['reported', 'inferred'] as const;

const BASIS_WORDS: Readonly<Record<(typeof SIGNAL_BASES)[number], ChromeKey>> = {
  reported: 'reported|signal',
  inferred: 'inferred',
};

/** Most signals one story states. */
export const MAX_SIGNALS = 4;

/** Largest magnitude of a signal; far beyond any reported figure. */
const VALUE_LIMIT = 1e15;

export interface Signal {
  source: string;
  value: number;
  unit?: string;
  basis: (typeof SIGNAL_BASES)[number];
}

export const signalProps: Record<string, PropSchema> = {
  signals: list(
    obj({
      source: str({ required: true, maxLength: 40 }),
      value: num({ required: true, min: -VALUE_LIMIT, max: VALUE_LIMIT }),
      unit: str({ maxLength: 24 }),
      basis: enumStr(SIGNAL_BASES, { required: true }),
    }),
    {
      minItems: 1,
      maxItems: MAX_SIGNALS,
      description: 'Counts or measures one source gave about the story.',
    },
  ),
};

/** Opens the list of signals; its presence turns on the `signal` sheet. */
export const SIGNAL_MARKUP = 'class="ak-signals"';

/** The signals of an entry that carry all a line needs. */
export function entrySignals(value: unknown): Signal[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is Signal =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as Signal).source === 'string' &&
      typeof (item as Signal).value === 'number' &&
      SIGNAL_BASES.includes((item as Signal).basis),
  );
}

/** "554 points", "≈581k views" or "85.5%": an inferred figure says so twice. */
function figure(signal: Signal, marks: NumberMarks): string {
  const amount = formatValue(signal.value, { format: 'compact', marks });
  const unit = signal.unit ?? '';
  const gap = unit === '' || unit === '%' ? '' : ' ';
  return `${signal.basis === 'inferred' ? '≈' : ''}${amount}${gap}${unit}`;
}

/** Each signal as one line of plain words, for an outline or a transcript. */
export function signalLines(value: unknown, chrome: Chrome, marks: NumberMarks): string[] {
  return entrySignals(value).map(
    (signal) =>
      `${signal.source}: ${figure(signal, marks)} (${chrome(BASIS_WORDS[signal.basis])})`,
  );
}

export function signalList(
  entry: Readonly<Record<string, JsonValue>>,
  chrome: Chrome,
  marks: NumberMarks,
): string {
  const items = entrySignals(entry.signals).map(
    (signal) =>
      `<li><span class="ak-signal-source">${escapeText(signal.source)}</span> <strong>${escapeText(figure(signal, marks))}</strong> <span class="ak-signal-basis">${chrome(BASIS_WORDS[signal.basis])}</span></li>`,
  );
  return items.length === 0
    ? ''
    : `<ul ${SIGNAL_MARKUP} aria-label="${chrome('Signals')}">${items.join('')}</ul>`;
}

// 0.85rem keeps the smallest words above the reading floor, on a slide too.
export const SIGNAL_CSS = [
  `.ak-signals{display:flex;flex-wrap:wrap;gap:.35em 1.5em;margin:0;padding:.5em 0 0;border-top:var(--ak-border-width) solid var(--ak-color-border);list-style:none;color:var(--ak-color-text-muted);font-size:.85rem;line-height:1.5;overflow-wrap:anywhere}`,
  `.ak-signals > li{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 .4em;min-width:0}`,
  `.ak-signal-source{font-family:var(--ak-font-mono);font-weight:700;letter-spacing:.06em;text-transform:uppercase}`,
  `.ak-signals strong{color:var(--ak-color-text);font-variant-numeric:tabular-nums}`,
  `.ak-signal-basis{font-style:italic}`,
].join('\n');
