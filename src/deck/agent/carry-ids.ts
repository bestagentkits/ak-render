/**
 * Slide and object ids carried from the previous revision of a deck onto a
 * whole replacement of it sent without them. Identical content keeps its id,
 * and of several copies the one in the original place does. Otherwise a slide
 * is known by its notes, its title or what its objects say, never by the
 * section or source that labels a group of slides, and by the evidence rule
 * Page Spec blocks use (`document/block-ids.ts`). Without that a node is new,
 * because losing an id is safer than moving it.
 */

import { contentKey, pairSlot, type Site, wordsOf } from '../../document/block-ids.js';
import type { JsonValue } from '../../json.js';
import type { DeckDocument, DeckObject, Slide } from '../types.js';

type Node = Record<string, JsonValue>;
type Item = Slide | DeckObject;

const PLACEMENT = new Set(['id', 'slot', 'frame', 'step', 'animation', 'locks', 'hidden']);

/** What an object says, wherever and however it is placed. */
const objectTelling = (node: Node): Node =>
  Object.fromEntries(Object.entries(node).filter(([name]) => !PLACEMENT.has(name)));

/** What tells one slide from another: its notes and title, else its objects. */
function slideTelling(node: Node): Node {
  const slide = node as unknown as Slide;
  const objects = (slide.objects ?? []) as unknown as Node[];
  const titles = objects
    .filter((object) => object.slot === 'title' && object.type === 'text')
    .map((object) => object.text ?? null);
  const own = { notes: node.notes ?? null, titles };
  return wordsOf(own).length > 0 ? own : { objects: objects.map(objectTelling) };
}

/** Identical content keeps its id; extra copies are left to be named anew. */
function carryIdentical(old: readonly Item[], open: readonly Item[], taken: Set<string>): void {
  const groups = new Map<string, { old: number[]; now: number[] }>();
  const group = (node: Item) => {
    const name = contentKey(node as unknown as Node);
    const found = groups.get(name) ?? { old: [], now: [] };
    groups.set(name, found);
    return found;
  };
  old.forEach((node, i) => {
    if (node.id !== undefined && !taken.has(node.id)) group(node).old.push(i);
  });
  open.forEach((node, i) => {
    if (node.id === undefined) group(node).now.push(i);
  });
  for (const { old: before, now } of groups.values()) {
    if (before.length === 0 || now.length < before.length) continue;
    const free = new Set(now);
    // Those still in place first, so an inserted copy never takes their id.
    const inPlace = before.filter((i) => free.delete(i));
    const rest = [...free];
    for (const i of before) {
      let at = i;
      if (!inPlace.includes(i)) {
        at = rest.shift() as number;
      }
      const id = old[i]?.id as string;
      (open[at] as Item).id = id;
      taken.add(id);
    }
  }
}

function carry(
  old: readonly Item[],
  open: readonly Item[],
  telling: (node: Node) => Node,
  taken: Set<string>,
): void {
  carryIdentical(old, open, taken);
  const real = new Map<Node, Item>();
  // Matching sees only what identifies a node, on a stand-in for it.
  const sites = (nodes: readonly Item[]): Site[] =>
    nodes.map((node, i) => {
      const type = (node as { type?: string }).type;
      const block: Node = {
        ...telling(node as unknown as Node),
        ...(type === undefined ? {} : { type }),
        ...(node.id === undefined ? {} : { id: node.id }),
      };
      real.set(block, node);
      return { id: node.id ?? '', pointer: `/${i}`, block };
    });
  const now = sites(open);
  const told = (block: Node) => (wordsOf(block).length > 0 ? contentKey(block) : undefined);
  const contents = new Map<Node, string>();
  for (const { block } of now) {
    const key = told(block);
    if (key !== undefined) contents.set(block, key);
  }
  pairSlot(
    sites(old).filter((site) => site.id !== ''),
    now,
    contents,
    told,
    (block, id) => {
      block.id = id;
      (real.get(block) as Item).id = id;
      taken.add(id);
    },
    taken,
  );
}

/** Write the carried ids into `next`; `taken` collects every id now in use. */
export function carryDeckIds(next: DeckDocument, before: DeckDocument, taken: Set<string>): void {
  carry(before.slides, next.slides, slideTelling, taken);
  const previous = new Map(before.slides.map((slide) => [slide.id, slide]));
  for (const slide of next.slides) {
    const then = slide.id === undefined ? undefined : previous.get(slide.id);
    if (then !== undefined) carry(then.objects ?? [], slide.objects ?? [], objectTelling, taken);
  }
}
