/**
 * Stable block identity for structural edits.
 *
 * A block without an author `id` gets one derived from its type and position
 * (`derivedNodeId`), so it changes as soon as a sibling is inserted, moved or
 * deleted. An editor that moves blocks around therefore writes the derived id
 * into the spec first (`materializeIds`), and from then on the block keeps it
 * wherever it goes. Copies need fresh ids (`copyWithFreshIds`), and an edit
 * that removes or renames a block can leave an action `target` naming nothing
 * (`brokenReferences`).
 *
 * Every function works on a copy and is deterministic: the same spec and
 * arguments produce the same ids. `materializeIds` refuses a stale `baseHash`
 * exactly as `patch()` does, so it can sit in the same revision loop.
 */

import type { Diagnostic } from '../diagnostics.js';
import { isRenderError } from '../errors.js';
import { isJsonValue, isPlainObject, type JsonValue } from '../json.js';
import { NODE_ID_PATTERN } from '../registry/prop-schema.js';
import { getBlockDefinition } from '../registry/registry.js';
import { pathSegments, toPointer } from './json-patch.js';
import { collectSlotLists, normalizeSpec } from './normalize.js';
import { type ParseOptions, parseSpec } from './parse.js';
import { specHash } from './patch.js';

export interface MaterializeIdsOptions extends ParseOptions {
  /** Hash the caller last saw; a different current hash refuses the call. */
  baseHash?: string;
}

export interface MaterializeIdsResult {
  /** Every requested pointer named a block. When false, `spec` is unchanged. */
  ok: boolean;
  spec: JsonValue;
  /** Hash of `spec`; pass it as the next `baseHash`. */
  hash: string;
  baseHash: string;
  /** Each requested block's pointer and the id it now carries, in request order. */
  ids: { pointer: string; id: string }[];
  diagnostics: Diagnostic[];
}

/** One block of a spec: where it sits and the id the compiler gives it. */
interface BlockSite {
  pointer: string;
  id: string;
  block: Record<string, JsonValue>;
}

/**
 * Write each addressed block's id into the spec as an explicit `id`. A block
 * that already has one keeps it. `pointers` are JSON Pointers to blocks
 * (`/blocks/0/items/1/blocks/0`); omitted, every block in the spec gets its id.
 * The written id is the one the compiler derives today, so the compiled page
 * does not change; only later edits stop moving it.
 */
export function materializeIds(
  input: unknown,
  pointers?: readonly string[],
  options: MaterializeIdsOptions = {},
): MaterializeIdsResult {
  let parsed: unknown;
  try {
    parsed = parseSpec(input, options);
  } catch (error) {
    if (!isRenderError(error)) throw error;
    return refusedIds(null, '', [
      { code: error.code, severity: 'error', message: error.message, path: error.path ?? '$' },
    ]);
  }
  if (!isJsonValue(parsed)) {
    return refusedIds(null, '', [
      { code: 'SPEC_PATCH_ERROR', severity: 'error', message: 'spec is not JSON data', path: '$' },
    ]);
  }
  const base = JSON.parse(JSON.stringify(parsed)) as JsonValue;
  const baseHash = specHash(base);
  if (options.baseHash !== undefined && options.baseHash !== baseHash) {
    return refusedIds(base, baseHash, [
      {
        code: 'SPEC_PATCH_CONFLICT',
        severity: 'error',
        message: `spec changed since ${options.baseHash}: current hash is ${baseHash}; re-read it and patch again`,
        path: '$',
        details: { baseHash: options.baseHash, currentHash: baseHash },
      },
    ]);
  }

  const spec = structuredClone(base);
  const sites = blockSites(spec);
  const byPointer = new Map(sites.map((site) => [site.pointer, site]));
  const requested = pointers ?? sites.map((site) => site.pointer);
  const diagnostics: Diagnostic[] = [];
  const ids: { pointer: string; id: string }[] = [];
  requested.forEach((pointer, index) => {
    const site = byPointer.get(pointer);
    if (site === undefined) {
      diagnostics.push({
        code: 'SPEC_PATCH_ERROR',
        severity: 'error',
        message: `${JSON.stringify(pointer)} does not point at a block`,
        path: `paths[${index}]`,
        details: { blocks: sites.slice(0, 50).map((candidate) => candidate.pointer) },
      });
      return;
    }
    ids.push({ pointer, id: site.id });
  });
  if (diagnostics.length > 0) return refusedIds(base, baseHash, diagnostics);

  // Ids are assigned only after every pointer resolved, so a refusal never
  // leaves a half-materialized spec.
  for (const { pointer, id } of ids) {
    const site = byPointer.get(pointer);
    if (site !== undefined && site.block.id === undefined) site.block.id = id;
  }
  return { ok: true, spec, hash: specHash(spec), baseHash, ids, diagnostics: [] };
}

