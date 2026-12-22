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

const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });

/** The words a block says, in any language; types and ids are not content. */
function words(value: JsonValue, out: Set<string> = new Set(), name = ''): Set<string> {
  if (Array.isArray(value)) for (const item of value) words(item, out);
  else if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value as Block)) {
      if (key !== 'id' && key !== 'type') words(item as JsonValue, out, key);
    }
  } else if ((typeof value === 'string' && name !== 'tone') || typeof value === 'number') {
    for (const { segment } of segmenter.segment(String(value).toLowerCase())) {
      for (const word of segment.split(/[^\p{L}\p{M}\p{N}]+/u)) if (word !== '') out.add(word);
    }
  }
  return out;
}

/** The share of words two blocks have in common, 0 to 1. */
function likeness(a: Set<string>, b: Set<string>): number {
  let common = 0;
  for (const word of a) if (b.has(word)) common += 1;
  return common === 0 ? 0 : (2 * common) / (a.size + b.size);
}

/** Below this two blocks may well be unrelated. */
const CONFIDENT = 0.6;

/** The id of every block of a spec, explicit or derived. */
export function blockIdsOf(spec: JsonValue): string[] {
  const all = materializeIds(spec);
  return all.ok ? blockSites(all.spec).map((site) => site.id) : [];
}

/**
 * `spec` with an explicit `id` on every block. Without `previous`, the ids are
 * the ones the compiler derives. With it, a block that has no id takes the id
 * of the previous block it continues: the same content, else clearly the same
 * words and no other candidate as close. Any other block is new and takes an id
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
  const free = () => old.filter((site) => !taken.has(site.id));
  const open = () => sites.filter((site) => site.block.id === undefined);
  const give = (block: Block, id: string) => {
    block.id = id;
    taken.add(id);
  };

  // Contents are compared before any id is written into `next`.
  const contents = new Map(sites.map((site) => [site.block, key(site.block)]));
  for (const site of open()) {
    const same = free().find((candidate) => key(candidate.block) === contents.get(site.block));
    if (same !== undefined) give(site.block, same.id);
  }
  const said = new Map(old.map((site) => [site, words(site.block)]));
  const similar = open()
    .flatMap((site) => {
      const mine = words(site.block);
      return free()
        .filter((candidate) => candidate.block.type === site.block.type)
        .map((candidate) => {
          const score = likeness(said.get(candidate) as Set<string>, mine);
          return { site, candidate, score };
        });
    })
    .filter((pair) => pair.score >= CONFIDENT)
    .sort((a, b) => b.score - a.score);
  for (const pair of similar) {
    const { site, candidate, score } = pair;
    if (site.block.id !== undefined || taken.has(candidate.id)) continue;
    const tied = similar.some(
      (other) =>
        other !== pair &&
        other.score === score &&
        (other.site === site
          ? !taken.has(other.candidate.id)
          : other.candidate === candidate && other.site.block.id === undefined),
    );
    if (!tied) give(site.block, candidate.id);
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
