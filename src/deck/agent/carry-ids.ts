/**
 * Slide and object ids carried from the previous revision of a deck onto one
 * sent without them, by the evidence rule Page Spec blocks use
 * (`document/block-ids.ts`): the same content, the same telling content, or the
 * same words with no other candidate as close. Without that evidence a node is
 * new, because losing an id is safer than moving it.
 */

import { contentKey, pairSlot, type Site, wordsOf } from '../../document/block-ids.js';
import { isPlainObject, type JsonValue } from '../../json.js';
import type { DeckDocument, DeckObject, Slide } from '../types.js';

type Node = Record<string, JsonValue>;

const PLACEMENT = new Set(['id', 'slot', 'frame', 'step', 'animation', 'locks', 'hidden']);

/** What tells one slide from another: its own words and its title. */
function slideTelling(node: Node): JsonValue {
  const slide = node as unknown as Slide;
  const titles = (slide.objects ?? [])
    .filter((object) => object.slot === 'title' && object.type === 'text')
    .map((object) => (object as unknown as Node).text ?? null);
  return {
    notes: node.notes ?? null,
    section: node.section ?? null,
    sources: node.sources ?? null,
    titles,
  };
}

/** What an object says, wherever and however it is placed. */
const objectTelling = (node: Node): JsonValue =>
  Object.fromEntries(Object.entries(node).filter(([name]) => !PLACEMENT.has(name)));

const telling = (of: (node: Node) => JsonValue) => (node: Node) => {
  const content = of(node);
  return wordsOf(content).length > 0 ? contentKey(content) : undefined;
};

function sitesOf(nodes: readonly (Slide | DeckObject)[]): Site[] {
  return nodes.map((node, i) => ({
    id: node.id ?? '',
    pointer: `/${i}`,
    block: node as unknown as Node,
  }));
}

/** Write the carried ids into `next`; `taken` collects every id now in use. */
export function carryDeckIds(next: DeckDocument, before: DeckDocument, taken: Set<string>): void {
  const match = (
    old: readonly (Slide | DeckObject)[],
    open: readonly (Slide | DeckObject)[],
    of: (node: Node) => JsonValue,
  ) => {
    const sites = sitesOf(open);
    // Contents are read before any id is written.
    const contents = new Map(sites.map((site) => [site.block, contentKey(site.block)]));
    pairSlot(
      sitesOf(old).filter((site) => isPlainObject(site.block) && site.id !== ''),
      sites,
      contents,
      telling(of),
      (node, id) => {
        node.id = id;
        taken.add(id);
      },
      taken,
    );
  };
  match(before.slides, next.slides, slideTelling);
  const previous = new Map(before.slides.map((slide) => [slide.id, slide]));
  for (const slide of next.slides) {
    const then = slide.id === undefined ? undefined : previous.get(slide.id);
    if (then !== undefined) match(then.objects ?? [], slide.objects ?? [], objectTelling);
  }
}
