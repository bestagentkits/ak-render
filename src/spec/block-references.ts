/**
 * Block references and fresh copies, without the registry: the parts of
 * block identity (`block-identity.ts`) the in-page editor bundles. A
 * reference is an action `target` naming a block id, inside any `on`
 * binding map at any depth.
 */

import { isPlainObject, type JsonValue } from '../json.js';

/** The same rule as the registry's node id pattern. */
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;

/**
 * Every action that names a block with `target`, in the order the spec lists
 * them: the actions of each `on` binding map, at any depth of a block (its
 * own bindings, an item's, a nested block's). A `target` elsewhere (a 3D
 * scene object, a chart field) is not a block reference.
 */
export function forEachTarget(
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

/** A fresh id derived from `id` that is not in `taken`: `<id>-copy`, `<id>-copy-2`, ... */
export function freshId(id: string, taken: ReadonlySet<string>): string {
  for (let attempt = 1; ; attempt += 1) {
    const suffix = attempt === 1 ? '-copy' : `-copy-${attempt}`;
    // Keep the result inside the 64-character id limit, without a trailing dash.
    const stem = id.slice(0, 64 - suffix.length).replace(/-+$/u, '');
    const candidate = `${stem}${suffix}`;
    if (!taken.has(candidate) && ID_PATTERN.test(candidate)) return candidate;
  }
}

/** Every block id (a plain object with a string `type` and `id`) in `value`, at any depth. */
export function blockIdsIn(value: JsonValue, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) blockIdsIn(item, into);
  } else if (isPlainObject(value)) {
    const record = value as Record<string, JsonValue>;
    if (typeof record.type === 'string' && typeof record.id === 'string') into.add(record.id);
    for (const [key, child] of Object.entries(record)) {
      if (key !== 'on' && key !== 'data') blockIdsIn(child, into);
    }
  }
  return into;
}

/** The targets of `spec` that name no block of it, with the path of each. */
export function missingTargets(spec: JsonValue): { target: string; path: string }[] {
  const known = isPlainObject(spec) ? blockIdsIn(spec.blocks as JsonValue) : new Set<string>();
  const missing: { target: string; path: string }[] = [];
  forEachTarget(spec, (action, path) => {
    const target = action.target as string;
    if (!known.has(target)) missing.push({ target, path: `${path}.target` });
  });
  return missing;
}

/**
 * Ids inside `block` (itself included) that an action outside it names: the
 * references a removal of `block` would break.
 */
export function referencedFromOutside(spec: JsonValue, block: JsonValue): string[] {
  const inside = blockIdsIn(block);
  const outside: string[] = [];
  const blocks = isPlainObject(spec) && Array.isArray(spec.blocks) ? spec.blocks : [];
  const others = { blocks: stripBlock(blocks, block) };
  forEachTarget(others, (action) => {
    const target = action.target as string;
    if (inside.has(target) && !outside.includes(target)) outside.push(target);
  });
  return outside;
}

/** `list` with `block` (by identity or by id) replaced by nothing, at any depth. */
function stripBlock(list: JsonValue[], block: JsonValue): JsonValue[] {
  const id = isPlainObject(block) ? block.id : undefined;
  const strip = (value: JsonValue): JsonValue | undefined => {
    if (
      value === block ||
      (isPlainObject(value) &&
        id !== undefined &&
        value.id === id &&
        value.type === (block as Record<string, JsonValue>).type)
    ) {
      return undefined;
    }
    if (Array.isArray(value)) {
      return value.map(strip).filter((item): item is JsonValue => item !== undefined);
    }
    if (isPlainObject(value)) {
      const out: Record<string, JsonValue> = {};
      for (const [key, child] of Object.entries(value as Record<string, JsonValue>)) {
        const kept = strip(child);
        if (kept !== undefined) out[key] = kept;
      }
      return out;
    }
    return value;
  };
  return strip(list) as JsonValue[];
}

/**
 * A copy of `block` whose root takes `rootId` and every nested block a fresh
 * id not in `taken` (which grows with each id given). Targets inside the copy
 * that named a block of it follow it, so the copy drives itself, not the
 * original. Every block must carry an explicit id (a materialized spec).
 */
export function copyBlockFresh(
  block: JsonValue,
  rootId: string,
  taken: Set<string>,
): { block: JsonValue; remap: Record<string, string> } {
  const copy = structuredClone(block);
  const remap: Record<string, string> = {};
  const visit = (value: JsonValue, root: boolean): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, false);
      return;
    }
    if (!isPlainObject(value)) return;
    const record = value as Record<string, JsonValue>;
    if (typeof record.type === 'string' && typeof record.id === 'string') {
      const next = root ? rootId : freshId(record.id, taken);
      taken.add(next);
      remap[record.id] = next;
      record.id = next;
    }
    for (const [key, child] of Object.entries(record)) {
      if (key !== 'on' && key !== 'data') visit(child, false);
    }
  };
  visit(copy, true);
  forEachTarget({ blocks: [copy] }, (action) => {
    const target = action.target as string;
    if (Object.hasOwn(remap, target)) action.target = remap[target] as string;
  });
  return { block: copy, remap };
}
