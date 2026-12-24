/** Read-only views a renderer needs: token values and what an instance shows. */
import { isPlainObject } from '../json.js';
import { isTokenRef } from './dependencies.js';
import { DESIGN_LIMITS } from './limits.js';
import { childIds, nodeOf } from './tree.js';
import {
  type DesignDocument,
  type DesignNode,
  type InstanceNode,
  OVERRIDE_FIELDS,
} from './types.js';

/** The literal a token stands for, or undefined when it is missing or loops. */
export function resolveToken(doc: DesignDocument, name: string): string | number | undefined {
  if (!doc.tokens) return undefined;
  // Token maps are immutable, so a long chain is walked once.
  let memo = literals.get(doc.tokens);
  if (!memo) {
    memo = new Map();
    literals.set(doc.tokens, memo);
  }
  const key = `${doc.mode ?? ''}/${name}`;
  if (memo.has(key)) return memo.get(key);
  const found = follow(doc, name);
  memo.set(key, found);
  return found;
}

const literals = new WeakMap<object, Map<string, string | number | undefined>>();

function follow(doc: DesignDocument, name: string): string | number | undefined {
  const seen = new Set<string>();
  let at = name;
  while (!seen.has(at)) {
    seen.add(at);
    const token = doc.tokens && Object.hasOwn(doc.tokens, at) ? doc.tokens[at] : undefined;
    if (!token) return undefined;
    const value =
      doc.mode !== undefined && token.modes && Object.hasOwn(token.modes, doc.mode)
        ? (token.modes[doc.mode] as typeof token.value)
        : token.value;
    if (!isTokenRef(value)) return value;
    at = value.token;
  }
  return undefined;
}

/** A copy of `value` with every `{ token }` replaced by its literal. */
export function resolveTokens<T>(doc: DesignDocument, value: T): T {
  if (Array.isArray(value)) return value.map((v) => resolveTokens(doc, v)) as T;
  if (!isPlainObject(value)) return value;
  if (isTokenRef(value)) return resolveToken(doc, value.token) as T;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveTokens(doc, v)])) as T;
}

/**
 * A definition node as an instance shows it. Only `OVERRIDE_FIELDS` are
 * applied: a file may carry other keys, which are kept but must never change
 * what the layer is or what is under it. Every merge of an override goes
 * through here.
 */
export function overridden(source: DesignNode, patch: object): DesignNode {
  const node = { ...source } as unknown as Record<string, unknown>;
  for (const field of OVERRIDE_FIELDS)
    if (Object.hasOwn(patch, field)) node[field] = (patch as Record<string, unknown>)[field];
  // Inherited runs index the definition's text, so new text drops them.
  if (Object.hasOwn(patch, 'text') && !Object.hasOwn(patch, 'runs')) delete node.runs;
  return node as unknown as DesignNode;
}

/** An override aimed through nested instances; `path` starts at a layer of the definition. */
export interface NestedPatch {
  path: readonly string[];
  patch: object;
}

/** `top` over `base`. New text without runs drops the runs under it. */
function layered(base: object | undefined, top: object): object {
  const out: Record<string, unknown> = { ...base, ...top };
  if (Object.hasOwn(top, 'text') && !Object.hasOwn(top, 'runs')) delete out.runs;
  return out;
}

/**
 * What applies inside an instance: its own overrides, then those an outer
 * instance aimed into it, which win. `inherited` paths start in its definition.
 */
export function instanceContext(
  node: DesignNode,
  inherited: readonly NestedPatch[] = [],
): { overrides: Record<string, object>; deeper: NestedPatch[] } {
  const { overrides: direct, nested } = node as Partial<InstanceNode>;
  const own = (nested ?? []).map((entry) => ({
    path: entry.at.split('/'),
    patch: entry.override as object,
  }));
  if (own.length === 0 && inherited.length === 0)
    return { overrides: (direct ?? {}) as Record<string, object>, deeper: [] };
  const overrides = new Map<string, object>(Object.entries(direct ?? {}));
  const deeper: NestedPatch[] = [];
  for (const entry of [...own, ...inherited]) {
    const [head] = entry.path as [string];
    if (entry.path.length === 1) overrides.set(head, layered(overrides.get(head), entry.patch));
    else deeper.push(entry);
  }
  return { overrides: Object.fromEntries(overrides), deeper };
}

/** The entries of `deeper` that go into the instance `id`, by instance. */
export function inheritedBy(deeper: readonly NestedPatch[]): Map<string, NestedPatch[]> {
  const out = new Map<string, NestedPatch[]>();
  for (const { path, patch } of deeper) {
    const [head, ...rest] = path as [string, ...string[]];
    let list = out.get(head);
    if (!list) {
      list = [];
      out.set(head, list);
    }
    list.push({ path: rest, patch });
  }
  return out;
}

export interface ExpandedNode {
  /** `<instance id>/<definition node id>` inside an instance, else the node id. */
  key: string;
  node: DesignNode;
  children: ExpandedNode[];
}

export type ExpandResult =
  | { ok: true; root: ExpandedNode }
  | { ok: false; code: 'NOT_FOUND' | 'DESIGN_BOUNDS'; message: string };

class TooLarge extends Error {}

