/**
 * Diff two decks by slide, object and group id, in the shape of the Page Spec
 * diff (`document/block-diff.ts`) so document history treats both kinds alike.
 * `blocks` holds the entries; `type` is `slide`, `group` or the object type.
 * Reordering reports only what has to move: the items outside the longest run
 * that kept its relative order.
 */

import type { BlockChange, SpecDiff } from '../document/block-diff.js';
import { canonicalStringify, isPlainObject, type JsonValue } from '../json.js';
import { withDeckIds } from './identity.js';
import type { DeckDocument } from './types.js';

interface Entry {
  type: string;
  own: Record<string, unknown>;
  /** The list the item sits in: the deck, or its slide. */
  parent: string;
  order: number;
}

function collect(deck: DeckDocument): Map<string, Entry> {
  const out = new Map<string, Entry>();
  let order = 0;
  for (const slide of withDeckIds(deck).slides) {
    const { id, objects = [], groups = [], ...own } = slide;
    out.set(id as string, { type: 'slide', own, parent: '$', order: order++ });
    for (const { id: objectId, ...object } of objects) {
      out.set(objectId as string, {
        type: object.type,
        own: object,
        parent: id as string,
        order: order++,
      });
    }
    for (const { id: groupId, ...group } of groups) {
      out.set(groupId, { type: 'group', own: group, parent: id as string, order: order++ });
    }
  }
  return out;
}

const same = (a: unknown, b: unknown): boolean =>
  a === undefined || b === undefined
    ? a === b
    : canonicalStringify(a as JsonValue) === canonicalStringify(b as JsonValue);

/** Ids of one list that keep their relative order (a longest increasing run). */
function stable(ids: string[], before: Map<string, Entry>): Set<string> {
  const runs: string[][] = [];
  for (const id of ids) {
    const at = before.get(id)?.order as number;
    let best: string[] = [];
    for (const run of runs) {
      const last = before.get(run.at(-1) as string)?.order as number;
      if (last < at && run.length > best.length) best = run;
    }
    runs.push([...best, id]);
  }
  return new Set(runs.reduce<string[]>((a, b) => (b.length > a.length ? b : a), []));
}

export function diffDecks(before: DeckDocument, after: DeckDocument): SpecDiff {
  const left = collect(before);
  const right = collect(after);
  const lists = new Map<string, string[]>();
  for (const [id, entry] of right) {
    if (left.get(id)?.parent !== entry.parent) continue;
    lists.set(entry.parent, [...(lists.get(entry.parent) ?? []), id]);
  }
  const kept = new Set([...lists.values()].flatMap((ids) => [...stable(ids, left)]));

  const blocks: BlockChange[] = [];
  for (const [id, entry] of right) {
    const previous = left.get(id);
    if (previous === undefined) {
      blocks.push({ id, type: entry.type, kind: 'added' });
      continue;
    }
    const fields = [...new Set([...Object.keys(previous.own), ...Object.keys(entry.own)])]
      .filter((key) => !same(previous.own[key], entry.own[key]))
      .sort();
    if (fields.length > 0) blocks.push({ id, type: entry.type, kind: 'changed', fields });
    else if (!kept.has(id)) blocks.push({ id, type: entry.type, kind: 'moved' });
  }
  for (const [id, entry] of left) {
    if (!right.has(id)) blocks.push({ id, type: entry.type, kind: 'removed' });
  }

  const a: Record<string, unknown> = isPlainObject(before) ? before : {};
  const b: Record<string, unknown> = isPlainObject(after) ? after : {};
  const document = [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((key) => key !== 'slides' && !same(a[key], b[key]))
    .sort();
  return { blocks, document, same: blocks.length === 0 && document.length === 0 };
}
