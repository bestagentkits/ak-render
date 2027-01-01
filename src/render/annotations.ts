/**
 * Notes an author puts on a story or card: why it matters, what limits it and
 * where it stands. All three are stated, never worked out from the text, and a
 * page that states none carries none of this markup or its sheet.
 */

import type { JsonValue } from '../json.js';
import { enumStr, list, txt } from '../registry/define-helpers.js';
import type { PropSchema } from '../registry/prop-schema.js';
import type { Chrome, ChromeKey } from './chrome-strings.js';
import { inlineHtml } from './escape.js';
import { OFF_SLIDE, PAGE_LABEL, SLIDE_LABEL_SIZE, storySeparator } from './style-units.js';

export const ENTRY_STATUSES = [
  'new',
  'updated',
  'developing',
  'unconfirmed',
  'rumor',
  'vendor-reported',
  'corrected',
  'beta',
  'deprecated',
] as const;

export type EntryStatus = (typeof ENTRY_STATUSES)[number];

/** Most statuses one entry states. */
export const MAX_STATUSES = 3;

const STATUS_LABELS: Readonly<Record<EntryStatus, ChromeKey>> = {
  new: 'New',
  updated: 'Updated',
  developing: 'Developing',
  unconfirmed: 'Unconfirmed',
  rumor: 'Rumor',
  'vendor-reported': 'Vendor-reported',
  corrected: 'Corrected',
  beta: 'Beta',
  deprecated: 'Deprecated',
};

/** The `why`, `caveat` and `status` props of an entry. */
export const annotationProps: Record<string, PropSchema> = {
  why: txt({ maxLength: 600, description: 'Why it matters.' }),
  caveat: txt({ maxLength: 400, description: 'A limit or doubt.' }),
  status: list(enumStr(ENTRY_STATUSES), {
    minItems: 1,
    maxItems: MAX_STATUSES,
    uniqueItems: true,
    description: 'Labels the author states.',
  }),
};

/** Opens every annotation; its presence turns on the `annotation` sheet. */
export const ANNOTATION_MARKUP = 'class="ak-annot ';

/** The stated statuses of an entry, in the order written. */
export function entryStatuses(value: unknown): EntryStatus[] {
  return Array.isArray(value)
    ? value.filter((item): item is EntryStatus => ENTRY_STATUSES.includes(item as EntryStatus))
    : [];
}

/** The stated statuses in the page's words. */
export function statusWords(value: unknown, chrome: Chrome): string[] {
  return entryStatuses(value).map((status) => chrome(STATUS_LABELS[status]));
}

/**
 * The status flags, which sit by the entry's headline. The attribute is not
 * `data-ak-status`, which names the deck player's spoken status line.
 */
export function statusFlags(entry: Readonly<Record<string, JsonValue>>, chrome: Chrome): string {
  const flags = entryStatuses(entry.status).map(
    (status) => `<span data-ak-flag="${status}">${chrome(STATUS_LABELS[status])}</span>`,
  );
  return flags.length === 0 ? '' : `<div ${ANNOTATION_MARKUP}ak-status">${flags.join(' ')}</div>`;
}

function labelled(kind: 'why' | 'caveat', label: string, value: JsonValue | undefined): string {
  const text = value === undefined ? '' : inlineHtml(value);
  return text === ''
    ? ''
    : `<div ${ANNOTATION_MARKUP}ak-${kind}"><span class="ak-annot-label">${label}</span> ${text}</div>`;
}

/** The why and caveat notes, which follow the entry's own text. */
export function entryNotes(entry: Readonly<Record<string, JsonValue>>, chrome: Chrome): string {
  return (
    labelled('why', chrome('Why it matters'), entry.why) +
    labelled('caveat', chrome('Caveat'), entry.caveat)
  );
}

export const ANNOTATION_CSS = [
  `.ak-annot{margin:0;overflow-wrap:anywhere}`,
  `.ak-status{display:flex;flex-wrap:wrap;gap:.4em}`,
  `.ak-status > span{padding:0 .6em;border:var(--ak-border-width) solid currentColor;border-radius:999px;color:var(--ak-color-text);${PAGE_LABEL};font-weight:600}`,
  // A claim still open is ruled with dashes: its words say so, the rule repeats it.
  `.ak-status > [data-ak-flag="unconfirmed"],.ak-status > [data-ak-flag="rumor"]{border-style:dashed}`,
  `.ak-annot-label{display:block;margin-bottom:.25em;${PAGE_LABEL};font-weight:700}`,
  `.ak-why{padding-top:.5em;border-top:var(--ak-border-width) solid var(--ak-color-border);color:var(--ak-color-text)}`,
  `.ak-why > .ak-annot-label{color:var(--ak-color-accent)}`,
  `.ak-caveat{padding:.5em .75em;border:var(--ak-border-width) dashed var(--ak-color-text-muted);border-radius:var(--ak-radius-medium);color:var(--ak-color-text-muted)}`,
  `.ak-caveat > .ak-annot-label{color:var(--ak-color-text)}`,
  // The flags stand clear of the headline's descenders, the notes keep a step
  // off what they comment on, and their lines are set like the standfirst's.
  `.ak-annot.ak-status${OFF_SLIDE}{margin-top:.3em}`,
  `:not(.ak-why) + .ak-annot:is(.ak-why,.ak-caveat)${OFF_SLIDE}{margin-top:var(--ak-space-unit)}`,
  `.ak-annot:is(.ak-why,.ak-caveat)${OFF_SLIDE}{line-height:1.45}`,
  storySeparator('.ak-annot'),
  `.ak-slide .ak-status > span,.ak-slide .ak-annot-label{${SLIDE_LABEL_SIZE}}`,
].join('\n');
