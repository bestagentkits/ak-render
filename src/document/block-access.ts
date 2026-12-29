/**
 * Blocks of a saved document, addressed by id: read some of them, name the
 * ones that changed, and bring some back from an earlier revision. A deck's
 * blocks are its slides, objects and groups.
 *
 * Shared by the local document service and the hosted Worker, so no Node-only
 * import.
 */

import { deckNodes } from '../deck/outline.js';
import { canonicalStringify, isPlainObject, type JsonValue } from '../json.js';
import { type BlockChange, diffSpecs } from './block-diff.js';
import { assignBlockIds, contentKey, identifiedPair } from './block-ids.js';
import { diffByKind, isDeckSpec, nameDocumentIds } from './document-kind.js';

type Block = Record<string, JsonValue> & { id: string; type: string };

export function isBlock(value: unknown): value is Block {
  return isPlainObject(value) && typeof value.id === 'string' && typeof value.type === 'string';
}

export interface FoundBlock {
  block: Block;
  parent?: string;
  /** What a read returns when that is not `block` itself. */
  value?: Record<string, JsonValue>;
}

/** Every id-bearing block in reading order, nested ones after their parent. */
export function blocksOf(spec: JsonValue): FoundBlock[] {
  if (isDeckSpec(spec)) return deckNodes(spec);
  const found: FoundBlock[] = [];
  const walk = (value: unknown, parent: string | undefined): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item, parent);
    } else if (isBlock(value)) {
      found.push(parent === undefined ? { block: value } : { block: value, parent });
      for (const child of Object.values(value)) walk(child, value.id);
    } else if (isPlainObject(value)) {
      for (const child of Object.values(value)) walk(child, parent);
    }
  };
  if (isPlainObject(spec)) walk(spec.blocks, undefined);
  return found;
}

/** Whether `value` binds one of these datasets itself, not through a child block. */
export function binds(value: unknown, datasets: readonly string[]): boolean {
  if (Array.isArray(value)) return value.some((item) => !isBlock(item) && binds(item, datasets));
  if (!isPlainObject(value)) return false;
  if (typeof value.dataRef === 'string' && datasets.includes(value.dataRef)) return true;
  return Object.values(value).some((child) => !isBlock(child) && binds(child, datasets));
}

const tableOf = (spec: JsonValue, name: 'datasets' | 'assets'): Record<string, JsonValue> => {
  const table = isPlainObject(spec) ? spec[name] : undefined;
  return isPlainObject(table) ? (table as Record<string, JsonValue>) : {};
};

/** The named blocks and the datasets they use, or the first id that is not there. */
export function readBlocks(
  spec: JsonValue,
  ids: readonly string[],
):
  | { blocks: Record<string, JsonValue>[]; datasets?: Record<string, JsonValue> }
  | { missing: string } {
  const all = blocksOf(spec);
  const blocks: Record<string, JsonValue>[] = [];
  const datasets: Record<string, JsonValue> = {};
  for (const id of ids) {
    const found = all.find(({ block }) => block.id === id);
    if (found === undefined) return { missing: id };
    blocks.push(found.value ?? found.block);
    for (const [name, rows] of Object.entries(tableOf(spec, 'datasets'))) {
      if (binds(found.block, [name])) datasets[name] = rows;
    }
  }
  return { blocks, ...(Object.keys(datasets).length > 0 ? { datasets } : {}) };
}

/** One block, slide, object or group, and the list that holds it. */
interface Site {
  node: Record<string, JsonValue>;
  /** The containing block or slide; none at the top. */
  parent?: string;
  /** The keys from that container to the list. */
  path: string[];
}

