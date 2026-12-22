/**
 * Slide and object ids carried from the previous revision of a deck onto a
 * whole replacement of it sent without them. Identical content keeps its id,
 * and of several copies the one in the original place does. Otherwise a slide
 * is known by its notes, its title or what its objects say, never by a title,
 * note, section or source that labels a group of slides, and by the evidence rule
 * Page Spec blocks use (`document/block-ids.ts`). Without that a node is new,
 * because losing an id is safer than moving it.
 */

import { contentKey, pairSlot, type Site, wordsOf } from '../../document/block-ids.js';
import type { JsonValue } from '../../json.js';
import type { DeckDocument, DeckObject, Slide } from '../types.js';
import { successors } from './slide-succession.js';

type Node = Record<string, JsonValue>;
type Item = Slide | DeckObject;

const PLACEMENT = new Set(['id', 'slot', 'frame', 'step', 'animation', 'locks', 'hidden']);

/** What an object says, wherever and however it is placed. */
const objectTelling = (node: Node): Node =>
  Object.fromEntries(Object.entries(node).filter(([name]) => !PLACEMENT.has(name)));

/** A slide's notes and title, and its other objects. */
function slideParts(node: Node) {
  const slide = node as unknown as Slide;
  const objects = (slide.objects ?? []) as unknown as Node[];
  const isTitle = (object: Node) => object.slot === 'title' && object.type === 'text';
  return {
    notes: node.notes ?? null,
    titles: objects.filter(isTitle).map((object) => object.text ?? null),
    others: objects.filter((object) => !isTitle(object)).map(objectTelling),
    all: objects.map(objectTelling),
  };
}

/** The notes and titles that more than one slide of either side has. */
function sharedValues(...sides: (readonly Item[])[]): Set<string> {
  const shared = new Set<string>();
  for (const side of sides) {
    const seen = new Set<string>();
    for (const slide of side) {
      const { notes, titles } = slideParts(slide as unknown as Node);
      for (const value of new Set([notes, ...titles])) {
        if (value === null) continue;
        const key = contentKey(value as unknown as Node);
        if (seen.has(key)) shared.add(key);
        seen.add(key);
      }
    }
  }
  return shared;
}

/**
 * What tells one slide from another: its notes and title, else its objects. A
 * note or title that several slides share tells nothing, so such a slide is
 * known by what else it holds, never by its place among them.
 */
function slideTelling(shared: ReadonlySet<string>): (node: Node) => Node {
  return (node) => {
    const { notes, titles, others, all } = slideParts(node);
    const mine = (value: unknown) =>
      value !== null && !shared.has(contentKey(value as unknown as Node));
    const own = { notes: mine(notes) ? notes : null, titles: titles.filter(mine) };
    const ambiguous = [notes, ...titles].some((value) => value !== null && !mine(value));
    if (ambiguous) return { ...own, objects: others };
    return wordsOf(own).length > 0 ? own : { objects: all };
  };
}

/**
 * Which of `now` each of `before` takes, both in order: copies never trade
 * places, and as many as can stay where they were do, so an inserted copy does
 * not take the id of one still in place.
 */
function inOrder(before: readonly number[], now: readonly number[]): number[] {
  const spare = now.length - before.length;
  // best[i][k]: most copies in place from the i-th on, with k of the spare skipped.
  const best = Array.from({ length: before.length + 1 }, () => new Array(spare + 2).fill(0));
  const taking = (i: number, k: number) =>
    (before[i] === now[i + k] ? 1 : 0) + ((best[i + 1] as number[])[k] as number);
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let k = spare; k >= 0; k -= 1) {
      const skip = k < spare ? ((best[i] as number[])[k + 1] as number) : 0;
      (best[i] as number[])[k] = Math.max(taking(i, k), skip);
    }
  }
  let k = 0;
  return before.map((_, i) => {
    while (k < spare && taking(i, k) < ((best[i] as number[])[k] as number)) k += 1;
    return now[i + k] as number;
  });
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
  const give = (from: number, at: number) => {
    const id = old[from]?.id as string;
    (open[at] as Item).id = id;
    taken.add(id);
  };
  for (const { old: before, now } of groups.values()) {
    if (before.length === 0) continue;
    // With fewer copies than before, only one still in its place is known.
    if (now.length < before.length) {
      for (const at of now) if (before.includes(at)) give(at, at);
      continue;
    }
    for (const [index, at] of inOrder(before, now).entries()) give(before[index] as number, at);
  }
}

/**
 * A slide whose title and objects stand as they were is the same one, whatever
 * became of its notes. Slides that look alike are told apart by their order,
 * when as many of them are left on both sides.
 */
