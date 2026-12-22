/**
 * Stable slide and object identity, by the rules of `spec/block-identity.ts`:
 * an author `id` wins, otherwise one is derived from type and position, and a
 * structural edit first writes the derived ids into the document so they stop
 * depending on position. Copies take fresh `-copy` ids. Ids are unique across
 * the whole deck.
 */

import { derivedNodeId } from '../hash.js';
import { freshId } from '../spec/block-references.js';
import type { DeckDocument } from './types.js';

export interface DeckIds {
  /** `ids.slides[i]` is the id of slide `i`. */
  slides: string[];
  /** `ids.objects[i][j]` is the id of object `j` of slide `i`. */
  objects: string[][];
  all: Set<string>;
}

export function deckIds(deck: DeckDocument): DeckIds {
  const all = new Set<string>();
  // Author ids are reserved first, so a derived id never takes one of them.
  for (const slide of deck.slides) {
    if (slide.id !== undefined) all.add(slide.id);
    for (const object of slide.objects ?? []) if (object.id !== undefined) all.add(object.id);
    for (const group of slide.groups ?? []) all.add(group.id);
  }
  const take = (authored: string | undefined, type: string, path: string): string => {
    if (authored !== undefined) return authored;
    const derived = derivedNodeId(type, path);
    const id = all.has(derived) ? freshId(derived, all) : derived;
    all.add(id);
    return id;
  };
  const slides: string[] = [];
  const objects: string[][] = [];
  deck.slides.forEach((slide, i) => {
    slides.push(take(slide.id, 'slide', `slides[${i}]`));
    objects.push(
      (slide.objects ?? []).map((object, j) =>
        take(object.id, object.type, `slides[${i}].objects[${j}]`),
      ),
    );
  });
  return { slides, objects, all };
}

/** A copy of the deck with every slide and object id written out. */
export function withDeckIds(deck: DeckDocument): DeckDocument {
  const ids = deckIds(deck);
  const copy = structuredClone(deck);
  copy.slides.forEach((slide, i) => {
    slide.id = ids.slides[i] as string;
    slide.objects?.forEach((object, j) => {
      object.id = ids.objects[i]?.[j] as string;
    });
  });
  return copy;
}