function sitesOf(spec: JsonValue): Site[] {
  const out: Site[] = [];
  if (!isPlainObject(spec)) return out;
  if (isDeckSpec(spec)) {
    const records = (value: unknown) =>
      (Array.isArray(value) ? value.filter(isPlainObject) : []) as Record<string, JsonValue>[];
    for (const slide of records(spec.slides)) {
      out.push({ node: slide, path: ['slides'] });
      for (const list of ['objects', 'groups']) {
        for (const node of records(slide[list])) {
          out.push({ node, parent: slide.id as string, path: [list] });
        }
      }
    }
    return out;
  }
  const walk = (value: unknown, parent: string | undefined, path: string[]): void => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        if (isBlock(item)) {
          out.push({ node: item, ...(parent === undefined ? {} : { parent }), path });
          for (const [key, child] of Object.entries(item)) walk(child, item.id, [key]);
        } else walk(item, parent, [...path, String(index)]);
      });
    } else if (isBlock(value)) {
      for (const [key, child] of Object.entries(value)) walk(child, value.id, [key]);
    } else if (isPlainObject(value)) {
      for (const [key, child] of Object.entries(value)) walk(child, parent, [...path, key]);
    }
  };
  walk(spec.blocks, undefined, ['blocks']);
  return out;
}

const idOf = (site: Site): string => site.node.id as string;

/**
 * `spec` with every id the compiler would derive, the ids a read answers with.
 */
export function withBlockIds(spec: JsonValue): JsonValue {
  return isDeckSpec(spec) ? nameDocumentIds(spec) : assignBlockIds(spec);
}

/**
 * What changed, nested blocks included. Ids are the ones a read of `after`
 * answers with; a removed block keeps its id in `before`.
 */
export function blockChanges(before: JsonValue, after: JsonValue): BlockChange[] {
  if (isDeckSpec(before) || isDeckSpec(after)) return diffByKind(before, after).blocks;
  const [then, next] = identifiedPair(before, after);
  const read = sitesOf(withBlockIds(after));
  const rename = new Map(sitesOf(next).map((site, i) => [idOf(site), idOf(read[i] as Site)]));
  return diffSpecs(then, next).blocks.map((change) =>
    change.kind === 'removed' ? change : { ...change, id: rename.get(change.id) ?? change.id },
  );
}

/** The changed blocks that sit inside another block. */
export function nestedChanges(before: JsonValue, after: JsonValue): string[] {
  const top = new Map(
    [before, after].map((spec) => [
      spec,
      new Set(
        sitesOf(withBlockIds(spec))
          .filter((site) => site.parent === undefined)
          .map(idOf),
      ),
    ]),
  );
  return blockChanges(before, after)
    .filter((change) => !top.get(change.kind === 'removed' ? before : after)?.has(change.id))
    .map((change) => change.id);
}

export type RestoredBlocks =
  | {
      ok: true;
      /** The result, with ids written only where a revision wrote them. */
      spec: JsonValue;
      /** The same with an id on every block, those of `head` kept. */
      named: JsonValue;
      /** Datasets left as they are now, because other blocks read them too. */
      keptDatasets: string[];
      /** Assets the restored blocks use that are left as they are now. */
      keptAssets: string[];
    }
  | { ok: false; missing: string }
  | { ok: false; message: string };

type Node = Record<string, JsonValue>;

/** The nodes of `named` whose id was derived: `raw` has none there. */
function unwrittenIn(raw: unknown, named: unknown, out = new Set<Node>()): Set<Node> {
  if (Array.isArray(named)) {
    for (const [i, item] of named.entries()) unwrittenIn((raw as unknown[])?.[i], item, out);
  } else if (isPlainObject(named)) {
    const source = (isPlainObject(raw) ? raw : {}) as Node;
    if (typeof named.id === 'string' && source.id === undefined) out.add(named as Node);
    for (const [key, child] of Object.entries(named)) unwrittenIn(source[key], child, out);
  }
  return out;
}