function carryRenoted(old: readonly Slide[], open: readonly Slide[], taken: Set<string>): void {
  const shown = (slide: Slide) => {
    const { notes: _, ...rest } = slide as unknown as Node;
    return (slide.objects?.length ?? 0) > 0 ? contentKey(rest) : undefined;
  };
  const alike = (slides: readonly Slide[], free: (slide: Slide) => boolean) => {
    const found = new Map<string, Slide[]>();
    for (const slide of slides.filter(free)) {
      const key = shown(slide);
      if (key === undefined) continue;
      const group = found.get(key) ?? [];
      found.set(key, group);
      group.push(slide);
    }
    return found;
  };
  const before = alike(old, (slide) => slide.id !== undefined && !taken.has(slide.id));
  for (const [key, now] of alike(open, (slide) => slide.id === undefined)) {
    const then = before.get(key);
    if (then?.length !== now.length) continue;
    for (const [index, slide] of now.entries()) {
      slide.id = then[index]?.id as string;
      taken.add(slide.id);
    }
  }
}

/**
 * A slide with no objects has only its notes to say which it is. When they
 * change, it is the one at the same place between the same kept slides, if as
 * many such slides stand there as before.
 */
function carryEmpty(old: readonly Slide[], open: readonly Slide[], taken: Set<string>): void {
  const places = new Map(old.map((slide, i) => [slide.id, i]));
  const look = (slide: Slide | undefined) => {
    if (slide === undefined || (slide.objects?.length ?? 0) > 0) return undefined;
    const { id: _, notes: __, ...rest } = slide as unknown as Node;
    return contentKey(rest);
  };
  let from = -1;
  let waiting: Slide[] = [];
  const settle = (to: number) => {
    const gap = old.slice(from + 1, to).filter(({ id }) => id !== undefined && !taken.has(id));
    const same = (then: Slide, i: number) =>
      look(then) !== undefined && look(then) === look(waiting[i]);
    if (gap.length === waiting.length && gap.every(same)) {
      for (const [i, slide] of waiting.entries()) {
        slide.id = gap[i]?.id as string;
        taken.add(slide.id);
      }
    }
    waiting = [];
  };
  for (const slide of open) {
    if (slide.id === undefined) waiting.push(slide);
    const at = slide.id === undefined ? undefined : places.get(slide.id);
    if (at === undefined) continue;
    if (at > from) settle(at);
    else waiting = [];
    from = at;
  }
  settle(old.length);
}

/** Whether only their notes tie two slides whose titles differ. */
function noteAlone(then: Item, now: Item): boolean {
  const [a, b] = [then, now].map((slide) => slideParts(slide as unknown as Node));
  if (a === undefined || b === undefined || a.notes === null) return false;
  const same = (x: unknown, y: unknown) => contentKey(x as Node) === contentKey(y as Node);
  if (!same(a.notes, b.notes) || a.titles.length === 0 || b.titles.length === 0) return false;
  return !same(a.titles, b.titles) && (a.others.length === 0 || !same(a.others, b.others));
}

function carry(
  old: readonly Item[],
  open: readonly Item[],
  telling: (node: Node) => Node,
  taken: Set<string>,
  refused: (then: Item, now: Item) => boolean = () => false,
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
  const previous = new Map(old.map((node) => [node.id, node]));
  pairSlot(
    sites(old).filter((site) => site.id !== ''),
    now,
    contents,
    told,
    (block, id) => {
      const node = real.get(block) as Item;
      if (refused(previous.get(id) as Item, node)) return;
      block.id = id;
      node.id = id;
      taken.add(id);
    },
    taken,
  );
}

/** Write the carried ids into `next`; `taken` collects every id now in use. */
export function carryDeckIds(next: DeckDocument, before: DeckDocument, taken: Set<string>): void {
  const shared = sharedValues(before.slides, next.slides);
  carryIdentical(before.slides, next.slides, taken);
  carryRenoted(before.slides, next.slides, taken);
  carry(before.slides, next.slides, slideTelling(shared), taken, noteAlone);
  carryEmpty(before.slides, next.slides, taken);
  const previous = new Map(before.slides.map((slide) => [slide.id, slide]));
  for (const slide of next.slides) {
    const then = slide.id === undefined ? undefined : previous.get(slide.id);
    if (then !== undefined) carry(then.objects ?? [], slide.objects ?? [], objectTelling, taken);
  }
  // A locked object left as it was is the same one on the slide that took its
  // slide's place, though that slide is new.
  const replaced = successors(
    before.slides.map((slide) => slide.id),
    next.slides.map((slide) => slide.id),
  );
  for (const [then, now] of replaced) {
    const locked = (before.slides[then]?.objects ?? []).filter(
      (object) => (object.locks?.length ?? 0) > 0,
    );
    carryIdentical(locked, next.slides[now]?.objects ?? [], taken);
  }
}
