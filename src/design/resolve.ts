/** Read-only views a renderer needs: token values and what an instance shows. */
import { isPlainObject } from '../json.js';
import { isTokenRef } from './dependencies.js';
import { childIds, nodeOf } from './tree.js';
import type { DesignDocument, DesignNode } from './types.js';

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

/** A definition node as an instance shows it. */
export function overridden(source: DesignNode, patch: object): DesignNode {
  const node = { ...source, ...patch } as DesignNode & { runs?: unknown };
  // Inherited runs index the definition's text, so new text drops them.
  if ('text' in patch && !('runs' in patch)) delete node.runs;
  return node;
}

export interface ExpandedNode {
  /** `<instance id>/<definition node id>` inside an instance, else the node id. */
  key: string;
  node: DesignNode;
  children: ExpandedNode[];
}

/**
 * The tree a renderer draws for `id`: instances show their definition's
 * children with overrides applied. Nothing is written back to the document.
 */
export function expandNode(doc: DesignDocument, id: string): ExpandedNode | undefined {
  const build = (
    at: string,
    prefix: string,
    overrides: Record<string, unknown>,
    used: ReadonlySet<string>,
  ): ExpandedNode | undefined => {
    const source = nodeOf(doc, at);
    if (!source) return undefined;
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
    const children = ids
      .map((child) => build(child, inner.prefix, inner.overrides, inner.used))
      .filter((child): child is ExpandedNode => child !== undefined);
    return { key, node, children };
  };
  return build(id, '', {}, new Set());
}
