/**
 * Block ids that keep naming the same block.
 *
 * A block without an `id` gets one derived from its type and position, so
 * after another program inserts a block, an id read earlier would name a
 * different block. `assignBlockIds` carries the ids of the previous revision
 * over by content instead. Browser and Worker safe.
 */

import { canonicalStringify, isPlainObject, type JsonValue } from '../json.js';
import { blockSites, materializeIds } from '../spec/block-identity.js';

type Block = Record<string, JsonValue>;

/** A block's content with every id in it left out. */
function shape(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(shape);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value as Block)
      .filter(([key]) => key !== 'id')
      .map(([key, item]) => [key, shape(item as JsonValue)]),
  );
}

const key = (value: JsonValue) => canonicalStringify(shape(value));

/** The content of a node with ids left out, and the words it says: what deck ids match on. */
export { key as contentKey, words as wordsOf };

const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });

/** The words a block says, in order and in any language; types and ids are not content. */
function words(value: JsonValue, out: string[] = [], name = ''): string[] {
  if (Array.isArray(value)) for (const item of value) words(item, out);
  else if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value as Block)) {
      if (key !== 'id' && key !== 'type') words(item as JsonValue, out, key);
    }
  } else if ((typeof value === 'string' && name !== 'tone') || typeof value === 'number') {
    for (const { segment } of segmenter.segment(String(value).toLowerCase())) {
      for (const word of segment.split(/[^\p{L}\p{M}\p{N}]+/u)) if (word !== '') out.push(word);
    }
  }
  return out;
}

/** Below this two blocks may well be unrelated. */
const CONFIDENT = 0.6;

/**
 * How sure it is that two blocks are one, edited: 0 unless the words of one
 * all appear, in order, in the other. A swapped word ("North" for "South")
 * reads as another block, because losing an id is safer than moving it.
 */
function likeness(a: readonly string[], b: readonly string[]): number {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  let found = 0;
  for (const word of long) if (word === short[found]) found += 1;
  if (short.length === 0 || found < short.length) return 0;
  const score = (2 * short.length) / (short.length + long.length);
  return score >= CONFIDENT ? score : 0;
}

/** One letter changed, added or dropped, or two neighbours swapped. */
function slip(a: string, b: string): boolean {
  if (/\p{N}/u.test(a + b) || Math.min(a.length, b.length) < 3) return false;
  let start = 0;
  while (start < a.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < Math.min(a.length, b.length) - start && a.at(-1 - end) === b.at(-1 - end)) end += 1;
  const mine = a.slice(start, a.length - end);
  const theirs = b.slice(start, b.length - end);
  if (mine.length === 2 && theirs.length === 2) return mine === `${theirs[1]}${theirs[0]}`;
  return mine.length <= 1 && theirs.length <= 1 && Math.max(a.length, b.length) >= 4;
}

/**
 * Whether two texts differ only by typing slips: at least three words and 70%
 * of them identical. A swapped word or number is other content.
 */
function mistyped(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const off = a.flatMap((word, index) => (word === b[index] ? [] : [index]));
  const same = a.length - off.length;
  return (
    off.length > 0 &&
    same >= 3 &&
    same / a.length >= 0.7 &&
    off.every((index) => slip(a[index] as string, b[index] as string))
  );
}

export type Site = ReturnType<typeof blockSites>[number];

/**
 * The child blocks of each block (of the page under `undefined`), grouped by
 * the slot they sit in: the path to them, with the content of every list item
 * on the way, so a tab's blocks are told from the next tab's.
 */
function families(sites: readonly Site[]): Map<Block | undefined, Map<string, Site[]>> {
  const at = new Map(sites.map((site) => [site.pointer, site]));
  const out = new Map<Block | undefined, Map<string, Site[]>>();
  for (const site of sites) {
    const steps = site.pointer.slice(1).split('/');
    let parent: Site | undefined;
    let from = 0;
    for (let length = steps.length - 1; length > 0 && parent === undefined; length -= 1) {
      parent = at.get(`/${steps.slice(0, length).join('/')}`);
      if (parent !== undefined) from = length;
    }
    let node = parent?.block as JsonValue | undefined;
    const slot = steps.slice(from, -1).map((step) => {
      node = (node as Record<string, JsonValue> | undefined)?.[step];
      if (!/^\d+$/u.test(step) || !isPlainObject(node)) return /^\d+$/u.test(step) ? '' : step;
      const own = Object.entries(node as Block).filter(([, item]) => !Array.isArray(item));
      return key(Object.fromEntries(own));
    });
    const slots = out.get(parent?.block) ?? new Map<string, Site[]>();
    const name = JSON.stringify(slot);
    slots.set(name, [...(slots.get(name) ?? []), site]);
    out.set(parent?.block, slots);
  }
  return out;
}

