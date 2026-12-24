/**
 * Which instances on the canvas look different between two versions of a
 * design, told from what each draws from and without expanding any: itself, a
 * layer of a definition it reaches, a token or an asset it names, or the mode.
 */
import { isTokenRef } from '../../design/dependencies.js';
import { childIds, nodeOf, subtreeIds } from '../../design/tree.js';
import type { DesignDocument, DesignNode, InstanceNode } from '../../design/types.js';
import { hashOf } from './hashes.js';

interface Uses {
  tokens: Set<string>;
  assets: Set<string>;
  components: Set<string>;
  fonts: boolean;
}

/** Documents are immutable, so an entry is hashed once. */
const entryHashes = new WeakMap<object, string>();
function entry(value: unknown): string {
  if (typeof value !== 'object' || value === null) return String(value);
  let found = entryHashes.get(value);
  if (found === undefined) {
    found = hashOf(value);
    entryHashes.set(value, found);
  }
  return found;
}

/** Token, asset and component names anywhere in a value. */
function collect(value: unknown, into: Uses, doc: DesignDocument): void {
  if (typeof value === 'string') {
    if (doc.assets && Object.hasOwn(doc.assets, value)) into.assets.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collect(item, into, doc);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  if (isTokenRef(value)) {
    into.tokens.add(value.token);
    return;
  }
  for (const item of Object.values(value)) collect(item, into, doc);
}

function usesOf(node: DesignNode, into: Uses, doc: DesignDocument): void {
  collect(node, into, doc);
  if (node.type === 'text') into.fonts = true;
  if (node.type === 'instance') into.components.add((node as InstanceNode).component);
}

const empty = (): Uses => ({
  tokens: new Set(),
  assets: new Set(),
  components: new Set(),
  fonts: false,
});

/** A hash of everything `uses` names, definitions included. */
function signatures(doc: DesignDocument) {
  const components = new Map<string, string>();
  const tokens = new Map<string, string>();
  let fonts: string | undefined;

  /** A token and all it aliases, as one hash; a chain is walked once. */
  const token = (name: string): string => {
    const stack = [name];
    const open = new Set(stack);
    while (stack.length > 0) {
      const at = stack[stack.length - 1] as string;
      const held = doc.tokens && Object.hasOwn(doc.tokens, at) ? doc.tokens[at] : undefined;
      const next = [held?.value, ...Object.values(held?.modes ?? {})]
        .filter(isTokenRef)
        .map((ref) => ref.token);
      const waiting = next.filter((alias) => !tokens.has(alias) && !open.has(alias));
      if (waiting.length > 0 && !tokens.has(at)) {
        for (const alias of waiting) {
          open.add(alias);
          stack.push(alias);
        }
        continue;
      }
      stack.pop();
      if (!tokens.has(at))
        tokens.set(at, hashOf([at, entry(held), ...next.map((alias) => tokens.get(alias) ?? '')]));
    }
    return tokens.get(name) as string;
  };
  const rest = (uses: Uses): string[] => {
    const parts = [...uses.tokens].sort().map(token);
    for (const id of [...uses.assets].sort()) parts.push(id, entry(doc.assets?.[id]));
    if (uses.fonts) {
      // Hashed, so that every instance with text does not carry the whole list.
      fonts ??= hashOf(
        Object.entries(doc.assets ?? {})
          .filter(([, asset]) => asset.family !== undefined)
          .map(([id, asset]) => `${id}:${entry(asset)}`)
          .sort(),
      );
      parts.push(fonts);
    }
    return parts;
  };
  /** Valid documents hold no cycle and limit how deep definitions nest. */
  const component = (id: string): string => {
    let found = components.get(id);
    if (found !== undefined) return found;
    components.set(id, '');
    const uses = empty();
    const parts: string[] = [];
    for (const inner of subtreeIds(doc, id)) {
      const node = nodeOf(doc, inner) as DesignNode;
      parts.push(entry(node));
      usesOf(node, uses, doc);
    }
    for (const used of [...uses.components].sort()) parts.push(component(used));
    found = hashOf([...parts, ...rest(uses)]);
    components.set(id, found);
    return found;
  };
  return (instance: DesignNode): string => {
    const uses = empty();
    usesOf(instance, uses, doc);
    return [
      entry(instance),
      doc.mode ?? '',
      ...[...uses.components].map(component),
      ...rest(uses),
    ].join('|');
  };
}

/** Instances drawn on the canvas: those not inside a definition. */
export function canvasInstances(doc: DesignDocument): string[] {
  const out: string[] = [];
  const stack = [...doc.children].reverse();
  while (stack.length > 0) {
    const id = stack.pop() as string;
    const node = nodeOf(doc, id);
    if (!node || node.type === 'component') continue;
    if (node.type === 'instance') out.push(id);
    const children = childIds(node);
    for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i] as string);
  }
  return out;
}

/** The instances of `after` that are new or draw something else than in `before`. */
export function affectedBetween(
  before: DesignDocument,
  after: DesignDocument,
): { instances: number; changed: string[] } {
  const was = signatures(before);
  const is = signatures(after);
  const held = canvasInstances(before);
  const known = new Set(held);
  return {
    instances: held.length,
    changed: canvasInstances(after).filter(
      (id) =>
        !known.has(id) ||
        was(nodeOf(before, id) as DesignNode) !== is(nodeOf(after, id) as DesignNode),
    ),
  };
}