/** An instance as it was last expanded, and every layer that went into it. */
interface Kept {
  root: ExpandedNode;
  /** Each id read, with the node it held then. */
  reads: Map<string, DesignNode | undefined>;
  entries: number;
  height: number;
}

/**
 * Expanded instances kept between versions of a design. One is used again only
 * while every layer it was built from is the very same frozen object, which
 * cannot have changed, so a kept view is never stale.
 */
export interface ExpansionCache {
  /** Instances expanded so far. */
  readonly computed: number;
  readonly kept: Map<string, Kept>;
  expanded(): void;
}

export function createExpansionCache(): ExpansionCache {
  let computed = 0;
  return {
    get computed() {
      return computed;
    },
    kept: new Map(),
    expanded() {
      computed += 1;
    },
  };
}

/** What one instance has read so far; `frozen` is false once anything could still change. */
interface Reading {
  reads: Map<string, DesignNode | undefined>;
  height: number;
  frozen: boolean;
}

/**
 * The tree a renderer draws for `id`: instances show their definition's
 * children with overrides applied. Nothing is written back to the document.
 * The tree has its own limits, so a document that skipped validation is
 * refused here and cannot hang the caller.
 */
export function expandNode(doc: DesignDocument, id: string, cache?: ExpansionCache): ExpandResult {
  let entries = 0;
  /** The instances being expanded for the cache, outermost first. */
  const open: Array<Reading & { depth: number }> = [];
  const read = (at: string, depth: number): DesignNode | undefined => {
    const node = nodeOf(doc, at);
    const into = open[open.length - 1];
    if (into) {
      into.reads.set(at, node);
      into.height = Math.max(into.height, depth - into.depth + 1);
      if (node && !Object.isFrozen(node)) into.frozen = false;
    }
    return node;
  };
  /** Hand what an inner instance read to the one around it. */
  const pass = (inner: Reading, depth: number) => {
    const into = open[open.length - 1];
    if (!into) return;
    for (const [at, node] of inner.reads) into.reads.set(at, node);
    into.height = Math.max(into.height, depth - into.depth + inner.height);
    into.frozen &&= inner.frozen;
  };
  const build = (
    at: string,
    prefix: string,
    overrides: Record<string, unknown>,
    used: ReadonlySet<string>,
    depth: number,
    deeper: Map<string, NestedPatch[]>,
  ): ExpandedNode | undefined => {
    const source = read(at, depth);
    if (!source) return undefined;
    // Only an instance nothing outside it has changed is kept.
    const slot =
      cache &&
      source.type === 'instance' &&
      !Object.hasOwn(overrides, at) &&
      !deeper.get(at)?.length
        ? `${prefix}${at}`
        : undefined;
    if (slot !== undefined) {
      const held = cache?.kept.get(slot);
      if (
        held &&
        depth + held.height - 1 <= DESIGN_LIMITS.expandedDepth &&
        entries + held.entries <= DESIGN_LIMITS.expandedNodes &&
        [...held.reads].every(([name, node]) => !used.has(name) && nodeOf(doc, name) === node)
      ) {
        entries += held.entries;
        pass({ reads: held.reads, height: held.height, frozen: true }, depth);
        return held.root;
      }
      open.push({
        reads: new Map([[at, source]]),
        height: 1,
        frozen: Object.isFrozen(source),
        depth,
      });
      cache?.expanded();
    }
    const before = entries;
    entries += 1;
    if (entries > DESIGN_LIMITS.expandedNodes || depth > DESIGN_LIMITS.expandedDepth)
      throw new TooLarge();
    const patch = Object.hasOwn(overrides, at) ? (overrides[at] as object) : undefined;
    const node = patch ? overridden(source, patch) : source;
    const key = `${prefix}${at}`;
    let ids = childIds(node);
    let inner = { prefix, overrides, used, deeper };
    if (node.type === 'instance' && !used.has(node.component as string)) {
      const definition = read(node.component as string, depth);
      ids = definition ? childIds(definition) : [];
      const context = instanceContext(node, deeper.get(at));
      inner = {
        prefix: `${key}/`,
        overrides: context.overrides,
        used: new Set([...used, node.component as string]),
        deeper: inheritedBy(context.deeper),
      };
    }
    const children: ExpandedNode[] = [];
    for (const child of ids) {
      const built = build(
        child,
        inner.prefix,
        inner.overrides,
        inner.used,
        depth + 1,
        inner.deeper,
      );
      if (built) children.push(built);
    }
    const built = { key, node, children };
    if (slot !== undefined) {
      const reading = open.pop() as Reading;
      if (reading.frozen)
        cache?.kept.set(slot, {
          root: built,
          reads: reading.reads,
          entries: entries - before,
          height: reading.height,
        });
      else cache?.kept.delete(slot);
      pass(reading, depth);
    }
    return built;
  };
  try {
    const root = build(id, '', {}, new Set(), 1, new Map());
    return root ? { ok: true, root } : { ok: false, code: 'NOT_FOUND', message: 'no such layer' };
  } catch (error) {
    if (!(error instanceof TooLarge)) throw error;
    return { ok: false, code: 'DESIGN_BOUNDS', message: 'the layers expand past the limit' };
  }
}
