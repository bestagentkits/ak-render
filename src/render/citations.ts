/**
 * Citations: ids of `references` entries a block draws on, shown as the
 * numbers the reader sees in the source list and linked to `#ref-<id>`.
 *
 * `story.cites`, `list` items' `cites` and `text.cites` share this module, so a
 * source number is a link wherever it appears, an unknown id is an error at its
 * path, and a repeated id is refused by the prop schema (`uniqueItems`). A story
 * names a source whose kind the author stated, beside its number.
 */

import { type DiagnosticBag, pathIndex, pathKey } from '../diagnostics.js';
import type { IrDocument, IrNode } from '../ir.js';
import type { JsonValue } from '../json.js';
import { list, str } from '../registry/define-helpers.js';
import type { PropSchema } from '../registry/prop-schema.js';
import { type Chrome, type ChromeKey, chromeFor } from './chrome-strings.js';
import { escapeAttribute, escapeText } from './escape.js';
import type { RenderContext } from './render-context.js';
import { SLIDE_LABEL_SIZE, storySeparator } from './style-units.js';

/** Emitted on every citation link; its presence turns on the `cite` sheet. */
export const CITE_MARKUP = 'class="ak-cite"';

/**
 * A ruled number chip. On a touch screen or a narrow viewport the link grows
 * to a 44px target while the drawn chip (`::before`) keeps its size.
 */
export const CITE_CSS = [
  `a.ak-cite{position:relative;isolation:isolate;display:inline-flex;align-items:center;justify-content:center;min-width:28px;min-height:28px;padding:0 .45em;color:var(--ak-color-accent);font-family:var(--ak-font-mono);font-size:.72rem;font-weight:700;line-height:1;letter-spacing:.04em;text-decoration:none;background:none;vertical-align:middle}`,
  `.ak-cite::before{content:"";position:absolute;inset:0;z-index:-1;border:var(--ak-border-width) solid currentColor;transition:var(--ak-transition)}`,
  `a.ak-cite:hover{color:var(--ak-color-accent-contrast)}`,
  `.ak-cite:hover::before{border-color:var(--ak-color-accent);background:var(--ak-color-accent)}`,
  `.ak-cite-group{display:inline-flex;flex-wrap:wrap;align-items:center;gap:.35em;vertical-align:middle}`,
  `@media (max-width:699px),(pointer:coarse){a.ak-cite{min-width:44px;min-height:44px}.ak-cite::before{inset:8px}.ak-cite-group{gap:0}}`,
  // A list with citation chips is measured as its own container: when the list
  // itself is narrow, a row's badge and chips drop below text that would
  // otherwise be squeezed into a thin column. Wide lists, and lists without
  // chips, keep the badge beside the text.
  `.ak-list:has(.ak-cite){container-type:inline-size}`,
  `@container (max-width:30em){.ak-list:has(.ak-cite) li{flex-wrap:wrap;row-gap:var(--ak-space-unit)}.ak-list:has(.ak-cite) li > span:first-child{flex:1 1 auto}}`,
].join('\n');

/** Most reference ids one citing value names. */
export const MAX_CITES = 12;

/** The `cites` prop: unique `references` entry ids, each rendered as a link. */
export function citesProp(description: string): PropSchema {
  return list(str({ maxLength: 64 }), { maxItems: MAX_CITES, uniqueItems: true, description });
}

