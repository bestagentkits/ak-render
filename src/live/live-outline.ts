/**
 * The page outline of a spec and the block-level difference between two
 * revisions, as live events describe it.
 *
 * Only top-level blocks are tracked. A block is keyed by its author `id`, or
 * by `#<index>` when it has none, so an id-less block moving position reads as
 * a replacement: authors who want stable live updates give blocks ids, the
 * same ids `/blocks/@<id>` patch pointers use.
 *
 * No Node-only import is allowed here; the Worker bundles this module.
 */

import { stableHash } from '../hash.js';
import { canonicalStringify, isPlainObject, type JsonValue } from '../json.js';
import type { LiveEvent, LiveOutlineEntry } from './live-contract.js';

export interface OutlineBlock extends LiveOutlineEntry {
  hash: string;
}

/** The ordered top-level blocks of a spec with a content hash each. */
export function outlineOf(spec: JsonValue): OutlineBlock[] {
  if (!isPlainObject(spec) || !Array.isArray(spec.blocks)) return [];
  return spec.blocks.map((block, index) => {
    const record = isPlainObject(block) ? block : {};
    const id = typeof record.id === 'string' && record.id !== '' ? record.id : `#${index}`;
    const type = typeof record.type === 'string' ? record.type : 'unknown';
    return { key: id, type, hash: stableHash(canonicalStringify(block as JsonValue)) };
  });
}

/** Everything but `blocks`: title, theme, policy and the rest of the page frame. */
function frameHash(spec: JsonValue): string {
  if (!isPlainObject(spec)) return stableHash(canonicalStringify(spec));
  const { blocks: _blocks, ...frame } = spec as Record<string, JsonValue>;
  return stableHash(canonicalStringify(frame));
}

type PendingEvent = Omit<LiveEvent, 'seq' | 'at' | 'revision' | 'specHash'>;

/**
 * The events one commit produces, in the order a viewer should apply them:
 * the re-planned outline first (so skeletons can be laid out), then removals,
 * then commits and replacements in outline order.
 */
export function diffEvents(before: JsonValue, after: JsonValue): PendingEvent[] {
  const previous = outlineOf(before);
  const next = outlineOf(after);
  const events: PendingEvent[] = [];
  const shape = (outline: OutlineBlock[]) =>
    outline.map((b) => `${b.key}\u0000${b.type}`).join('\u0001');
  if (shape(previous) !== shape(next) || frameHash(before) !== frameHash(after)) {
    events.push({
      type: 'layout.planned',
      outline: next.map(({ key, type }) => ({ key, type })),
    });
  }
  const nextKeys = new Set(next.map((block) => block.key));
  for (const block of previous) {
    if (!nextKeys.has(block.key)) events.push({ type: 'block.removed', key: block.key });
  }
  const previousByKey = new Map(previous.map((block) => [block.key, block]));
  next.forEach((block, index) => {
    const old = previousByKey.get(block.key);
    if (old === undefined) {
      events.push({ type: 'block.committed', key: block.key, blockType: block.type, index });
    } else if (old.hash !== block.hash) {
      events.push({ type: 'block.replaced', key: block.key, blockType: block.type, index });
    }
  });
  return events;
}
