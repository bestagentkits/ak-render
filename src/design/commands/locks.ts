/**
 * Lock enforcement by effect, not by command. A lock covers its node and every
 * descendant, so what is compared is one fingerprint, before and after a batch,
 * of everything in the document that decides how those layers look or where
 * they sit:
 *
 * - their own fields, instance overrides included, with tokens resolved;
 * - for instances, the definition's root and layers;
 * - referenced assets, and font assets named by the families text uses;
 * - ancestors: transform, size, layout, clip, opacity, hidden and motion;
 * - order among siblings at every level, and in auto-layout the sizes of the
 *   siblings that place a layer;
 * - fields this version does not know.
 *
 * Geometry is measured inside the top-level ancestor, so moving a whole
 * artboard on the infinite canvas is not an edit of its layers. Values are
 * compared as stored: a layout engine that moves layers must write the result
 * through commands, where this check sees it.
 */
import { stableHash } from '../../hash.js';
import { canonicalStringify, type JsonValue } from '../../json.js';
import { overridden, resolveTokens } from '../resolve.js';
import { ancestorIds, childIds, nodeOf, parentIndex } from '../tree.js';
import { type DesignDocument, type DesignNode, LOCK_ASPECTS, type LockAspect } from '../types.js';
import { isKnownType, knownFields } from '../validate.js';
import { ASPECT_FIELDS } from './aspects.js';
import type { LockViolation } from './types.js';

/**
 * An unknown node is locked in every aspect, since we cannot know what an edit
 * would break, until a person sets its locks explicitly.
 */