/** What the author says a source is. */
export const SOURCE_KINDS = ['official', 'press', 'community', 'research'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

const KIND_LABELS: Readonly<Record<SourceKind, ChromeKey>> = {
  official: 'Official',
  press: 'Press',
  community: 'Community',
  research: 'Research',
};

/** Emitted wherever a source's kind is named; it turns on the `source-kind` sheet. */
export const KIND_MARKUP = 'class="ak-kind"';

const isSourceKind = (value: unknown): value is SourceKind =>
  SOURCE_KINDS.includes(value as SourceKind);

/** A source's stated kind as a label, or nothing. */
export function kindLabel(kind: JsonValue | undefined, chrome: Chrome): string {
  return isSourceKind(kind)
    ? `<span ${KIND_MARKUP} data-ak-kind="${kind}">${chrome(KIND_LABELS[kind])}</span>`
    : '';
}

export const SOURCE_KIND_CSS = [
  `.ak-kind{display:inline-block;padding:0 .5em;border:var(--ak-border-width) solid var(--ak-color-border);border-radius:999px;font-family:var(--ak-font-mono);font-size:.72rem;font-weight:600;line-height:1.5;letter-spacing:.08em;text-transform:uppercase;color:var(--ak-color-text)}`,
  `.ak-ref-meta > .ak-kind{margin-right:.35em}`,
  // Half the chip's height, so one line reads as a pill. A larger radius would
  // curve through the number of a chip that wraps.
  `a.ak-srcchip{display:inline-flex;flex-wrap:wrap;align-items:center;gap:0 .45em;max-width:100%;min-height:28px;padding:.25em .7em;border:var(--ak-border-width) solid var(--ak-color-border);border-radius:14px;font-family:var(--ak-font-body);font-size:.85rem;letter-spacing:normal;text-transform:none;color:var(--ak-color-text);overflow-wrap:anywhere}`,
  `.ak-main .ak-story-chips > a.ak-srcchip{background-image:none;padding-bottom:.25em;text-decoration:none}`,
  `.ak-main .ak-story-chips > a.ak-srcchip:hover{border-color:var(--ak-color-accent)}`,
  // Chips wrap in a box of their own, so a second line starts under the first
  // chip. A column too narrow for both puts that box under the label.
  `.ak-story-cites:has(> .ak-story-chips){align-items:baseline}`,
  `.ak-story-chips{display:flex;flex:1 1 12rem;flex-wrap:wrap;align-items:center;gap:.35em;min-width:0}`,
  // No more specific than the other separators, so a layout's own spacing wins.
  storySeparator(':where(.ak-story-cites) > .ak-story-chips'),
  `.ak-srcchip-n{font-family:var(--ak-font-mono);font-weight:700;color:var(--ak-color-accent)}`,
  // The source's name leads; what kind it is follows more quietly.
  `a.ak-srcchip > .ak-kind{border:0;padding:0;font-size:.7rem;font-weight:500;color:var(--ak-color-text-muted)}`,
  `.ak-slide .ak-kind,.ak-slide a.ak-srcchip > .ak-kind{${SLIDE_LABEL_SIZE}}`,
  // For a finger the drawn chip keeps its size and an unseen box around it makes
  // the 44px target; the rows stand far enough apart that two never overlap.
  `@media (max-width:768px),(pointer:coarse){a.ak-srcchip{position:relative}a.ak-srcchip::after{content:"";position:absolute;inset:calc(-8px - var(--ak-border-width)) 0}.ak-story-cites:has(> .ak-story-chips),.ak-story-chips{row-gap:16px}}`,
  // Narrow: the label on its own line and one chip to a line, all on one edge.
  `@media (max-width:768px){.ak-story-cites:has(> .ak-story-chips){flex-direction:column;align-items:flex-start}.ak-story-cites:has(> .ak-story-chips) > .ak-story-cites-label{margin-bottom:-8px}.ak-story-chips{flex:none;flex-direction:column;align-items:flex-start;max-width:100%}}`,
].join('\n');

/** A listed source: the number the reader sees, what to call it and what it is. */
export interface Reference {
  number: number;
  name: string;
  kind?: SourceKind;
}

/**
 * Each reference entry under its id, numbered from 1 in its list, so a citation
 * shows the number the reader sees in the source list.
 */
export function referenceEntries(nodes: Iterable<IrNode>): Map<string, Reference> {
  const entries = new Map<string, Reference>();
  for (const node of nodes) {
    if (node.type !== 'references' || !Array.isArray(node.props.items)) continue;
    node.props.items.forEach((item, index) => {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) return;
      if (typeof item.id !== 'string' || entries.has(item.id)) return;
      entries.set(item.id, {
        number: index + 1,
        name: String(item.source || item.title || item.id),
        ...(isSourceKind(item.kind) ? { kind: item.kind } : {}),
      });
    });
  }
  return entries;
}

