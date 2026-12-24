/**
 * Diff two Page Specs by stable block id.
 *
 * A block is matched across versions by its `id`, wherever it is nested
 * (a section's `blocks`, a widget's slots), so renumbering, reordering or
 * inserting other blocks never makes an untouched block look changed. A
 * block's own content leaves out its nested blocks (they are compared on
 * their own), but keeps their order, so moving a child shows up as a move of
 * that child and nothing else.
 *
 * Browser-safe: the editable page's history panel bundles it.
 */

import { canonicalStringify, isPlainObject, type JsonValue } from '../json.js';

export type BlockChangeKind = 'added' | 'removed' | 'changed' | 'moved';

export interface BlockChange {
  id: string;
  /** The block's type; the newer one when the type itself changed. */
  type: string;
  kind: BlockChangeKind;
  /** Top-level fields whose value differs (changed blocks only), sorted. */
  fields?: string[];
}

export interface SpecDiff {
  /** Block changes: blocks of the newer spec in reading order, then removed ones. */
  blocks: BlockChange[];
  /** Top-level spec keys other than `blocks` that differ (`meta`, `theme`, `datasets`...). */
  document: string[];
  /** True when nothing differs. */
  same: boolean;
}

interface Entry {
  type: string;
  own: Record<string, JsonValue>;
  ownKey: string;
  /** Parent block id (or `$` for the top level) and the list it sits in. */
  place: string;
  /** Index in that list. */
  index: number;
  order: number;
}

function isBlock(
  value: unknown,
): value is Record<string, JsonValue> & { id: string; type: string } {
  return isPlainObject(value) && typeof value.id === 'string' && typeof value.type === 'string';
}

function isBlockList(value: unknown): value is JsonValue[] {
  return Array.isArray(value) && value.length > 0 && value.every(isBlock);
}

/** Every id-bearing block of a spec, keyed by id. A duplicate id keeps its first block. */
function collect(spec: unknown): Map<string, Entry> {
  const out = new Map<string, Entry>();
  let order = 0;
  const walkList = (list: JsonValue[], parent: string, slot: string): void => {
    list.forEach((item, index) => {
      if (isBlock(item)) visit(item, `${parent}/${slot}`, index);
    });
  };
  const ownOf = (value: JsonValue, parent: string, slot: string): JsonValue => {
    if (isBlockList(value)) {
      walkList(value, parent, slot);
      return value.map((item) => `@${(item as { id: string }).id}`);
    }
    if (Array.isArray(value))
      return value.map((item, index) => ownOf(item, parent, `${slot}.${index}`));
    if (isPlainObject(value)) {
      const copy: Record<string, JsonValue> = {};
      for (const [key, child] of Object.entries(value)) {
        copy[key] = ownOf(child as JsonValue, parent, `${slot}.${key}`);
      }
      return copy;
    }
    return value;
  };
  const visit = (
    block: Record<string, JsonValue> & { id: string; type: string },
    place: string,
    index: number,
  ): void => {
    if (out.has(block.id)) return;
    const entry: Entry = { type: block.type, own: {}, ownKey: '', place, index, order: order++ };
    out.set(block.id, entry);
    for (const [key, value] of Object.entries(block)) {
      entry.own[key] = ownOf(value, block.id, key);
    }
    entry.ownKey = canonicalStringify(entry.own);
  };
  if (isPlainObject(spec) && Array.isArray(spec.blocks))
    walkList(spec.blocks as JsonValue[], '$', 'blocks');
  return out;
}

/**
 * Blocks that stayed in their list but changed places in it. Only blocks both
 * versions hold there are ranked, so adding or removing a neighbour moves
 * nothing.
 */
function reordered(left: Map<string, Entry>, right: Map<string, Entry>): Set<string> {
  const shared = new Map<string, string[]>();
  for (const [id, entry] of right) {
    if (left.get(id)?.place !== entry.place) continue;
    const list = shared.get(entry.place);
    if (list === undefined) shared.set(entry.place, [id]);
    else list.push(id);
  }
  const moved = new Set<string>();
  const by = (side: Map<string, Entry>) => (a: string, b: string) =>
    (side.get(a) as Entry).index - (side.get(b) as Entry).index;
  for (const ids of shared.values()) {
    const before = [...ids].sort(by(left));
    for (const [rank, id] of [...ids].sort(by(right)).entries()) {
      if (before[rank] !== id) moved.add(id);
    }
  }
  return moved;
}

/** What changed from `before` to `after`, block by block. */
export function diffSpecs(before: unknown, after: unknown): SpecDiff {
  const left = collect(before);
  const right = collect(after);
  const blocks: BlockChange[] = [];
  const swapped = reordered(left, right);
  const ordered = [...right.entries()].sort((a, b) => a[1].order - b[1].order);
  for (const [id, entry] of ordered) {
    const previous = left.get(id);
    if (previous === undefined) {
      blocks.push({ id, type: entry.type, kind: 'added' });
    } else if (previous.ownKey !== entry.ownKey) {
      const keys = new Set([...Object.keys(previous.own), ...Object.keys(entry.own)]);
      const fields = [...keys]
        .filter((key) => {
          const a = previous.own[key];
          const b = entry.own[key];
          if (a === undefined || b === undefined) return a !== b;
          return canonicalStringify(a) !== canonicalStringify(b);
        })
        .sort();
      blocks.push({ id, type: entry.type, kind: 'changed', fields });
    } else if (previous.place !== entry.place || swapped.has(id)) {
      blocks.push({ id, type: entry.type, kind: 'moved' });
    }
  }
  const removed = [...left.entries()]
    .filter(([id]) => !right.has(id))
    .sort((a, b) => a[1].order - b[1].order);
  for (const [id, entry] of removed) blocks.push({ id, type: entry.type, kind: 'removed' });

  const document: string[] = [];
  const a = isPlainObject(before) ? before : {};
  const b = isPlainObject(after) ? after : {};
  for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    if (key === 'blocks') continue;
    const x = a[key] as JsonValue | undefined;
    const y = b[key] as JsonValue | undefined;
    const differs =
      x === undefined || y === undefined
        ? x !== y
        : canonicalStringify(x) !== canonicalStringify(y);
    if (differs) document.push(key);
  }
  // A block without an id cannot be matched; compare the lists as a whole.
  if (blocks.length === 0 && document.length === 0) {
    const x = (a.blocks ?? null) as JsonValue;
    const y = (b.blocks ?? null) as JsonValue;
    if (canonicalStringify(x) !== canonicalStringify(y)) document.push('blocks');
  }
  return { blocks, document, same: blocks.length === 0 && document.length === 0 };
}