/** What a block says itself, its child blocks left out. */
function ownContent(block: Block, children: ReadonlySet<unknown>): JsonValue {
  const strip = (value: JsonValue): JsonValue => {
    if (Array.isArray(value)) return value.filter((item) => !children.has(item)).map(strip);
    if (!isPlainObject(value)) return value;
    return Object.fromEntries(
      Object.entries(value as Block).map(([name, item]) => [name, strip(item as JsonValue)]),
    );
  };
  return strip(block as JsonValue);
}

/**
 * Give the children of one matched parent the ids of the children they
 * continue. Only evidence counts: the same content as often on both sides, the
 * same own content of a container found once on each, or the same words with
 * no other candidate as close.
 */
export function pairSlot(
  old: readonly Site[],
  open: readonly Site[],
  contents: ReadonlyMap<Block, string>,
  own: (block: Block) => string | undefined,
  give: (block: Block, id: string) => void,
  taken: ReadonlySet<string>,
): void {
  const isOpen = (site: Site) => site.block.id === undefined;
  const free = (site: Site) => !taken.has(site.id);
  const alike = (of: (block: Block) => string | undefined, mine: (block: Block) => unknown) => {
    const groups = new Map<string, { old: Site[]; now: Site[] }>();
    const group = (name: string) => {
      const found = groups.get(name) ?? { old: [], now: [] };
      groups.set(name, found);
      return found;
    };
    for (const site of old.filter(free)) {
      const name = of(site.block);
      if (name !== undefined) group(name).old.push(site);
    }
    for (const site of open.filter(isOpen)) {
      const name = mine(site.block) as string | undefined;
      if (name !== undefined) group(name).now.push(site);
    }
    return [...groups.values()];
  };

  for (const group of alike(key, (block) => contents.get(block))) {
    if (group.old.length !== group.now.length) continue;
    for (const [index, site] of group.now.entries()) {
      give(site.block, (group.old[index] as Site).id);
    }
  }
  for (const group of alike(own, own)) {
    if (group.old.length === 1 && group.now.length === 1) {
      give((group.now[0] as Site).block, (group.old[0] as Site).id);
    }
  }

  const similar = open
    .filter(isOpen)
    .flatMap((site) =>
      old
        .filter((candidate) => free(candidate) && candidate.block.type === site.block.type)
        .map((candidate) => ({
          site,
          candidate,
          score: likeness(words(candidate.block), words(site.block)),
        })),
    )
    .filter((pair) => pair.score > 0)
    .sort((a, b) => b.score - a.score);
  for (const pair of similar) {
    const { site, candidate, score } = pair;
    if (!isOpen(site) || !free(candidate)) continue;
    const tied = similar.some(
      (other) =>
        other !== pair &&
        other.score === score &&
        (other.site === site
          ? free(other.candidate)
          : other.candidate === candidate && isOpen(other.site)),
    );
    if (!tied) give(site.block, candidate.id);
  }

  // A fixed typo, where the place also says it is the same block.
  const beside = (i: number, j: number) =>
    [-1, 1].every(
      (step) =>
        open[i + step]?.block.id === old[j + step]?.id &&
        (open[i + step] === undefined) === (old[j + step] === undefined),
    );
  const fits = (site: Site, candidate: Site) =>
    site.block.type === candidate.block.type && mistyped(words(candidate.block), words(site.block));
  for (const [i, site] of open.entries()) {
    if (!isOpen(site)) continue;
    const alone = open.filter((other) => isOpen(other) && other.block.type === site.block.type);
    const found = old.filter((candidate) => free(candidate) && fits(site, candidate));
    const candidate = found[0];
    if (candidate === undefined || found.length > 1) continue;
    const only =
      alone.length === 1 &&
      old.filter((other) => free(other) && other.block.type === site.block.type).length === 1;
    if (only || beside(i, old.indexOf(candidate))) give(site.block, candidate.id);
  }
}

