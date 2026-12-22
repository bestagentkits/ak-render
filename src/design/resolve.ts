/** Read-only views a renderer needs: token values and what an instance shows. */
import { isPlainObject } from '../json.js';
import { isTokenRef } from './dependencies.js';
import { DESIGN_LIMITS } from './limits.js';
import { childIds, nodeOf } from './tree.js';
import { type DesignDocument, type DesignNode, OVERRIDE_FIELDS } from './types.js';

/** The literal a token stands for, or undefined when it is missing or loops. */
export function resolveToken(doc: DesignDocument, name: string): string | number | undefined {
  if (!doc.tokens) return undefined;
  // Token maps are immutable, so a long chain is walked once.
  let memo = literals.get(doc.tokens);
  if (!memo) {
    memo = new Map();
    literals.set(doc.tokens, memo);
  }
  if (memo.has(name)) return memo.get(name);
  const found = follow(doc, name);
  memo.set(name, found);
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
    if (!isTokenRef(token.value)) return token.value;
    at = token.value.token;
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

/**
 * The tree a renderer draws for `id`: instances show their definition's
 * children with overrides applied. Nothing is written back to the document.
 * The tree has its own limits, so a document that skipped validation is
 * refused here and cannot hang the caller.
 */
export function expandNode(doc: DesignDocument, id: string): ExpandResult {
  let entries = 0;
  const build = (
    at: string,
    prefix: string,
    overrides: Record<string, unknown>,
    used: ReadonlySet<string>,
    depth: number,
  ): ExpandedNode | undefined => {
    const source = nodeOf(doc, at);
    if (!source) return undefined;
    entries += 1;
    if (entries > DESIGN_LIMITS.expandedNodes || depth > DESIGN_LIMITS.expandedDepth)
      throw new TooLarge();
    const patch = Object.hasOwn(overrides, at) ? (overrides[at] as object) : undefined;
    const node = patch ? overridden(source, patch) : source;
    const key = `${prefix}${at}`;
    let ids = childIds(node);
    let inner = { prefix, overrides, used };
    if (node.type === 'instance' && !used.has(node.component as string)) {
      const definition = nodeOf(doc, node.component as string);
      ids = definition ? childIds(definition) : [];
      inner = {
        prefix: `${key}/`,
        overrides: (node.overrides ?? {}) as Record<string, unknown>,
        used: new Set([...used, node.component as string]),
      };
    }
    const children: ExpandedNode[] = [];
    for (const child of ids) {
      const built = build(child, inner.prefix, inner.overrides, inner.used, depth + 1);
      if (built) children.push(built);
    }
    return { key, node, children };
  };
  try {
    const root = build(id, '', {}, new Set(), 1);
    return root ? { ok: true, root } : { ok: false, code: 'NOT_FOUND', message: 'no such layer' };
  } catch (error) {
    if (!(error instanceof TooLarge)) throw error;
    return { ok: false, code: 'DESIGN_BOUNDS', message: 'the layers expand past the limit' };
  }
}
