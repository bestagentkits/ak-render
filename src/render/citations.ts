/**
 * Citations: ids of `references` entries a block draws on, shown as the
 * numbers the reader sees in the source list and linked to `#ref-<id>`.
 *
 * `story.cites`, `list` items' `cites` and `text.cites` share this module, so a
 * source number is a link wherever it appears, an unknown id is an error at its
 * path, and a repeated id is refused by the prop schema (`uniqueItems`).
 */

import { type DiagnosticBag, pathIndex, pathKey } from '../diagnostics.js';
import type { IrDocument, IrNode } from '../ir.js';
import { list, str } from '../registry/define-helpers.js';
import type { PropSchema } from '../registry/prop-schema.js';
import { chromeFor } from './chrome-strings.js';
import { escapeAttribute, escapeText } from './escape.js';
import type { RenderContext } from './render-context.js';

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

/**
 * Where each reference entry sits: its id mapped to its 1-based number in its
 * list, so a citation shows the number the reader sees in the source list.
 */
export function referenceNumbers(nodes: Iterable<IrNode>): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const node of nodes) {
    if (node.type !== 'references' || !Array.isArray(node.props.items)) continue;
    node.props.items.forEach((item, index) => {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) return;
      if (typeof item.id === 'string' && !numbers.has(item.id)) numbers.set(item.id, index + 1);
    });
  }
  return numbers;
}

const numbersByIr = new WeakMap<IrDocument, Map<string, number>>();

function numbersOf(context: RenderContext): Map<string, number> {
  let numbers = numbersByIr.get(context.ir);
  if (numbers === undefined) {
    numbers = referenceNumbers(context.ir.nodes);
    numbersByIr.set(context.ir, numbers);
  }
  return numbers;
}

/** The string ids of a `cites` value; anything else is dropped. */
export function citeIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
}

/** Each id as a numbered link to its source entry, space separated. */
export function citationLinks(ids: readonly string[], context: RenderContext): string {
  const numbers = numbersOf(context);
  const chrome = chromeFor(context.ir.meta.locale);
  return ids
    .map((id) => {
      const number = String(numbers.get(id) ?? id);
      return `<a ${CITE_MARKUP} href="#ref-${escapeAttribute(id)}" aria-label="${chrome('Source {number}', { number: escapeAttribute(number) })}">${escapeText(number)}</a>`;
    })
    .join(' ');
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
  const known = referenceNumbers(byId.values());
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
