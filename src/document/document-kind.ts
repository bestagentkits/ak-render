/**
 * The two document kinds, a Page Spec and a deck, behind one seam, so patch,
 * history, diff, the stores and export treat them alike. A deck says
 * `kind: deck`; everything else takes the Page Spec path unchanged.
 */

import { carryDeckIds } from '../deck/agent/carry-ids.js';
import {
  type LockOverride,
  lockedIds,
  lockOverrides,
  lockViolations,
} from '../deck/agent/scoped-edit.js';
import { diffDecks } from '../deck/diff.js';
import { deckIds } from '../deck/identity.js';
import type { DeckDocument } from '../deck/types.js';
import { isDeckDocument, validateDeck } from '../deck/validate.js';
import type { Diagnostic } from '../diagnostics.js';
import { derivedNodeId } from '../hash.js';
import { isPlainObject, type JsonValue } from '../json.js';
import { blockSites } from '../spec/block-identity.js';
import { blockIdsIn, freshId } from '../spec/block-references.js';
import { diffSpecs, type SpecDiff } from './block-diff.js';
import { assignBlockIds, blockIdsOf } from './block-ids.js';

export const isDeckSpec = (spec: unknown): boolean => isDeckDocument(spec);

/** Whether a parsed file holds something a document store may track. */
export function isDocumentShape(value: unknown): boolean {
  if (!isPlainObject(value) || value.version === undefined) return false;
  return Array.isArray(isDeckSpec(value) ? value.slides : value.blocks);
}

export function diffByKind(before: JsonValue, after: JsonValue): SpecDiff {
  const deck = (spec: JsonValue) => spec as unknown as DeckDocument;
  const was = isDeckSpec(before);
  const is = isDeckSpec(after);
  if (was && is) return diffDecks(deck(before), deck(after));
  if (!was && !is) return diffSpecs(before, after);
  // A change of kind keeps nothing: every node of one goes, every node of the other comes.
  const nodes = (spec: JsonValue, isDeck: boolean, kind: 'added' | 'removed') => {
    const empty = { kind: 'deck', version: 1, meta: { title: 'x' }, slides: [] };
    const diff = isDeck
      ? diffDecks(
          deck(kind === 'added' ? (empty as unknown as JsonValue) : spec),
          deck(kind === 'added' ? spec : (empty as unknown as JsonValue)),
        )
      : diffSpecs(
          kind === 'added' ? { version: 1, blocks: [] } : spec,
          kind === 'added' ? spec : { version: 1, blocks: [] },
        );
    return diff.blocks;
  };
  return {
    blocks: [...nodes(before, was, 'removed'), ...nodes(after, is, 'added')],
    document: ['kind'],
    same: false,
  };
}

/** Locks an edit that bypasses the deck operations would break. */
export function lockedChanges(
  before: unknown,
  after: unknown,
  unlocked?: ReadonlySet<string>,
): Diagnostic[] {
  if (!isDeckSpec(before)) return [];
  if (isDeckSpec(after)) return lockViolations(before, after, unlocked);
  const locked = lockedIds(before);
  if (locked.length === 0) return [];
  return [
    {
      code: 'SPEC_PATCH_ERROR',
      severity: 'error',
      path: '$',
      message: `replacing this deck with another kind of document would drop its locked objects (${locked.slice(0, 5).join(', ')}); remove their locks first, in their own edit`,
      details: { rule: 'deck/locked', objects: locked.slice(0, 10) },
    },
  ];
}

/** The locks that bringing back `after` over `before` overrides, each named. */
export function overriddenLocks(before: unknown, after: unknown): LockOverride[] {
  if (!isDeckSpec(before)) return [];
  // A document of another kind keeps nothing, so every lock goes.
  return lockOverrides(before, isDeckSpec(after) ? after : {});
}

/** The first ten locks in words, and how many more objects have some. */
export function namedLocks(locks: readonly LockOverride[]): string {
  const named = locks
    .slice(0, 10)
    .map(({ object, locks }) => `the ${locks.join(' and ')} lock of "${object}"`);
  const more = locks.length > 10 ? ` and those of ${locks.length - 10} more objects` : '';
  return `${named.join(', ')}${more}`;
}