function refusedIds(
  spec: JsonValue,
  hash: string,
  diagnostics: Diagnostic[],
): MaterializeIdsResult {
  return { ok: false, spec, hash, baseHash: hash, ids: [], diagnostics };
}

/**
 * Every block with the id the compiler gives it. The ids come from the
 * normalizer itself, so a derived id here is byte-identical to the one in the
 * compiled page, including the suffix it gets when two derived ids collide.
 */
function blockSites(spec: JsonValue): BlockSite[] {
  const ids = new Map<string, string>();
  for (const node of normalizeSpec(spec).ir.nodes) {
    if (node.type === 'page') continue;
    const segments = pathSegments(node.path);
    if (segments !== undefined) ids.set(toPointer(segments), node.id);
  }
  const sites: BlockSite[] = [];
  visitBlocks(spec, (block, pointer) => {
    const id = typeof block.id === 'string' ? block.id : ids.get(pointer);
    if (id !== undefined) sites.push({ pointer, id, block });
  });
  return sites;
}

/**
 * Visit every block of a spec, parents before children, with its JSON
 * Pointer: top-level blocks, child `blocks`, and block lists inside list items
 * (`items[].blocks`), the same slots the normalizer builds.
 */
function visitBlocks(
  spec: JsonValue,
  visit: (block: Record<string, JsonValue>, pointer: string) => void,
): void {
  const walk = (entries: JsonValue[], pointer: string, path: string): void => {
    entries.forEach((entry, index) => {
      if (!isPlainObject(entry)) return;
      const block = entry as Record<string, JsonValue>;
      const here = `${pointer}/${index}`;
      const herePath = `${path}[${index}]`;
      visit(block, here);
      if (Array.isArray(block.blocks)) walk(block.blocks, `${here}/blocks`, `${herePath}.blocks`);
      const definition =
        typeof block.type === 'string' ? getBlockDefinition(block.type) : undefined;
      if (definition === undefined) return;
      for (const list of collectSlotLists(definition, block, herePath)) {
        if (list.path === `${herePath}.blocks`) continue;
        const segments = pathSegments(`$.${list.path}`);
        if (segments !== undefined) {
          walk(list.entries as JsonValue[], toPointer(segments), list.path);
        }
      }
    });
  };
  if (isPlainObject(spec) && Array.isArray(spec.blocks)) walk(spec.blocks, '/blocks', 'blocks');
}

export interface CopyWithFreshIdsResult {
  /** A deep copy of the block with every explicit id replaced. */
  block: JsonValue;
  /** Old id to new id, for each id the copy renamed. */
  remap: Record<string, string>;
}

/**
 * A copy of `block` (one block and its nested blocks) ready to insert into
 * `spec` beside the original. Every explicit `id` inside it becomes a fresh
 * id no block of `spec` uses (`<id>-copy`, then `<id>-copy-2`, ...), and an
 * action `target` inside the copy that named a renamed block follows it, so
 * the copy's own controls drive the copy. A target outside the copy is kept.
 *
 * When `block` is one of `spec`'s blocks (the same object, or an equal one),
 * a block of the copy without an id that a target inside the copy names by
 * its derived id gets a fresh explicit id too, and that target follows it:
 * a derived id would otherwise keep naming the original. Other blocks
 * without an id stay without one and get a derived id where they land.
 */
