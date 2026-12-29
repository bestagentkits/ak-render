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
import { assignBlockIds, identifiedPair } from './block-ids.js';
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

/** The ids written in a spec, as opposed to ones derived from type and place. */
function writtenIds(spec: JsonValue): Set<string> {
  const ids = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) for (const item of value) walk(item);
    else if (isPlainObject(value)) {
      if (typeof value.id === 'string') ids.add(value.id);
      for (const child of Object.values(value)) walk(child);
    }
  };
  walk(spec);
  return ids;
}

/**
 * `spec` with every id the compiler would derive, the ids a read answers with.
 */
export function withBlockIds(spec: JsonValue): JsonValue {
  return isDeckSpec(spec) ? nameDocumentIds(spec) : assignBlockIds(spec);
}

/** Both revisions named alike: `after` blocks carry the ids of the ones they continue. */
function paired(before: JsonValue, after: JsonValue): [JsonValue, JsonValue] {
  if (!isDeckSpec(before)) return identifiedPair(before, after);
  const then = nameDocumentIds(before);
  return [then, nameDocumentIds(after, then)];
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
      spec: JsonValue;
      /** Datasets left as they are now, because other blocks read them too. */
      keptDatasets: string[];
    }
  | { ok: false; missing: string }
  | { ok: false; message: string };

/**
 * `head` with the blocks in `ids` as `target` had them, everything inside them
 * included. A block still there stays where it is; a removed one goes back
 * beside its old neighbours. Nothing else changes, and the caller validates the
 * result.
 */
export function restoreBlocks(
  head: JsonValue,
  target: JsonValue,
  ids: readonly string[],
): RestoredBlocks {
  const [now, then] = paired(head, target);
  const next = structuredClone(now);
  const was = sitesOf(then);
  // A removed block may be asked for by the id a read of `target` answers with.
  const alias = sitesOf(withBlockIds(target));
  const held = new Set(sitesOf(now).map(idOf));
  const wanted = new Set<string>();
  for (const id of ids) {
    let found = was.find((site) => idOf(site) === id);
    if (found === undefined && !held.has(id)) {
      found = was[alias.findIndex((site) => idOf(site) === id)];
    }
    if (found === undefined) return { ok: false, missing: id };
    wanted.add(idOf(found));
  }

  const restored: Record<string, JsonValue>[] = [];
  const covered = new Set<string>();
  // Reading order, so a container is back before what goes into it.
  for (const [index, site] of was.entries()) {
    const id = idOf(site);
    if (site.parent !== undefined && covered.has(site.parent)) covered.add(id);
    if (!wanted.has(id) || covered.has(id)) continue;
    covered.add(id);
    const node = structuredClone(site.node);
    restored.push(node);
    const sites = sitesOf(next);
    const current = sites.find((other) => idOf(other) === id);
    if (current !== undefined) {
      for (const key of Object.keys(current.node)) delete current.node[key];
      Object.assign(current.node, node);
      continue;
    }
    const container =
      site.parent === undefined
        ? (next as Record<string, JsonValue>)
        : sites.find((other) => idOf(other) === site.parent)?.node;
    let holder: unknown = container;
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
    const placeOf = (other: Site) =>
      list.findIndex((item) => isPlainObject(item) && item.id === idOf(other));
    const beside = (other: Site) =>
      other.parent === site.parent && other.path.join('/') === site.path.join('/');
    const before = was
      .slice(0, index)
      .filter((other) => beside(other) && placeOf(other) >= 0)
      .at(-1);
    const after = was.slice(index + 1).find((other) => beside(other) && placeOf(other) >= 0);
    const at =
      before !== undefined
        ? placeOf(before) + 1
        : after !== undefined
          ? placeOf(after)
          : list.length;
    list.splice(at, 0, node);
  }

  const seen = new Set<string>();
  for (const site of sitesOf(next)) {
    if (seen.has(idOf(site))) {
      return {
        ok: false,
        message: `block "${idOf(site)}" has moved since; restore the blocks that held it then and hold it now together`,
      };
    }
    seen.add(idOf(site));
  }

  const keptDatasets = restoreTables(next, then, restored);

  // Ids nobody wrote stay unwritten.
  const written = new Set([...writtenIds(head), ...writtenIds(target)]);
  for (const site of sitesOf(next)) if (!written.has(idOf(site))) delete site.node.id;
  return { ok: true, spec: next, keptDatasets };
}

/** Bring back the datasets and assets the restored blocks need. */
function restoreTables(
  next: JsonValue,
  then: JsonValue,
  restored: readonly Record<string, JsonValue>[],
): string[] {
  // Datasets are named by `dataRef`; an asset by any string that says its key.
  const refs = new Set<string>();
  const used = new Set<string>();
  const inside = new Set<unknown>();
  const walk = (value: unknown): void => {
    if (typeof value === 'string') used.add(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (isPlainObject(value)) {
      inside.add(value.id);
      if (typeof value.dataRef === 'string') refs.add(value.dataRef);
      Object.values(value).forEach(walk);
    }
  };
  for (const node of restored) walk(node);

  const kept: string[] = [];
  for (const table of ['datasets', 'assets'] as const) {
    const current = tableOf(next, table);
    for (const [name, value] of Object.entries(tableOf(then, table))) {
      if (!(table === 'assets' ? used : refs).has(name)) continue;
      const present = current[name];
      if (present !== undefined) {
        if (table === 'assets' || canonicalStringify(present) === canonicalStringify(value))
          continue;
        const shared = blocksOf(next).some(
          ({ block }) => !inside.has(block.id) && binds(block, [name]),
        );
        if (shared) {
          kept.push(name);
          continue;
        }
      }
      const root = next as Record<string, JsonValue>;
      root[table] = { ...tableOf(next, table), [name]: structuredClone(value) };
    }
  }
  return kept;
}
