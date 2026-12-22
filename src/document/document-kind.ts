/**
 * The two document kinds, a Page Spec and a deck, behind one seam, so patch,
 * history, diff, the stores and export treat them alike. A deck says
 * `kind: deck`; everything else takes the Page Spec path unchanged.
 */

import { lockViolations } from '../deck/agent/scoped-edit.js';
import { diffDecks } from '../deck/diff.js';
import { deckIds } from '../deck/identity.js';
import type { DeckDocument } from '../deck/types.js';
import { isDeckDocument, validateDeck } from '../deck/validate.js';
import type { Diagnostic } from '../diagnostics.js';
import { derivedNodeId } from '../hash.js';
import { isPlainObject, type JsonValue } from '../json.js';
import { freshId } from '../spec/block-references.js';
import { diffSpecs, type SpecDiff } from './block-diff.js';

export const isDeckSpec = (spec: unknown): boolean => isDeckDocument(spec);

/** Whether a parsed file holds something a document store may track. */
export function isDocumentShape(value: unknown): boolean {
  if (!isPlainObject(value) || value.version === undefined) return false;
  return Array.isArray(isDeckSpec(value) ? value.slides : value.blocks);
}

export function diffByKind(before: JsonValue, after: JsonValue): SpecDiff {
  return isDeckSpec(before) && isDeckSpec(after)
    ? diffDecks(before as unknown as DeckDocument, after as unknown as DeckDocument)
    : diffSpecs(before, after);
}

/** Locks an edit that bypasses the deck operations would break. */
export const lockedChanges = (before: unknown, after: unknown): Diagnostic[] =>
  isDeckSpec(before) && isDeckSpec(after) ? lockViolations(before, after) : [];

/** Every slide, object and group of a valid deck. */
function nodesOf(deck: DeckDocument) {
  return deck.slides.flatMap((slide) => [slide, ...(slide.objects ?? []), ...(slide.groups ?? [])]);
}

/**
 * A deck with every missing slide and object id written out, never taking an
 * id `previous` used. A deck that does not validate is returned as it is, for
 * the store to report.
 */
export function nameDeckIds(spec: JsonValue, previous?: JsonValue): JsonValue {
  if (validateDeck(spec).deck === undefined) return spec;
  const next = structuredClone(spec) as unknown as DeckDocument;
  const taken = new Set<string>();
  const before = previous === undefined ? undefined : validateDeck(previous).deck;
  for (const node of [...nodesOf(next), ...(before === undefined ? [] : nodesOf(before))]) {
    if (node.id !== undefined) taken.add(node.id);
  }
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