/** A copy of `value` whose derived ids are noted in `to` as they were in `from`. */
function copy<T>(value: T, from: ReadonlySet<Node>, to: Set<Node>): T {
  if (Array.isArray(value)) return value.map((item) => copy(item, from, to)) as T;
  if (!isPlainObject(value)) return value;
  const out = Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, copy(item, from, to)]),
  ) as Node;
  if (from.has(value as Node)) to.add(out);
  return out as T;
}

/**
 * For each block of `target`, the block of `now` that is the same one, or none.
 * A written id settles it; otherwise only the content does, as when a file is
 * edited by hand. Place alone is never taken as proof.
 */
function counterparts(
  target: JsonValue,
  was: readonly Site[],
  now: JsonValue,
  unwritten: ReadonlySet<Node>,
): (Node | undefined)[] {
  const held = new Map(sitesOf(now).map((site) => [idOf(site), site.node]));
  const writtenNow = new Set(
    [...held].filter(([, node]) => !unwritten.has(node)).map(([id]) => id),
  );
  const open = structuredClone(target);
  const strip = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(strip);
    else if (isPlainObject(value)) {
      if (typeof value.id === 'string' && !writtenNow.has(value.id)) delete value.id;
      Object.values(value).forEach(strip);
    }
  };
  strip(open);
  const paired = sitesOf(isDeckSpec(open) ? nameDocumentIds(open, now) : assignBlockIds(open, now));
  return was.map((_, i) => {
    const id = paired[i]?.node.id;
    return typeof id === 'string' ? held.get(id) : undefined;
  });
}

/**
 * `head` with the blocks in `ids` as `target` had them, everything inside them
 * included. The ids are the ones a read of `target` answers with. A block still
 * there stays where it is; a removed one goes back beside its old neighbours.
 * Where it cannot be told whether a block was removed or rewritten, nothing is
 * restored. Nothing else changes, and the caller validates the result.
 */
