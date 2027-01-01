/**
 * Shared helpers for block renderers.
 *
 * Prop readers, attribute and element builders, and the media network gate
 * live here so every renderer module applies them identically.
 */

import type { DataRow } from '../data/dataset-types.js';
import { listItemPath, pathKey } from '../diagnostics.js';
import { inlinePlainText } from '../inline-text.js';
import type { IrNode, NetworkPolicy } from '../ir.js';
import { isPlainObject, type JsonValue } from '../json.js';
import { isRemote, type MediaCapability, networkAllows } from '../spec/network-policy.js';
import { type AttributeValue, escapeUrl, inlineHtml, renderAttributes } from './escape.js';

// The network gate is shared with validation; renderers keep importing it from here.
export {
  blockedReason,
  capabilityAllowed,
  imageReferenceAllowed,
  isRemote,
  networkAllows,
} from '../spec/network-policy.js';

/**
 * A string prop, or the plain text of a typed span list. Renderers that emit
 * prose as HTML read the raw value with `inlineHtml` instead, so the marks and
 * links survive; every other reader (alt text, labels, search) sees the text.
 */
export function stringProp(node: IrNode, key: string, fallback = ''): string {
  return inlinePlainText(node.props[key]) ?? fallback;
}

export function numberProp(node: IrNode, key: string, fallback = 0): number {
  const value = node.props[key];
  return typeof value === 'number' ? value : fallback;
}

export function listProp(node: IrNode, key: string): JsonValue[] {
  const value = node.props[key];
  return Array.isArray(value) ? value : [];
}

/** The JSON path of item `index` of list prop `key`, at the index the author wrote. */
export function propItemPath(node: IrNode, key: string, index: number): string {
  return listItemPath(pathKey(node.path, key), node.props[key], index);
}

export function objectListProp(node: IrNode, key: string): Record<string, JsonValue>[] {
  return listProp(node, key).filter(isPlainObject) as Record<string, JsonValue>[];
}

/** A string, or the plain text of a typed span list (see `stringProp`). */
export function str(value: JsonValue | undefined, fallback = ''): string {
  return inlinePlainText(value) ?? fallback;
}

export function numProp(value: JsonValue | undefined, fallback = 0): number {
  return typeof value === 'number' ? value : fallback;
}

/** `data-ak-id` plus every non-click binding on the node. */
export function nodeAttributes(node: IrNode, extra: AttributeValue = {}): AttributeValue {
  const attributes: AttributeValue = { 'data-ak-id': node.id, ...extra };
  for (const [event, actions] of Object.entries(node.bindings)) {
    if (event === 'click') continue;
    attributes[`data-ak-on-${event}`] = JSON.stringify(actions);
  }
  return attributes;
}

export function element(tag: string, attributes: AttributeValue, inner: string): string {
  const rendered = renderAttributes(attributes);
  return inner === '' ? `<${tag}${rendered}></${tag}>` : `<${tag}${rendered}>${inner}</${tag}>`;
}

export function heading(
  level: number,
  text: JsonValue | undefined,
  className = 'ak-section-head',
): string {
  return `<header class="${className}"><h${level}>${inlineHtml(text)}</h${level}></header>`;
}

/**
 * The heading level of a block's own title: one below the nearest titled
 * `section` or story that holds it, so the outline nests it there; 2 when
 * neither does.
 */
export function nestedHeadingLevel(
  node: IrNode,
  byId: (id: string) => IrNode | undefined,
): 2 | 3 | 4 {
  let inStory = false;
  let parentId = node.parentId;
  while (parentId !== null) {
    const parent = byId(parentId);
    if (parent === undefined) break;
    if (parent.type === 'section' && stringProp(parent, 'title') !== '') return inStory ? 4 : 3;
    inStory ||= parent.type === 'story';
    parentId = parent.parentId;
  }
  return inStory ? 3 : 2;
}

/**
 * The level of a title that is 2 wherever it sits, except as an exhibit of a
 * story, whose headline it follows.
 */
export function exhibitTitleLevel(
  node: IrNode,
  byId: (id: string) => IrNode | undefined,
): 2 | 3 | 4 {
  const parent = node.parentId === null ? undefined : byId(node.parentId);
  return parent?.type === 'story' ? nestedHeadingLevel(node, byId) : 2;
}

/** A section heading for blocks whose `title` is optional. */
export function titleHeader(node: IrNode, level = 2): string {
  const title = stringProp(node, 'title');
  return title === '' ? '' : heading(level, title);
}

/** A figure caption is prose, so backtick spans become inline code. */
export function figureCaption(value: JsonValue | undefined): string {
  return str(value) === '' ? '' : `<figcaption>${inlineHtml(value)}</figcaption>`;
}

/**
 * Resolve a media reference against the network policy.
 *
 * A relative path is local and always allowed; a remote reference needs the
 * matching capability and, when a provider allowlist exists, an allowlisted
 * host. Nothing here can produce an embed the spec did not ask for in a way the
 * policy did not allow.
 */
export function resolveMedia(
  reference: string,
  policy: NetworkPolicy,
  capability: MediaCapability,
  provider = '',
): { allowed: boolean; src: string } {
  if (!isRemote(reference)) return { allowed: true, src: escapeUrl(reference) };
  return {
    allowed: networkAllows(policy, capability, reference, provider),
    src: escapeUrl(reference),
  };
}

/**
 * Attributes for one row of a filterable block: the filter runtime finds rows
 * by `data-ak-filter-item` and reads their raw values from the `data-ak-row`
 * JSON, which `renderAttributes` escapes.
 */
export function filterRowAttributes(row: DataRow): AttributeValue {
  return { 'data-ak-filter-item': true, 'data-ak-row': JSON.stringify(row) };
}

/** Fragment id of a section, shared by the section renderer and the page outline. */
export function sectionAnchor(nodeId: string): string {
  return `ak-sec-${nodeId}`;
}
