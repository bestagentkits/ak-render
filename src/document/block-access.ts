/**
 * Blocks of a saved document, addressed by id: read some of them, and name the
 * ones that changed. A deck's
 * blocks are its slides, objects and groups.
 *
 * Shared by the local document service and the hosted Worker, so no Node-only
 * import.
 */

import { deckNodes } from '../deck/outline.js';
import { isPlainObject, type JsonValue } from '../json.js';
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
