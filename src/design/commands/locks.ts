/**
 * Lock enforcement by effect, not by command. A lock covers its node and every
 * descendant, so what is compared is what those layers *show* before and after
 * a batch: resizing an ancestor, changing a token, editing a component
 * definition or deleting a parent are all refused when they would change a
 * locked layer.
 *
 * Geometry is measured inside the top-level ancestor, so moving a whole
 * artboard on the infinite canvas is not an edit of its layers. Values are
 * compared as stored: a layout engine that moves layers must write the result
 * through commands, where this check sees it.
 */
import { canonicalStringify, type JsonValue } from '../../json.js';
import { type ExpandedNode, expandNode, resolveTokens } from '../resolve.js';
import { ancestorIds, childIds, parentIndex } from '../tree.js';
import { type DesignDocument, type DesignNode, LOCK_ASPECTS, type LockAspect } from '../types.js';
import { isKnownType } from '../validate.js';
import { ASPECT_FIELDS } from './aspects.js';
import type { LockViolation } from './types.js';

/** Unknown node types are locked in every aspect: we cannot know what an edit would break. */
export function ownLocks(node: DesignNode): LockAspect[] {
  if (!isKnownType(node.type)) return [...LOCK_ASPECTS];
  return LOCK_ASPECTS.filter((aspect) => node.locks?.[aspect] === true);
}

/** Aspects in force on a node, its own and inherited. */
export function effectiveLocks(doc: DesignDocument, id: string): LockAspect[] {
  const parents = parentIndex(doc);
  const found = new Set<LockAspect>();
  for (const at of [id, ...ancestorIds(parents, id)]) {
    const node = doc.nodes[at];
    if (node) for (const aspect of ownLocks(node)) found.add(aspect);
  }
  return LOCK_ASPECTS.filter((aspect) => found.has(aspect));
}

const pick = (node: DesignNode, fields: readonly string[]) =>
  Object.fromEntries(
    fields
      .map((field) => [field, (node as unknown as Record<string, unknown>)[field]] as const)
      .filter(([, value]) => value !== undefined),
  );

function subtree(doc: DesignDocument, root: ExpandedNode, aspect: LockAspect): unknown[] {
  const out: unknown[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const { key, node, children } = stack.pop() as ExpandedNode;
    let value: unknown;
    if (!isKnownType(node.type))
      value = aspect === 'content' ? node : pick(node, ASPECT_FIELDS[aspect]);
    else if (aspect === 'content') {
      const asset =
        (node as { asset?: string; preview?: string }).asset ??
        (node as { preview?: string }).preview;
      value = {
        ...pick(node, ASPECT_FIELDS.content),
        type: node.type,
        // Definition ids are remapped on a copy; what an instance shows is what counts.
        children: children.map((c) => c.key),
        asset: asset === undefined ? undefined : doc.assets?.[asset]?.sha256,
      };
    } else value = resolveTokens(doc, pick(node, ASPECT_FIELDS[aspect]));
    out.push([key, value]);
    stack.push(...children);
  }
  return out;
}

/** What the ancestors contribute to how a locked layer looks. */
function context(
  doc: DesignDocument,
  id: string,
  aspect: LockAspect,
  parents: Map<string, string | null>,
): unknown {
  const chain = ancestorIds(parents, id).map((at) => doc.nodes[at] as DesignNode);
  if (aspect === 'style') return chain.map((n) => pick(n, ['opacity', 'hidden']));
  if (aspect === 'motion') return chain.map((n) => pick(n, ['motion']));
  if (aspect === 'geometry') {
    const parent = chain[0];
    return {
      // Which layers it sits in, so moving a container to another artboard is seen.
      parents: ancestorIds(parents, id),
      // In auto-layout, a sibling order change moves the layer.
      order: parent && 'layout' in parent && parent.layout ? childIds(parent) : null,
      chain: chain.map((n, i) =>
        i === chain.length - 1
          ? pick(n, ['rotation', 'flipX', 'flipY', 'layout'])
          : pick(n, ['x', 'y', 'width', 'height', 'rotation', 'flipX', 'flipY', 'layout']),
      ),
    };
  }
  return null;
}

/** JSON round trip first: `canonicalStringify` expects no `undefined` members. */
const canonical = (value: unknown) =>
  canonicalStringify(JSON.parse(JSON.stringify(value)) as JsonValue);

function fingerprint(
  doc: DesignDocument,
  id: string,
  aspect: LockAspect,
  parents: Map<string, string | null>,
): string | undefined {
  const expanded = expandNode(doc, id);
  if (!expanded) return undefined;
  return canonical([context(doc, id, aspect, parents), subtree(doc, expanded, aspect)]);
}

/** Locked layers of `before` that `after` would change. */
export function lockViolations(before: DesignDocument, after: DesignDocument): LockViolation[] {
  const violations: LockViolation[] = [];
  let parents: Map<string, string | null> | undefined;
  let next: Map<string, string | null> | undefined;
  for (const [id, node] of Object.entries(before.nodes)) {
    const aspects = ownLocks(node);
    if (aspects.length === 0) continue;
    parents ??= parentIndex(before);
    next ??= parentIndex(after);
    for (const aspect of aspects)
      if (fingerprint(before, id, aspect, parents) !== fingerprint(after, id, aspect, next))
        violations.push({ nodeId: id, aspect });
  }
  return violations;
}
