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

/** How many fields besides the type two blocks share. */
function shared(a: Block, b: Block): number {
  return Object.keys(a).filter(
    (name) =>
      name !== 'type' &&
      name !== 'id' &&
      Object.hasOwn(b, name) &&
      key(a[name] as JsonValue) === key(b[name] as JsonValue),
  ).length;
}

/**
 * `spec` with an explicit `id` on every block. Without `previous`, the ids are
 * the ones the compiler derives. With it, a block that has no id takes the id
 * of the previous block it continues (same content, else same type with some
 * field unchanged, else the only one of its type on both sides), and a new
 * block never takes an id `previous` used. A spec that cannot be read is
 * returned unchanged.
 */
export function assignBlockIds(spec: JsonValue, previous?: JsonValue): JsonValue {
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
  const similar = open()
    .flatMap((site) =>
      free()
        .filter((candidate) => candidate.block.type === site.block.type)
        .map((candidate) => ({ site, candidate, score: shared(candidate.block, site.block) })),
    )
    .filter((pair) => pair.score > 0)
    .sort((a, b) => b.score - a.score);
  for (const { site, candidate } of similar) {
    if (site.block.id === undefined && !taken.has(candidate.id)) give(site.block, candidate.id);
  }
  for (const site of open()) {
    const rivals = open().filter((other) => other.block.type === site.block.type);
    const matches = free().filter((candidate) => candidate.block.type === site.block.type);
    if (rivals.length === 1 && matches.length === 1) give(site.block, matches[0]?.id as string);
  }

  // What is left is new: the derived id, unless the previous revision used it.
  const used = new Set([...taken, ...old.map((site) => site.id)]);
  for (const site of blockSites(next)) {
    if (site.block.id !== undefined) continue;
    let id = site.id;
    for (let n = 2; used.has(id); n += 1) id = `${site.id}-${n}`;
    site.block.id = id;
    used.add(id);
  }
  return next;
}