const entriesByIr = new WeakMap<IrDocument, Map<string, Reference>>();

function entriesOf(context: RenderContext): Map<string, Reference> {
  let entries = entriesByIr.get(context.ir);
  if (entries === undefined) {
    entries = referenceEntries(context.ir.nodes);
    entriesByIr.set(context.ir, entries);
  }
  return entries;
}

/** The string ids of a `cites` value; anything else is dropped. */
export function citeIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
}

function numberedLink(id: string, reference: Reference | undefined, chrome: Chrome): string {
  const number = String(reference?.number ?? id);
  return `<a ${CITE_MARKUP} href="#ref-${escapeAttribute(id)}" aria-label="${chrome('Source {number}', { number: escapeAttribute(number) })}">${escapeText(number)}</a>`;
}

/** Each id as a numbered link to its source entry, space separated. */
export function citationLinks(ids: readonly string[], context: RenderContext): string {
  const entries = entriesOf(context);
  const chrome = chromeFor(context.ir.meta.locale);
  return ids.map((id) => numberedLink(id, entries.get(id), chrome)).join(' ');
}

/**
 * A story's sources. Once one of them has a stated kind every one is named, so
 * the row reads as one kind of thing, and the chips are grouped to wrap among
 * themselves; a list of unnamed kinds stays numbers.
 */
export function sourceChips(ids: readonly string[], context: RenderContext): string {
  const entries = entriesOf(context);
  const chrome = chromeFor(context.ir.meta.locale);
  const named = ids.some((id) => entries.get(id)?.kind !== undefined);
  const chips = ids
    .map((id) => {
      const reference = entries.get(id);
      if (!named || reference === undefined) return numberedLink(id, reference, chrome);
      const kind = kindLabel(reference.kind, chrome);
      return `<a class="ak-srcchip" href="#ref-${escapeAttribute(id)}"><span class="ak-srcchip-n">${reference.number}</span> <span>${escapeText(reference.name)}</span>${kind === '' ? '' : ` ${kind}`}</a>`;
    })
    .join(' ');
  return named ? `<span class="ak-story-chips">${chips}</span>` : chips;
}

/** Every `cites` value of a node: its own and its items'. */
function citingValues(node: IrNode): { path: string; ids: unknown[] }[] {
  const values: { path: string; ids: unknown[] }[] = [];
  if (Array.isArray(node.props.cites)) {
    values.push({ path: pathKey(node.path, 'cites'), ids: node.props.cites });
  }
  if (Array.isArray(node.props.items)) {
    node.props.items.forEach((item, index) => {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) return;
      if (!Array.isArray(item.cites)) return;
      values.push({
        path: pathKey(pathIndex(pathKey(node.path, 'items'), index), 'cites'),
        ids: item.cites,
      });
    });
  }
  return values;
}

/** Report each cited id that names no `references` entry, at its path. */
export function checkCitations(
  node: IrNode,
  byId: ReadonlyMap<string, IrNode>,
  bag: DiagnosticBag,
): void {
  const values = citingValues(node);
  if (values.length === 0) return;
  const known = referenceEntries(byId.values());
  for (const { path, ids } of values) {
    ids.forEach((id, index) => {
      if (typeof id !== 'string' || known.has(id)) return;
      bag.add({
        code: 'SPEC_VALIDATION_ERROR',
        path: pathIndex(path, index),
        nodeId: node.id,
        message: `no references entry has id "${id}"; a citation must link to a listed source`,
        details: { known: [...known.keys()].slice(0, 20) },
      });
    });
  }
}
