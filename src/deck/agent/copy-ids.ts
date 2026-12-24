/**
 * A slide or object copied by a patch `copy` is a new one: it and everything
 * in it take ids that no revision of the deck has used.
 */

import { isPlainObject, type JsonValue } from '../../json.js';
import { blockIdsIn, copyBlockFresh, freshId } from '../../spec/block-references.js';
import type { DeckObject, Slide } from '../types.js';

/** `undefined` when `from` is neither a slide nor an object of the deck. */
export function copyDeckNode(
  deck: JsonValue,
  from: readonly string[],
  value: JsonValue,
  used: Iterable<string>,
  /** Where the copy goes, as pointer segments. */
  to: readonly string[],
): JsonValue | undefined {
  const [root, , list] = from;
  const isSlide = root === 'slides' && from.length === 2;
  const isObject = root === 'slides' && list === 'objects' && from.length === 4;
  if ((!isSlide && !isObject) || !isPlainObject(value) || !isPlainObject(deck)) return undefined;

  const taken = blockIdsIn(deck.slides as JsonValue);
  for (const slide of Array.isArray(deck.slides) ? deck.slides : []) {
    const groups = isPlainObject(slide) && Array.isArray(slide.groups) ? slide.groups : [];
    for (const node of [slide, ...groups]) {
      if (isPlainObject(node) && typeof node.id === 'string') taken.add(node.id);
    }
  }
  const spent = [...used];
  for (const id of spent) taken.add(id);

  const fresh = (id: string): string => {
    const next = freshId(id, taken);
    taken.add(next);
    return next;
  };
  const renamed = new Map<string, string>();
  const rename = (object: DeckObject): void => {
    if (typeof object.id === 'string') {
      const next = fresh(object.id);
      renamed.set(object.id, next);
      object.id = next;
    }
    if (object.type !== 'block' || !isPlainObject(object.block)) return;
    const id = object.block.id;
    const rootId = typeof id === 'string' ? fresh(id) : '';
    object.block = copyBlockFresh(object.block as JsonValue, rootId, taken).block as Record<
      string,
      unknown
    >;
  };

  const copy = structuredClone(value);
  if (isObject) {
    const object = copy as unknown as DeckObject;
    // Animation ids are unique within a slide: the one the copy goes to.
    const slide = (deck.slides as unknown as Slide[])[Number(to[1])];
    const animations = new Set([
      ...spent,
      ...(slide?.objects ?? []).flatMap((o) => (o.animation ?? []).map((track) => track.id)),
    ]);
    for (const track of object.animation ?? []) {
      track.id = freshId(track.id, animations);
      animations.add(track.id);
    }
    rename(object);
    return copy;
  }
  const slide = copy as unknown as Slide;
  if (typeof slide.id === 'string') slide.id = fresh(slide.id);
  for (const object of slide.objects ?? []) rename(object);
  const follow = (id: string) => renamed.get(id) ?? id;
  if (slide.readingOrder !== undefined) slide.readingOrder = slide.readingOrder.map(follow);
  for (const group of slide.groups ?? []) {
    group.id = fresh(group.id);
    group.members = group.members.map(follow);
  }
  // Morph pairs name objects of the slide before the original.
  delete slide.transition?.map;
  return copy;
}
