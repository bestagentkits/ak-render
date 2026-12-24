/**
 * What an edit has to know about the document before writing: whether a layout
 * handed to it is still of that document, and which geometry locks it could
 * disturb. Documents are values here: what is learnt about one is remembered by
 * its identity, so it must not be changed in place.
 */
import { lockViolations, ownLocks } from '../../design/commands/locks.js';
import { DESIGN_LIMITS } from '../../design/limits.js';
import { childIds, nodeOf, parentIndex } from '../../design/tree.js';
import type { DesignDocument, DesignNode } from '../../design/types.js';
import { canonicalStringify, type JsonValue } from '../../json.js';
import { sourceOf } from './resolve.js';
import type { ResolvedLayout, ResolvedNode } from './types.js';

/** Equal as stored, whatever order the keys are in: undo can write them back in another. */
const same = (a: unknown, b: unknown) => a === b || canonical(a) === canonical(b);

const canonical = (value: unknown) =>
  value === undefined
    ? ''
    : canonicalStringify(JSON.parse(JSON.stringify(value)) as unknown as JsonValue);

/** The top-level layer holding `id`. */
function topOf(layout: ResolvedLayout, id: string): string {
  let at = id;
  for (let depth = 0; depth <= DESIGN_LIMITS.treeDepth; depth += 1) {
    const up = layout.nodes.get(at)?.parent;
    if (up === undefined || up === null) break;
    at = up;
  }
  return at;
}

const fontAssets = (doc: DesignDocument) =>
  Object.entries(doc.assets ?? {}).filter(([, asset]) => asset.family !== undefined);

/**
 * Whether `layout` still shows the tree that holds `id`: the same layers, under
 * the same parents, with the same fields, components of its instances included.
 */
export function layoutMatches(doc: DesignDocument, layout: ResolvedLayout, id: string): boolean {
  const source = sourceOf(layout);
  if (source === doc) return true;
  // A copy of a layout does not say what components and tokens it was resolved
  // with, so nothing in it can be trusted.
  if (!source) return false;
  if (!same(source.tokens, doc.tokens) || source.mode !== doc.mode) return false;
  // Text is measured with the design's own fonts, so another font file is another layout.
  if (source.assets !== doc.assets && !same(fontAssets(source), fontAssets(doc))) return false;
  const top = topOf(layout, id);
  if (!doc.children.includes(top)) return false;
  const parents = parentIndex(doc);
  const components = new Set<string>();
  const stack = [top];
  while (stack.length > 0) {
    const key = stack.pop() as string;
    const shown = layout.nodes.get(key);
    if (!shown) return false;
    // Layers drawn by an instance are checked with their component.
    if (key.includes('/')) continue;
    const node = nodeOf(doc, key);
    if (!node || !same(shown.node, node) || (parents.get(key) ?? null) !== shown.parent)
      return false;
    if (node.type === 'instance') components.add(node.component as string);
    else stack.push(...shown.children);
  }
  // A layout from another document object cannot prove its components unchanged
  // by what it shows, so they are compared with those it was resolved from.
  for (const component of components) if (!sameTree(source, doc, component)) return false;
  return true;
}

function sameTree(source: DesignDocument, doc: DesignDocument, id: string): boolean {
  const seen = new Set<string>();
  const stack = [id];
  while (stack.length > 0) {
    const key = stack.pop() as string;
    if (seen.has(key)) continue;
    seen.add(key);
    const node = nodeOf(doc, key);
    if (!same(nodeOf(source, key), node)) return false;
    if (!node) continue;
    if (node.type === 'instance') stack.push(node.component as string);
    stack.push(...childIds(node));
  }
  return true;
}

const lockedTrees = new WeakMap<DesignDocument, Map<string, boolean>>();

/** Whether a geometry lock lies in `id` or under it, in what its instances draw too. */
export function holdsGeometryLock(doc: DesignDocument, id: string): boolean {
  const known = lockedTrees.get(doc) ?? new Map<string, boolean>();
  lockedTrees.set(doc, known);
  let found = known.get(id);
  if (found !== undefined) return found;
  found = false;
  const seen = new Set<string>();
  const stack = [id];
  while (stack.length > 0 && !found) {
    const key = stack.pop() as string;
    if (seen.has(key)) continue;
    seen.add(key);
    const node = nodeOf(doc, key);
    if (!node) continue;
    found = ownLocks(node).includes('geometry');
    if (node.type === 'instance') stack.push(node.component as string);
    stack.push(...childIds(node));
  }
  known.set(id, found);
  return found;
}

const lockedShown = new WeakMap<ResolvedLayout, Array<[key: string, top: string]>>();

/** The geometry-locked layers of a layout under the given top-level layers. */
export function lockedLayers(layout: ResolvedLayout, roots: readonly string[]): ResolvedNode[] {
  let all = lockedShown.get(layout);
  if (!all) {
    all = [];
    for (const [key, node] of layout.nodes)
      if (node.locks.has('geometry')) all.push([key, topOf(layout, key)]);
    lockedShown.set(layout, all);
  }
  const wanted = new Set(roots);
  return all
    .filter(([, top]) => wanted.has(top))
    .map(([key]) => layout.nodes.get(key) as ResolvedNode);
}

/**
 * The layer a batch of `set` commands may not write, by the rules the command
 * path locks by, without applying it to the whole document again.
 */
export function refusedBySets(
  doc: DesignDocument,
  sets: ReadonlyMap<string, Record<string, unknown>>,
): string | undefined {
  const nodes = { ...doc.nodes };
  for (const [id, props] of sets) {
    const node = { ...(nodeOf(doc, id) as unknown as Record<string, unknown>) };
    for (const [key, value] of Object.entries(props))
      if (value === null) delete node[key];
      else node[key] = value;
    nodes[id] = node as unknown as DesignNode;
  }
  return lockViolations(doc, { ...doc, nodes })[0]?.nodeId;
}