export function copyWithFreshIds(spec: JsonValue, block: JsonValue): CopyWithFreshIdsResult {
  const copy = structuredClone(block);
  const sites = blockSites(spec);
  const taken = new Set(sites.map((site) => site.id));
  const remap: Record<string, string> = {};
  const wrapper: JsonValue = { blocks: [copy] };
  const internal = new Set<string>();
  forEachTarget(wrapper, (action) => {
    internal.add(action.target as string);
  });
  const derived = derivedIdsOf(sites, block);
  visitBlocks(wrapper, (entry, pointer) => {
    let id = typeof entry.id === 'string' ? entry.id : undefined;
    if (id === undefined) {
      // Relative to the copy's root, which sits at `/blocks/0` of the wrapper.
      const named = derived.get(pointer.slice(COPY_ROOT.length));
      if (named === undefined || !internal.has(named)) return;
      id = named;
    }
    const fresh = freshId(id, taken);
    taken.add(fresh);
    remap[id] = fresh;
    entry.id = fresh;
  });
  forEachTarget(wrapper, (action) => {
    const target = action.target as string;
    if (Object.hasOwn(remap, target)) action.target = remap[target] as string;
  });
  return { block: copy, remap };
}

const COPY_ROOT = '/blocks/0';

/**
 * The derived id of every block inside `block` that has no explicit id, keyed
 * by its pointer relative to `block`, when `block` is one of `spec`'s blocks
 * (the same object first, else the first equal one). Empty otherwise: a block
 * from elsewhere has no derived ids in `spec` to follow.
 */
function derivedIdsOf(sites: readonly BlockSite[], block: JsonValue): Map<string, string> {
  const derived = new Map<string, string>();
  if (!isPlainObject(block)) return derived;
  const json = JSON.stringify(block);
  const root =
    sites.find((site) => site.block === block) ??
    sites.find((site) => JSON.stringify(site.block) === json);
  if (root === undefined) return derived;
  for (const site of sites) {
    if (typeof site.block.id === 'string') continue;
    if (site.pointer !== root.pointer && !site.pointer.startsWith(`${root.pointer}/`)) continue;
    derived.set(site.pointer.slice(root.pointer.length), site.id);
  }
  return derived;
}

function freshId(id: string, taken: ReadonlySet<string>): string {
  for (let attempt = 1; ; attempt += 1) {
    const suffix = attempt === 1 ? '-copy' : `-copy-${attempt}`;
    // Keep the result inside the 64-character id limit, without a trailing dash.
    const stem = id.slice(0, 64 - suffix.length).replace(/-+$/u, '');
    const candidate = `${stem}${suffix}`;
    if (!taken.has(candidate) && NODE_ID_PATTERN.test(candidate)) return candidate;
  }
}

/**
 * Every action that names a block with `target`, in the order the spec lists
 * them: the actions of each `on` binding map, at any depth of a block (its
 * own bindings, an item's, a nested block's). A `target` elsewhere (a 3D
 * scene object, a chart field) is not a block reference.
 */
function forEachTarget(
  spec: JsonValue,
  visit: (action: Record<string, JsonValue>, path: string) => void,
): void {
  const actions = (value: JsonValue, path: string): void => {
    if (!isPlainObject(value)) return;
    for (const [event, bound] of Object.entries(value as Record<string, JsonValue>)) {
      const list = Array.isArray(bound) ? bound : [bound];
      list.forEach((action, index) => {
        const at = Array.isArray(bound) ? `${path}.${event}[${index}]` : `${path}.${event}`;
        if (isPlainObject(action) && typeof action.target === 'string') {
          visit(action as Record<string, JsonValue>, at);
        }
      });
    }
  };
  const walk = (value: JsonValue, path: string): void => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        walk(item, `${path}[${index}]`);
      });
      return;
    }
    if (!isPlainObject(value)) return;
    for (const [key, child] of Object.entries(value as Record<string, JsonValue>)) {
      if (key === 'on') actions(child, `${path}.on`);
      else walk(child, `${path}.${key}`);
    }
  };
  if (isPlainObject(spec) && Array.isArray(spec.blocks)) walk(spec.blocks, '$.blocks');
}

/**
 * A diagnostic for each block `target` that names no block of the spec, at
 * the target's own path. Run it after a delete or a rename: the compiler
 * would otherwise emit a control that drives nothing.
 */
export function brokenReferences(spec: JsonValue): Diagnostic[] {
  const known = new Set(blockSites(spec).map((site) => site.id));
  const diagnostics: Diagnostic[] = [];
  forEachTarget(spec, (action, path) => {
    const target = action.target as string;
    if (known.has(target)) return;
    diagnostics.push({
      code: 'SPEC_VALIDATION_ERROR',
      severity: 'error',
      message: `target "${target}" names no block in this spec; point it at an existing block id or remove it`,
      path: `${path}.target`,
      details: { known: [...known].slice(0, 50) },
    });
  });
  return diagnostics;
}
