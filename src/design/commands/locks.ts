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
import { canonicalStringify, type JsonValue } from '../../json.js';
import { DEFAULT_FONT_FAMILY } from '../default-font.js';
import { faceKey, familyOf, runFamilies } from '../font-faces.js';
import {
  inheritedBy,
  instanceContext,
  type NestedPatch,
  overridden,
  resolveTokens,
} from '../resolve.js';
import { linkSpans, styleRuns, wholeRuns } from '../run-links.js';
import { type Budget, keepsStyles, STYLE_WORK_LIMIT } from '../style-survival.js';
import { ancestorIds, childIds, nodeOf, parentIndex } from '../tree.js';
import {
  type DesignDocument,
  type DesignNode,
  LOCK_ASPECTS,
  type LockAspect,
  OVERRIDE_FIELDS,
  type TextNode,
  type TextRun,
} from '../types.js';
import { isKnownType, knownFields } from '../validate.js';
import { ASPECT_FIELDS, movingLinks } from './aspects.js';
import type { LockViolation } from './types.js';

/**
 * An unknown node is locked in every aspect, since we cannot know what an edit
 * would break, until a person sets its locks explicitly.
 */
export function ownLocks(node: DesignNode): LockAspect[] {
  if (!isKnownType(node.type) && node.locks === undefined) return [...LOCK_ASPECTS];
  return LOCK_ASPECTS.filter((aspect) => node.locks?.[aspect] === true);
}

/**
 * `doc` without the locks the named libraries set themselves. A library's locks
 * keep its definitions from being edited here, not from its own next release;
 * locks added in this design stay.
 */