export function restoreBlocks(
  head: JsonValue,
  target: JsonValue,
  ids: readonly string[],
): RestoredBlocks {
  const next = structuredClone(withBlockIds(head));
  const then = withBlockIds(target);
  const unwritten = unwrittenIn(head, next);
  const derived = unwrittenIn(target, then);
  const was = sitesOf(then);
  const wanted = new Set<string>();
  for (const id of ids) {
    if (!was.some((site) => idOf(site) === id)) return { ok: false, missing: id };
    wanted.add(id);
  }

  const now = counterparts(target, was, next, unwritten);
  const claimed = new Set(now.filter((node) => node !== undefined));
  const loose = sitesOf(next)
    .map((site) => site.node)
    .filter((node) => !claimed.has(node));

  const restored: Node[] = [];
  const covered = new Set<string>();
  // Reading order, so a container is back before what goes into it.
  for (const [index, site] of was.entries()) {
    const id = idOf(site);
    if (site.parent !== undefined && covered.has(site.parent)) covered.add(id);
    if (!wanted.has(id) || covered.has(id)) continue;
    covered.add(id);
    const written = !derived.has(site.node);
    const node = copy(site.node, derived, unwritten);
    const current = now[index];
    if (current !== undefined) {
      if (!written) node.id = current.id as string;
      const keptDerived = written ? false : unwritten.has(current);
      for (const key of Object.keys(current)) delete current[key];
      Object.assign(current, node);
      if (keptDerived) unwritten.add(current);
      else unwritten.delete(current);
      unwritten.delete(node);
      restored.push(current);
      continue;
    }

    const parentAt = was.findIndex((other) => idOf(other) === site.parent);
    let holder: unknown = site.parent === undefined ? next : now[parentAt];
    for (const step of site.path.slice(0, -1)) {
      holder = (holder as Record<string, unknown> | undefined)?.[step];
    }
    const last = site.path.at(-1) as string;
    if (isPlainObject(holder) && holder[last] === undefined) holder[last] = [];
    const list = (holder as Record<string, unknown> | undefined)?.[last];
    if (!Array.isArray(list)) {
      return {
        ok: false,
        message: `block "${id}" has no place to go back to; restore the block that held it${
          site.parent === undefined ? '' : ` ("${site.parent}")`
        } instead`,
      };
    }
    const placeOf = (at: number) => (now[at] === undefined ? -1 : list.indexOf(now[at]));
    const beside = was.flatMap((other, at) =>
      other.parent === site.parent && other.path.join('/') === site.path.join('/') ? [at] : [],
    );
    const before = beside.filter((at) => at < index && placeOf(at) >= 0).at(-1);
    const after = beside.find((at) => at > index && placeOf(at) >= 0);
    const low = before === undefined ? -1 : placeOf(before);
    let high = after === undefined ? list.length : placeOf(after);
    if (high <= low) high = list.length;
    const rewritten = (list.slice(low + 1, high) as Node[]).some(
      (other) =>
        loose.includes(other) &&
        other.type === site.node.type &&
        (!written || unwritten.has(other)),
    );
    const moved = !written && loose.some((other) => contentKey(other) === contentKey(site.node));
    if (rewritten || moved) {
      return {
        ok: false,
        message: `block "${id}" has no written id and may have been rewritten or moved since, so which block it is now cannot be told; restore the whole revision, or edit that block`,
      };
    }
    const at = before !== undefined ? low + 1 : after !== undefined ? placeOf(after) : list.length;
    list.splice(at, 0, node);
    now[index] = node;
    restored.push(node);
  }

  const seen = new Set<string>();
  const sites = sitesOf(next);
  for (const { node } of sites) {
    if (unwritten.has(node)) continue;
    if (seen.has(node.id as string)) {
      return {
        ok: false,
        message: `block "${node.id}" has moved since; restore the blocks that held it then and hold it now together`,
      };
    }
    seen.add(node.id as string);
  }
  for (const { node } of sites) {
    if (!unwritten.has(node)) continue;
    let id = node.id as string;
    for (let n = 2; seen.has(id); n += 1) id = `${node.id}-${n}`;
    node.id = id;
    seen.add(id);
  }

  const kept = restoreTables(next, then, restored);
  const bare = new Set<Node>();
  const spec = copy(next, unwritten, bare);
  for (const node of bare) delete (node as Node).id;
  return { ok: true, spec, named: next, ...kept };
}

/** Bring back the datasets and assets the restored blocks need. */
function restoreTables(
  next: JsonValue,
  then: JsonValue,
  restored: readonly Node[],
): { keptDatasets: string[]; keptAssets: string[] } {
  // Datasets are named by `dataRef`; an asset by any string that says its key.
  const refs = new Set<string>();
  const used = new Set<string>();
  const inside = new Set<unknown>();
  const walk = (value: unknown): void => {
    if (typeof value === 'string') used.add(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (isPlainObject(value)) {
      inside.add(value);
      if (typeof value.dataRef === 'string') refs.add(value.dataRef);
      Object.values(value).forEach(walk);
    }
  };
  for (const node of restored) walk(node);

  const keptDatasets: string[] = [];
  const keptAssets: string[] = [];
  for (const table of ['datasets', 'assets'] as const) {
    const current = tableOf(next, table);
    for (const [name, value] of Object.entries(tableOf(then, table))) {
      if (!(table === 'assets' ? used : refs).has(name)) continue;
      const present = current[name];
      if (present !== undefined) {
        if (canonicalStringify(present) === canonicalStringify(value)) continue;
        if (table === 'assets') {
          keptAssets.push(name);
          continue;
        }
        const shared = blocksOf(next).some(
          (found) => !inside.has(found.value ?? found.block) && binds(found.block, [name]),
        );
        if (shared) {
          keptDatasets.push(name);
          continue;
        }
      }
      const root = next as Record<string, JsonValue>;
      root[table] = { ...tableOf(next, table), [name]: structuredClone(value) };
    }
  }
  return { keptDatasets, keptAssets };
}