/** Every slide, object and group of a valid deck. */
function nodesOf(deck: DeckDocument) {
  return deck.slides.flatMap((slide) => [slide, ...(slide.objects ?? []), ...(slide.groups ?? [])]);
}

export interface NamingOptions {
  /** Every id any earlier revision used; a new node never takes one. */
  used?: Iterable<string>;
  /**
   * Whether a node without an id may continue one of `previous`, as in a whole
   * replacement or an edit made outside the tool (the default). False for the
   * result of operations, where a node without an id is one they added.
   */
  carry?: boolean;
}

/**
 * The one way a document of either kind gets ids from its previous revision:
 * blocks for a page, slides and objects for a deck. Without `previous` they are
 * the ids derived from type and place. A spec that cannot be read is returned
 * unchanged, for the store to report.
 */
export function nameDocumentIds(
  spec: JsonValue,
  previous?: JsonValue,
  options: NamingOptions = {},
): JsonValue {
  if (isDeckSpec(spec)) return nameDeckIds(spec, previous, options);
  const { used = [], carry = true } = options;
  if (carry || previous === undefined) return assignBlockIds(spec, previous, used);
  const next = structuredClone(spec);
  const sites = blockSites(next);
  const spent = new Set([...used, ...blockSites(previous).map((site) => site.id)]);
  for (const { block } of sites) if (typeof block.id === 'string') spent.add(block.id);
  for (const { block, id: derived } of sites) {
    if (typeof block.id === 'string') continue;
    let id = derived;
    for (let n = 2; spent.has(id); n += 1) id = `${derived}-${n}`;
    block.id = id;
    spent.add(id);
  }
  return next;
}

/** Every id a revision of either kind holds, for the set of ids ever used. */
export function documentIdsOf(spec: JsonValue): string[] {
  if (!isDeckSpec(spec)) return blockIdsOf(spec);
  const { deck } = validateDeck(spec);
  if (deck === undefined) return [];
  const named = nameDeckIds(spec) as unknown as DeckDocument;
  const ids = new Set(nodesOf(named).flatMap((node) => (node.id === undefined ? [] : [node.id])));
  // The blocks inside widgets hold ids too, and `nodesOf` does not reach them.
  return [...blockIdsIn(named.slides as unknown as JsonValue, ids)];
}

/**
 * A deck with every missing slide and object id written out. A node that
 * continues one of `previous` keeps its id (`deck/agent/carry-ids.ts`); any
 * other never takes an id an earlier revision used. A deck that does not
 * validate is returned as it is, for the store to report.
 */
export function nameDeckIds(
  spec: JsonValue,
  previous?: JsonValue,
  options: NamingOptions = {},
): JsonValue {
  if (validateDeck(spec).deck === undefined) return spec;
  const next = structuredClone(spec) as unknown as DeckDocument;
  const taken = new Set<string>();
  const before = previous === undefined ? undefined : validateDeck(previous).deck;
  for (const node of nodesOf(next)) if (node.id !== undefined) taken.add(node.id);
  if (before !== undefined) {
    if (options.carry !== false) carryDeckIds(next, before, taken);
    for (const node of nodesOf(before)) if (node.id !== undefined) taken.add(node.id);
  }
  for (const id of options.used ?? []) taken.add(id);
  const derived = deckIds(next);
  const name = (node: { id?: string }, id: string, type: string, path: string) => {
    if (node.id !== undefined) return;
    let free = taken.has(id) ? derivedNodeId(type, path) : id;
    if (taken.has(free)) free = freshId(free, taken);
    node.id = free;
    taken.add(free);
  };
  next.slides.forEach((slide, i) => {
    name(slide, derived.slides[i] as string, 'slide', `slides[${i}]`);
    slide.objects?.forEach((object, j) => {
      name(object, derived.objects[i]?.[j] as string, object.type, `slides[${i}].objects[${j}]`);
    });
  });
  return next as unknown as JsonValue;
}