export function ownLocks(node: DesignNode): LockAspect[] {
  if (!isKnownType(node.type) && node.locks === undefined) return [...LOCK_ASPECTS];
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

/** Nodes whose own locks differ: removed, added, weakened or strengthened. */
export function lockChanges(before: DesignDocument, after: DesignDocument): string[] {
  const changed: string[] = [];
  for (const id of new Set([...Object.keys(before.nodes), ...Object.keys(after.nodes)])) {
    const a = nodeOf(before, id);
    const b = nodeOf(after, id);
    if (a === b) continue;
    if ((a ? ownLocks(a).join() : '') !== (b ? ownLocks(b).join() : '')) changed.push(id);
  }
  return changed;
}

const ALL_ASPECT_FIELDS = new Set(Object.values(ASPECT_FIELDS).flat());
/** Compared elsewhere: identity, locks and the tree. */
const STRUCTURE = new Set(['id', 'type', 'locks', 'children', 'overrides']);
const DEFAULTS: Record<string, unknown> = {
  opacity: 1,
  rotation: 0,
  flipX: false,
  flipY: false,
  hidden: false,
  clip: false,
};

type Fields = Record<string, unknown>;
const record = (node: DesignNode) => node as unknown as Fields;

/** The named fields that are set to something other than their default. */
function pick(node: DesignNode, fields: Iterable<string>): Fields {
  const out: Fields = {};
  for (const field of fields) {
    const value = record(node)[field];
    if (value === undefined || value === DEFAULTS[field]) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    out[field] = value;
  }
  return out;
}

/** Fields no aspect names, such as those of a newer minor revision. */
function extras(node: DesignNode): Fields {
  const known = isKnownType(node.type) ? knownFields(node.type) : undefined;
  return pick(
    node,
    Object.keys(node).filter(
      (key) => !STRUCTURE.has(key) && !(known?.has(key) && ALL_ASPECT_FIELDS.has(key)),
    ),
  );
}

/** One side of a comparison. `ids` turns a value into a number both sides share. */
class View {
  private readonly parents: Map<string, string | null>;
  private readonly covered = new Map<string, number>();
  private readonly outer = new Map<string, number>();
  private readonly stacks = new Map<string | null, Map<string, string>>();
  private readonly flows = new Map<string, number>();
  private fonts: Map<string, string[]> | undefined;

  constructor(
    private readonly doc: DesignDocument,
    private readonly peer: DesignDocument,
    private readonly ids: Map<string, number>,
  ) {
    this.parents = parentIndex(doc);
  }

  private intern(value: unknown): number {
    // A JSON round trip first: `canonicalStringify` expects no `undefined` members.
    const text = canonicalStringify(JSON.parse(JSON.stringify(value)) as JsonValue);
    let id = this.ids.get(text);
    if (id === undefined) {
      id = this.ids.size;
      this.ids.set(text, id);
    }
    return id;
  }

  private digest(asset: unknown): unknown {
    const found = typeof asset === 'string' ? this.doc.assets?.[asset] : undefined;
    return found ? [found.sha256, found.mime] : undefined;
  }

  /** Font files that serve the families a text layer asks for. */
  private fontsFor(node: DesignNode): string[] {
    if (node.type !== 'text') return [];
    if (!this.fonts) {
      this.fonts = new Map();
      for (const asset of Object.values(this.doc.assets ?? {}))
        if (asset.mime.startsWith('font/') && asset.name !== undefined)
          this.fonts.set(asset.name, [...(this.fonts.get(asset.name) ?? []), asset.sha256].sort());
    }
    const styles = [node.textStyle, ...((node.runs as Array<{ textStyle: object }>) ?? [])];
    const families = resolveTokens(
      this.doc,
      styles.map((s) => {
        const entry = s as { textStyle?: { fontFamily?: unknown }; fontFamily?: unknown };
        return (entry?.textStyle ?? entry)?.fontFamily;
      }),
    ) as Array<string | undefined>;
    return families.flatMap((family) => this.fonts?.get(family ?? '') ?? []);
  }

  private own(node: DesignNode, aspect: LockAspect): unknown {
    if (!isKnownType(node.type)) {
      const { locks: _locks, children: _children, ...rest } = record(node);
      return [rest, resolveTokens(this.doc, rest)];
    }
    const fields = resolveTokens(this.doc, {
      ...extras(node),
      ...pick(node, ASPECT_FIELDS[aspect]),
    });
    if (aspect === 'content')
      return [fields, this.digest(record(node).asset), this.digest(record(node).preview)];
    if (aspect === 'style') return [fields, this.fontsFor(node)];
    return fields;
  }

  /** What an instance takes from the root of its definition. */
  private definition(node: DesignNode, aspect: LockAspect): unknown {
    const { x: _x, y: _y, name: _name, ...shown } = record(node);
    return this.own(shown as unknown as DesignNode, aspect);
  }

  /** A layer and all it shows, as one number. */
  subtree(
    id: string,
    aspect: LockAspect,
    overrides: Record<string, object> = {},
    owner = '',
  ): number {
    const key = `${aspect}|${owner}|${id}`;
    const done = this.covered.get(key);
    if (done !== undefined) return done;
    const source = nodeOf(this.doc, id) as DesignNode;
    const patch = Object.hasOwn(overrides, id) ? overrides[id] : undefined;
    const node = patch ? overridden(source, patch) : source;
    let holder = node;
    let inner = { overrides, owner };
    let shown: unknown;
    if (node.type === 'instance') {
      holder = nodeOf(this.doc, node.component as string) as DesignNode;
      const next = (node.overrides ?? {}) as Record<string, object>;
      inner = { overrides: next, owner: Object.keys(next).length > 0 ? id : '' };
      shown = this.definition(holder, aspect);
    }
    const children = childIds(holder);
    const result = this.intern([
      id,
      node.type,
      this.own(node, aspect),
      shown,
      children.map((child) => this.subtree(child, aspect, inner.overrides, inner.owner)),
      // Showing or hiding a child in auto-layout moves its siblings.
      aspect === 'geometry' && record(holder).layout
        ? children.map((child) => nodeOf(this.doc, child)?.hidden === true)
        : undefined,
    ]);
    this.covered.set(key, result);
    return result;
  }

  /** Where a layer sits among its siblings. */
  private slot(id: string, parent: string | null): number | string {
    const holder = parent === null ? undefined : nodeOf(this.doc, parent);
    const item = nodeOf(this.doc, id)?.layoutItem;
    if (holder && record(holder).layout && !item?.absolute) {
      let flow = this.flows.get(parent as string);
      if (flow === undefined) {
        // Every in-flow sibling, in order: any of them can push this layer.
        flow = this.intern(
          childIds(holder)
            .map((child) => nodeOf(this.doc, child) as DesignNode)
            .filter((child) => !child.layoutItem?.absolute)
            .map((child) => [
              child.id,
              pick(child, ['width', 'height', 'rotation', 'layoutItem', 'hidden']),
            ]),
        );
        this.flows.set(parent as string, flow);
      }
      return flow;
    }
    let stack = this.stacks.get(parent);
    if (!stack) {
      stack = new Map();
      const other = parent === null ? undefined : nodeOf(this.peer, parent);
      const theirs = new Set(parent === null ? this.peer.children : other ? childIds(other) : []);
      // What is below a layer, among siblings both sides have. An order-free sum
      // keeps this linear however many siblings are locked.
      let count = 0;
      let high = 0;
      let low = 0;
      for (const child of holder ? childIds(holder) : this.doc.children) {
        if (!theirs.has(child)) continue;
        stack.set(child, `${count}:${high}:${low}`);
        const hash = stableHash(child);
        count += 1;
        high = (high + Number.parseInt(hash.slice(0, 7), 36)) % 4294967296;
        low = (low + Number.parseInt(hash.slice(7), 36)) % 4294967296;
      }
      this.stacks.set(parent, stack);
    }
    return stack.get(id) ?? 'new';
  }

  /** What the ancestors, from `parent` up, contribute to a layer inside them. */
  private context(parent: string, aspect: LockAspect): number {
    const key = `${aspect}|${parent}`;
    const done = this.outer.get(key);
    if (done !== undefined) return done;
    const node = nodeOf(this.doc, parent) as DesignNode;
    const above = this.parents.get(parent) ?? null;
    const layout = record(node).layout !== undefined;
    const clip = record(node).clip === true ? pick(node, ['width', 'height', 'radius']) : undefined;
    let fields: string[] = [];
    if (aspect === 'style') fields = ['opacity', 'hidden'];
    if (aspect === 'motion') fields = ['motion'];
    if (aspect === 'geometry') {
      fields = ['rotation', 'flipX', 'flipY', 'layout'];
      // A top-level layer may be moved and restacked on the canvas freely.
      if (above !== null) fields.push('x', 'y', 'constraints', 'layoutItem');
      if (above !== null || layout) fields.push('width', 'height');
    }
    const level = resolveTokens(this.doc, {
      ...extras(node),
      ...pick(node, fields),
      ...(clip && (aspect === 'style' || aspect === 'geometry') ? { clipBox: clip } : {}),
    });
    const rest = above === null ? undefined : this.context(above, aspect);
    const empty = Object.keys(level).length === 0;
    let result: number;
    // Only geometry cares which layers it is inside; the rest care what they do.
    if (aspect === 'geometry')
      result = this.intern([parent, level, above === null ? null : this.slot(parent, above), rest]);
    else if (empty) result = rest ?? this.intern([]);
    else result = this.intern([level, rest]);
    this.outer.set(key, result);
    return result;
  }

  fingerprint(id: string, aspect: LockAspect): string {
    const parent = this.parents.get(id) ?? null;
    return [
      parent === null ? '' : this.context(parent, aspect),
      aspect === 'geometry' ? this.slot(id, parent) : '',
      this.subtree(id, aspect),
    ].join('/');
  }
}

/**
 * Locked layers of `before` that `after` would change. With
 * `mayDeleteUnknown`, removing a preserved unknown node is not a violation: a
 * person who may change locks can always delete one.
 */
export function lockViolations(
  before: DesignDocument,
  after: DesignDocument,
  options: { mayDeleteUnknown?: boolean } = {},
): LockViolation[] {
  const violations: LockViolation[] = [];
  const ids = new Map<string, number>();
  let was: View | undefined;
  let is: View | undefined;
  for (const [id, node] of Object.entries(before.nodes)) {
    const aspects = ownLocks(node);
    if (aspects.length === 0) continue;
    was ??= new View(before, after, ids);
    is ??= new View(after, before, ids);
    const gone = nodeOf(after, id) === undefined;
    if (gone && options.mayDeleteUnknown && !isKnownType(node.type) && node.locks === undefined)
      continue;
    for (const aspect of aspects)
      if (gone || was.fingerprint(id, aspect) !== is.fingerprint(id, aspect))
        violations.push({ nodeId: id, aspect });
  }
  return violations;
}