/** The id of every block of a spec, explicit or derived. */
export function blockIdsOf(spec: JsonValue): string[] {
  const all = materializeIds(spec);
  return all.ok ? blockSites(all.spec).map((site) => site.id) : [];
}

/**
 * `spec` with an explicit `id` on every block. Without `previous`, the ids are
 * the ones the compiler derives. With it, a block that has no id takes the id
 * of the previous block it continues, looked for only inside the block that
 * continues its parent. Without clear evidence a block is new and takes an id
 * that neither `previous` nor `used` (every id of earlier revisions) holds. A
 * spec that cannot be read is returned unchanged.
 */
export function assignBlockIds(
  spec: JsonValue,
  previous?: JsonValue,
  used: Iterable<string> = [],
): JsonValue {
  const plain = materializeIds(spec);
  if (!plain.ok) return spec;
  if (previous === undefined) return plain.spec;
  const before = materializeIds(previous);
  if (!before.ok) return plain.spec;

  const next = JSON.parse(JSON.stringify(spec)) as JsonValue;
  const sites = blockSites(next);
  const old = blockSites(before.spec);
  const taken = new Set<string>();
  for (const { block } of sites) if (typeof block.id === 'string') taken.add(block.id);
  const give = (block: Block, id: string) => {
    block.id = id;
    taken.add(id);
  };

  // Contents and families are read before any id is written into `next`.
  const contents = new Map(sites.map((site) => [site.block, key(site.block)]));
  const newFamilies = families(sites);
  const oldFamilies = families(old);
  const children = new Set<unknown>([...sites, ...old].map((site) => site.block));
  const owned = new Map<Block, string | undefined>();
  const own = (block: Block) => {
    if (!owned.has(block)) {
      const content = ownContent(block, children);
      // A block with no words of its own says nothing about which one it is.
      const told = words(content).length > 0 && key(content) !== key(block);
      owned.set(block, told ? key(content) : undefined);
    }
    return owned.get(block);
  };
  for (const site of [...sites, ...old]) own(site.block);

  const byId = new Map(old.map((site) => [site.id, site.block]));
  const descend = (now: Block | undefined, then: Block | undefined) => {
    for (const [slot, members] of newFamilies.get(now) ?? []) {
      const before = oldFamilies.get(then)?.get(slot) ?? [];
      pairSlot(before, members, contents, own, give, taken);
    }
  };
  descend(undefined, undefined);
  // Sites are in document order, so a parent is matched before its children.
  for (const site of sites) {
    const then = typeof site.block.id === 'string' ? byId.get(site.block.id) : undefined;
    if (then !== undefined) descend(site.block, then);
  }

  // What is left is new: the derived id, unless the document ever used it.
  const spent = new Set([...taken, ...old.map((site) => site.id), ...used]);
  for (const site of blockSites(next)) {
    if (site.block.id !== undefined) continue;
    let id = site.id;
    for (let n = 2; spent.has(id); n += 1) id = `${site.id}-${n}`;
    site.block.id = id;
    spent.add(id);
  }
  return next;
}

/**
 * Both specs with an id on every block, to compare them: ids the compiler
 * derives are not content. A block of `after` without an id takes the id of the
 * block of `before` it continues; one rewritten where it stood keeps the id of
 * that place, so it reads as changed rather than as removed and added.
 */
export function identifiedPair(before: JsonValue, after: JsonValue): [JsonValue, JsonValue] {
  const then = assignBlockIds(before);
  const next = assignBlockIds(after, then);
  const derived = materializeIds(after);
  const earlier = materializeIds(then);
  if (!derived.ok || !earlier.ok) return [then, next];
  const known = new Map(blockSites(earlier.spec).map((site) => [site.id, site.block.type]));
  const written = blockSites(after);
  const places = blockSites(derived.spec);
  const sites = blockSites(next);
  const held = new Set(sites.map((site) => site.id));
  sites.forEach(({ block }, index) => {
    const place = places[index]?.id;
    if (written[index]?.block.id !== undefined || known.has(block.id as string)) return;
    if (place === undefined || held.has(place) || known.get(place) !== block.type) return;
    block.id = place;
    held.add(place);
  });
  return [then, next];
}