export function withoutLibraryLocks(
  doc: DesignDocument,
  libraries: ReadonlySet<string>,
): DesignDocument {
  const set = (doc.libraries ?? []).filter((use) => libraries.has(use.id) && use.locks);
  if (set.length === 0) return doc;
  const nodes = { ...doc.nodes };
  for (const { id, locks } of set.flatMap((use) => use.locks ?? [])) {
    const node = nodeOf(doc, id);
    if (!node?.locks) continue;
    const left = { ...node.locks };
    for (const aspect of LOCK_ASPECTS) if (locks[aspect]) delete left[aspect];
    nodes[id] = { ...node, locks: left };
  }
  return { ...doc, nodes };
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
/**
 * Compared elsewhere: identity, locks, the tree and, by their effect, the
 * overrides. Orphaned overrides, parts and variant names draw nothing.
 */
const STRUCTURE = new Set([
  'id',
  'type',
  'locks',
  'children',
  'overrides',
  'nested',
  'orphaned',
  'part',
  'variant',
]);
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
    // The route itself is content. A moving transition is also motion,
    // including one on an ancestor, just like a motion recipe.
    if (field === 'motion' && node.links?.length) {
      const effects = movingLinks(node);
      if (effects.length) out.links = effects;
    }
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

/** Override keys this version does not apply: kept in the file, so a lock still covers them. */
function unapplied(patch: object): Fields | undefined {
  const rest = Object.entries(patch).filter(([key]) => !OVERRIDE_FIELDS.includes(key));
  return rest.length > 0 ? Object.fromEntries(rest) : undefined;
}

/** One side of a comparison. `ids` turns a value into a number both sides share. */
class View {
  private readonly parents: Map<string, string | null>;
  private readonly covered = new Map<string, number>();
  private readonly outer = new Map<string, number | ''>();
  private readonly stacks: Map<string | null, Set<string>>;
  private readonly flows = new Map<string, number>();
  private fonts: Map<string, string[]> | undefined;
  private readonly stored = new Map<unknown, number>();
  private readonly resolved = new Map<unknown, number | undefined>();
  private readonly served = new Map<unknown, { named: string[]; found: Map<string, number> }>();
  private readonly styled = new Map<TextRun[], Map<string, { runs: TextRun[] | undefined }>>();
  /** What this check may still spend on comparing texts. */
  private readonly work: Budget = { cells: STYLE_WORK_LIMIT };
  /** Each pair of texts is compared once, however many layers show it. */
  private readonly compared = new Map<unknown, unknown>();
  private readonly contents = new Map<unknown, number>();
  private readonly linked = new Map<TextRun[] | undefined, Map<string, number>>();
  private readonly contexts = new Map<
    string,
    { overrides: Record<string, object>; deeper: NestedPatch[] }
  >();
  /** Why a text comparison failed, for the refusal to say. */
  readonly failed = new Set<'text-restyled' | 'text-too-large'>();

  constructor(
    private readonly doc: DesignDocument,
    private readonly peer: DesignDocument,
    private readonly ids: Map<string, number>,
    /** What this side answers for a layer that was restacked; the sides differ. */
    private readonly side: 'was' | 'is',
    shared: Map<string | null, Set<string>>,
  ) {
    this.parents = parentIndex(doc);
    this.stacks = shared;
  }

  /**
   * Layers of `parent` that no longer have the same set of siblings below them,
   * counting only siblings both sides have. Positions 0..k-1 of one order hold
   * the same set as in the other exactly when the furthest of them lands at k-1,
   * so this is exact and linear.
   */
  private restacked(parent: string | null): Set<string> {
    let moved = this.stacks.get(parent);
    if (moved) return moved;
    moved = new Set();
    const list = (doc: DesignDocument) => {
      const holder = parent === null ? undefined : nodeOf(doc, parent);
      return parent === null ? doc.children : holder ? childIds(holder) : [];
    };
    const mine = list(this.doc);
    const theirs = list(this.peer);
    const present = new Set(theirs);
    const common = mine.filter((child) => present.has(child));
    const here = new Set(common);
    const there = new Map(theirs.filter((child) => here.has(child)).map((child, i) => [child, i]));
    let furthest = -1;
    common.forEach((child, i) => {
      if (furthest !== i - 1 || there.get(child) !== i) moved.add(child);
      furthest = Math.max(furthest, there.get(child) as number);
    });
    this.stacks.set(parent, moved);
    return moved;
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

  /**
   * The fields of a layer, one number each. Instances share the values they do
   * not override, so each is serialised once however many of them show it.
   */
  private values(fields: Fields, tokens: boolean): Fields {
    const memo = tokens ? this.resolved : this.stored;
    return Object.fromEntries(
      Object.entries(fields).map(([field, value]) => {
        if (!memo.has(value)) {
          const shown = tokens ? resolveTokens(this.doc, value) : value;
          memo.set(value, shown === undefined ? (undefined as never) : this.intern(shown));
        }
        return [field, memo.get(value)];
      }),
    );
  }

  private digest(asset: unknown): unknown {
    const found = typeof asset === 'string' ? this.doc.assets?.[asset] : undefined;
    return found ? [found.sha256, found.mime] : undefined;
  }

  /** Runs as they show, without their links, computed once per run list and text. */
  private styling(node: DesignNode): { runs: TextRun[] | undefined } {
    const { runs, text } = node as TextNode;
    if (runs === undefined) return { runs };
    let texts = this.styled.get(runs);
    if (!texts) {
      texts = new Map();
      this.styled.set(runs, texts);
    }
    let found = texts.get(text);
    if (!found) {
      found = { runs: styleRuns(wholeRuns(text, runs)) };
      texts.set(text, found);
    }
    return found;
  }

  /**
   * The faces of each family, and whether the design has the bytes of each.
   * A face is one family, style, weight and file, whatever id its asset has;
   * no design provides one twice. Putting back the bytes of a face the other
   * side lacks changes nothing it says, so it does not count, while taking
   * them out does. A copy of the file under another face says nothing here.
   */
  private faces(): Map<string, string[]> {
    if (this.fonts) return this.fonts;
    const facesOf = (doc: DesignDocument) =>
      Object.values(doc.assets ?? {})
        .filter((asset) => asset.mime.startsWith('font/') && asset.family !== undefined)
        .map((asset) => ({
          family: asset.family as string,
          face: faceKey(asset),
          carried: asset.data !== undefined,
        }));
    const lacked = new Set<string>();
    if (this.side === 'is')
      for (const { family, face, carried } of facesOf(this.peer))
        if (!carried) lacked.add(JSON.stringify([family, face]));
    const fonts = new Map<string, string[]>();
    for (const { family, face, carried } of facesOf(this.doc)) {
      const list = fonts.get(family) ?? [];
      list.push(`${face} ${carried && !lacked.has(JSON.stringify([family, face]))}`);
      fonts.set(family, list);
    }
    for (const list of fonts.values()) list.sort();
    this.fonts = fonts;
    return fonts;
  }

  /**
   * Font files that serve a text layer: of the block's family, which is the
   * default when it names none, and of each family a run names. A run list is
   * read once, however many blocks of however many families show it.
   */
  private fontsFor(style: unknown, runs: unknown): number {
    let list = this.served.get(runs);
    if (!list) {
      list = { named: runFamilies(this.doc, runs), found: new Map() };
      this.served.set(runs, list);
    }
    const block = familyOf(this.doc, style) ?? DEFAULT_FONT_FAMILY;
    let found = list.found.get(block);
    if (found === undefined) {
      const families = [...new Set([block, ...list.named])].sort();
      found = this.intern(families.map((family) => this.faces().get(family) ?? []));
      list.found.set(block, found);
    }
    return found;
  }

  /**
   * What applies, in the other document, inside the instances named by `owner`,
   * outermost first and joined by `/`.
   */
  private peerContext(owner: string): { overrides: Record<string, object>; deeper: NestedPatch[] } {
    let found = this.contexts.get(owner);
    if (found) return found;
    const cut = owner.lastIndexOf('/');
    const id = owner.slice(cut + 1);
    const node = owner ? nodeOf(this.peer, id) : undefined;
    const inherited =
      cut < 0 ? [] : (inheritedBy(this.peerContext(owner.slice(0, cut)).deeper).get(id) ?? []);
    found =
      node?.type === 'instance' ? instanceContext(node, inherited) : { overrides: {}, deeper: [] };
    this.contexts.set(owner, found);
    return found;
  }

  /** A layer as the other document shows it, inside the same instance. */
  private peerShown(id: string, owner: string): DesignNode | undefined {
    const source = nodeOf(this.peer, id);
    const patches = this.peerContext(owner).overrides;
    const patch = Object.hasOwn(patches, id) ? patches[id] : undefined;
    return source && patch ? overridden(source, patch) : source;
  }

  /**
   * A text edit moves run offsets. When it restyled nothing, this side answers
   * with the runs as they were; when it did, it differs from the other side even
   * if the stored offsets stayed put.
   */
  private afterEdit(node: DesignNode, owner: string, picked: Fields): void {
    const was = this.peerShown(node.id, owner);
    if (was?.type !== 'text') return;
    const [before, text] = [(was as TextNode).text, (node as TextNode).text];
    if (before === text) return;
    const earlier = this.styling(was).runs;
    const { kept, then } = this.compare(before, earlier, text, this.styling(node).runs);
    if (!kept) picked.restyled = true;
    else if (earlier) picked.runs = then;
    else delete picked.runs;
  }

  /** A number for a value by what it holds, worked out once per object. */
  private content(value: unknown): number {
    let found = this.contents.get(value);
    if (found === undefined) {
      found = this.intern(value ?? null);
      this.contents.set(value, found);
    }
    return found;
  }

  private compare(
    before: string,
    earlier: TextRun[] | undefined,
    text: string,
    later: TextRun[] | undefined,
  ): { kept: boolean; then: TextRun[] } {
    // Nested maps, so that looking a pair up does not copy the texts.
    let pairs = this.compared;
    for (const part of [before, this.content(earlier), text]) {
      let next = pairs.get(part) as Map<unknown, unknown> | undefined;
      if (!next) {
        next = new Map();
        pairs.set(part, next);
      }
      pairs = next;
    }
    const last = this.content(later);
    let found = pairs.get(last) as { kept: boolean; then: TextRun[] } | undefined;
    if (found) return found;
    const then = resolveTokens(this.peer, earlier ?? []) as TextRun[];
    const now = resolveTokens(this.doc, later ?? []) as TextRun[];
    // Reading both texts and their runs is work too, not only lining them up.
    this.work.cells -= before.length + text.length + 16 * (then.length + now.length);
    this.work.exhausted = this.work.cells < 0;
    const kept =
      !this.work.exhausted &&
      keepsStyles({ text: before, runs: then }, { text, runs: now }, this.work);
    if (!kept) this.failed.add(this.work.exhausted ? 'text-too-large' : 'text-restyled');
    found = { kept, then };
    pairs.set(last, found);
    return found;
  }

  /** Which text of a run list links where, as one number. */
  private links({ runs, text }: TextNode): number {
    let texts = this.linked.get(runs);
    if (!texts) {
      texts = new Map();
      this.linked.set(runs, texts);
    }
    let found = texts.get(text);
    if (found === undefined) {
      found = this.intern(linkSpans(wholeRuns(text, runs ?? [])));
      texts.set(text, found);
    }
    return found;
  }

  private own(node: DesignNode, aspect: LockAspect, owner = ''): unknown {
    if (!isKnownType(node.type)) {
      const { locks: _locks, children: _children, ...rest } = record(node);
      return [this.values(rest, false), this.values(rest, true)];
    }
    const picked: Fields = { ...extras(node), ...pick(node, ASPECT_FIELDS[aspect]) };
    // Runs hold styling and links: a style lock covers the first, a content lock the second.
    const styled = aspect === 'style' && node.type === 'text' ? this.styling(node) : undefined;
    if (styled?.runs !== undefined) picked.runs = styled.runs;
    else if (styled !== undefined) delete picked.runs;
    if (styled !== undefined && this.side === 'is') this.afterEdit(node, owner, picked);
    const fields = this.values(picked, true);
    if (aspect === 'content')
      return [
        fields,
        this.digest(record(node).asset),
        this.digest(record(node).preview),
        node.type === 'text' ? this.links(node as TextNode) : undefined,
      ];
    if (styled !== undefined) return [fields, this.fontsFor(record(node).textStyle, picked.runs)];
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
    deeper: Map<string, NestedPatch[]> = new Map(),
  ): number {
    const key = `${aspect}|${owner}|${id}`;
    const done = this.covered.get(key);
    if (done !== undefined) return done;
    const source = nodeOf(this.doc, id) as DesignNode;
    const patch = Object.hasOwn(overrides, id) ? overrides[id] : undefined;
    const node = patch ? overridden(source, patch) : source;
    let holder = node;
    let inner = { overrides, owner, deeper };
    let shown: unknown;
    if (node.type === 'instance') {
      holder = nodeOf(this.doc, node.component as string) as DesignNode;
      const next = instanceContext(node, deeper.get(id));
      // Named when either document overrides something inside it.
      const other = nodeOf(this.peer, id);
      const theirs =
        other?.type === 'instance'
          ? instanceContext(other, inheritedBy(this.peerContext(owner).deeper).get(id))
          : { overrides: {}, deeper: [] };
      const any = [next, theirs].some(
        (side) => Object.keys(side.overrides).length > 0 || side.deeper.length > 0,
      );
      const chain = owner ? `${owner}/${id}` : id;
      inner = {
        overrides: next.overrides,
        owner: any ? chain : '',
        deeper: inheritedBy(next.deeper),
      };
      shown = this.definition(holder, aspect);
    }
    const children = childIds(holder);
    const result = this.intern([
      id,
      node.type,
      this.own(node, aspect, owner),
      patch && unapplied(patch),
      shown,
      children.map((child) =>
        this.subtree(child, aspect, inner.overrides, inner.owner, inner.deeper),
      ),
      // Showing or hiding a child in auto-layout moves its siblings.
      aspect === 'geometry' && record(holder).layout
        ? children.map((child) => {
            const layer = nodeOf(this.doc, child) as DesignNode;
            const shownAs = Object.hasOwn(inner.overrides, child) ? inner.overrides[child] : {};
            return overridden(layer, shownAs as object).hidden === true;
          })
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
    return this.restacked(parent).has(id) ? this.side : 'kept';
  }

  /** What the ancestors, from `parent` up, contribute to a layer inside them. */
  private context(parent: string, aspect: LockAspect): number | '' {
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
    const rest = above === null ? '' : this.context(above, aspect);
    const empty = Object.keys(level).length === 0;
    let result: number | '';
    // Only geometry cares which layers it is inside; the rest care what they do.
    if (aspect === 'geometry')
      result = this.intern([parent, level, above === null ? null : this.slot(parent, above), rest]);
    // A plain wrapper says nothing: the same as sitting at the top level.
    else if (empty) result = rest;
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
 * Whether nothing a layer's fingerprint reads differs between two documents:
 * the same node objects under it and above it, the same sibling order and, in
 * auto-layout, the same siblings. Commands keep untouched entries as the same
 * objects, so this spares most locked layers. Anything it cannot show to be the
 * same is fingerprinted.
 */
function untouched(before: DesignDocument, after: DesignDocument): (id: string) => boolean {
  if (
    before.tokens !== after.tokens ||
    before.assets !== after.assets ||
    before.mode !== after.mode
  )
    return () => false;
  const parents = parentIndex(before);
  const same = (id: string) => nodeOf(before, id) === nodeOf(after, id);
  const memo = <K>(test: (key: K) => boolean) => {
    const found = new Map<K, boolean>();
    return (key: K): boolean => {
      let value = found.get(key);
      if (value === undefined) {
        value = test(key);
        found.set(key, value);
      }
      return value;
    };
  };
  const inside: (id: string) => boolean = memo((id: string) => {
    if (!same(id)) return false;
    const node = nodeOf(before, id) as DesignNode;
    if (node.type === 'instance' && !inside(node.component as string)) return false;
    return childIds(node).every(inside);
  });
  const topLevel =
    before.children.length === after.children.length &&
    before.children.every((id, i) => after.children[i] === id);
  const flow = memo((parent: string) => childIds(nodeOf(before, parent) as DesignNode).every(same));
  const above: (parent: string | null) => boolean = memo((parent: string | null) => {
    if (parent === null) return topLevel;
    // The same parent object lists the same children in the same order.
    if (!same(parent)) return false;
    if (record(nodeOf(before, parent) as DesignNode).layout && !flow(parent)) return false;
    return above(parents.get(parent) ?? null);
  });
  return (id) => inside(id) && above(parents.get(id) ?? null);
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
  const stacks = new Map<string | null, Set<string>>();
  let skip: ((id: string) => boolean) | undefined;
  let was: View | undefined;
  let is: View | undefined;
  for (const [id, node] of Object.entries(before.nodes)) {
    const aspects = ownLocks(node);
    if (aspects.length === 0) continue;
    skip ??= untouched(before, after);
    if (skip(id)) continue;
    was ??= new View(before, after, ids, 'was', stacks);
    is ??= new View(after, before, ids, 'is', stacks);
    const gone = nodeOf(after, id) === undefined;
    if (gone && options.mayDeleteUnknown && !isKnownType(node.type) && node.locks === undefined)
      continue;
    for (const aspect of aspects)
      if (gone || was.fingerprint(id, aspect) !== is.fingerprint(id, aspect))
        violations.push({ nodeId: id, aspect });
  }
  // A text is compared once for all the layers that show it, so the reason is
  // the check's, not one layer's.
  const reason = is?.failed.has('text-too-large') ? 'text-too-large' : [...(is?.failed ?? [])][0];
  if (reason)
    for (const violation of violations) if (violation.aspect === 'style') violation.reason = reason;
  return violations;
}
