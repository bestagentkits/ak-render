/**
 * The batch an edit is building, with the design it would give. An edit writes
 * into the draft, resolves it to see what is now shown, and corrects itself.
 * The draft ignores locks so that their effect can be measured; `finish` then
 * refuses a batch that moves or resizes a geometry-locked layer.
 */
import { applyCommands } from '../../design/commands/apply.js';
import { effectiveLocks, ownLocks } from '../../design/commands/locks.js';
import type { Command } from '../../design/commands/types.js';
import { DESIGN_LIMITS } from '../../design/limits.js';
import { nodeOf, parentIndex, subtreeIds } from '../../design/tree.js';
import type { DesignDocument, DesignNode } from '../../design/types.js';
import { invert, multiply } from '../geometry/index.js';
import { holdsGeometryLock, layoutMatches, lockedLayers, refusedBySets } from './locks.js';
import { resolveLayout, sourceOf } from './resolve.js';
import type {
  LayoutCode,
  LayoutDiagnostic,
  MeasureText,
  ResolvedLayout,
  ResolvedNode,
} from './types.js';

export type EditResult =
  /** `diagnostics` here are warnings about what the edit had to give up. */
  | { ok: true; commands: Command[]; diagnostics: LayoutDiagnostic[] }
  | { ok: false; diagnostics: LayoutDiagnostic[] };

export const refuse = (code: LayoutCode, nodeId: string, message: string): EditResult => ({
  ok: false,
  diagnostics: [{ code, severity: 'error', nodeId, message }],
});

/** A shown box differing by less than this counts as the same. */
export const SAME = 0.01;

/** The layer to edit, or why it cannot be. Layers drawn by an instance belong to its definition. */
export function editable(doc: DesignDocument, id: string): DesignNode | EditResult {
  const node = nodeOf(doc, id);
  if (!node) return refuse('LAYOUT_TARGET', id, 'no such layer in this design');
  if (effectiveLocks(doc, id).includes('geometry'))
    return refuse('LAYOUT_LOCKED', id, 'the geometry of this layer is locked');
  return node;
}

export const isRefusal = (value: DesignNode | EditResult): value is EditResult => 'ok' in value;
export const unchanged = (): EditResult => ({ ok: true, commands: [], diagnostics: [] });

type Props = Record<string, unknown>;

/** Only the layers whose layout can depend on `id`: its tree, or all of them for a component. */
function affectedRoots(doc: DesignDocument, id: string): string[] {
  const parents = parentIndex(doc);
  let at = id;
  for (let depth = 0; depth <= DESIGN_LIMITS.treeDepth; depth += 1) {
    if (nodeOf(doc, at)?.type === 'component') return doc.children;
    const up = parents.get(at);
    if (up === undefined || up === null) return [at];
    at = up;
  }
  return doc.children;
}

function unlocked(doc: DesignDocument): DesignDocument {
  const nodes: Record<string, DesignNode> = {};
  for (const [key, node] of Object.entries(doc.nodes)) {
    // An empty record also opens a layer of an unknown type, which is locked by default.
    nodes[key] = ownLocks(node).length > 0 ? { ...node, locks: {} } : node;
  }
  return { ...doc, nodes };
}

/**
 * Whether `layout` may be read as the layout of `doc` under `roots`. A layout of
 * an earlier design is compared only in the tree that holds `id`, so it says
 * nothing about other top-level layers: their locks may since have changed.
 */
function standsFor(
  layout: ResolvedLayout,
  doc: DesignDocument,
  id: string,
  roots: readonly string[],
): boolean {
  if (sourceOf(layout) === doc) return true;
  return roots.length === 1 && layoutMatches(doc, layout, id);
}

export class Draft {
  readonly roots: string[];
  private shown: ResolvedLayout | undefined;
  readonly warnings: LayoutDiagnostic[] = [];
  private readonly sets = new Map<string, Props>();
  private readonly other: Command[] = [];
  private trial: DesignDocument;
  private current: ResolvedLayout | undefined;

  private readonly given: ResolvedLayout | undefined;

  /**
   * `layout` is one the caller already has, the start of a gesture. It is read
   * instead of resolving again only where it is known to be of `doc`.
   */
  constructor(
    readonly doc: DesignDocument,
    readonly id: string,
    private readonly measure: MeasureText,
    layout?: ResolvedLayout,
  ) {
    this.roots = affectedRoots(doc, id);
    this.trial = unlocked(doc);
    this.given = layout && standsFor(layout, doc, id, this.roots) ? layout : undefined;
  }

  /** The layout before the edit. */
  get before(): ResolvedLayout {
    this.shown ??= this.given ?? this.resolve(this.doc);
    return this.shown;
  }

  private resolve(doc: DesignDocument): ResolvedLayout {
    return resolveLayout({ ...doc, children: this.roots }, this.measure);
  }

  node(id: string): DesignNode {
    return nodeOf(this.trial, id) as DesignNode;
  }

  /** The layout of the draft as it stands. */
  layout(): ResolvedLayout {
    this.current ??=
      this.sets.size === 0 && this.other.length === 0 ? this.before : this.resolve(this.trial);
    return this.current;
  }

  /**
   * Change fields of one layer as a `set` command would: `null` removes one.
   * The draft is not validated here; applying the finished batch does that.
   */
  set(id: string, props: Props): void {
    if (Object.keys(props).length === 0) return;
    const node: Props = { ...(this.node(id) as unknown as Props) };
    for (const [key, value] of Object.entries(props))
      if (value === null) delete node[key];
      else node[key] = value;
    this.trial.nodes[id] = node as unknown as DesignNode;
    this.current = undefined;
    this.sets.set(id, { ...this.sets.get(id), ...props });
  }

  warn(
    nodeId: string,
    message: string,
    more: Pick<LayoutDiagnostic, 'axis' | 'applied'> = {},
  ): void {
    this.warnings.push({
      code: 'LAYOUT_IGNORED',
      severity: 'warning',
      nodeId,
      message,
      ...more,
    });
  }

  /** The first geometry-locked layer, other than the target, that is shown elsewhere. */
  private disturbed(): string | undefined {
    const after = this.layout();
    // Position inside the top-level layer: moving a whole artboard edits nothing in it.
    const place = (layout: ResolvedLayout, node: ResolvedNode) => {
      let root = node;
      while (root.parent !== null) root = layout.nodes.get(root.parent) as ResolvedNode;
      const inverse = root === node ? undefined : invert(root.matrix);
      return [...(inverse ? multiply(inverse, node.matrix) : node.matrix), node.width, node.height];
    };
    for (const was of lockedLayers(this.before, this.roots)) {
      const { key } = was;
      if (key === this.id) continue;
      const is = after.nodes.get(key);
      if (!is || (was.hidden && is.hidden)) continue;
      const then = place(this.before, was);
      if (place(after, is).some((v, i) => Math.abs(v - (then[i] as number)) >= SAME)) return key;
    }
    return undefined;
  }

  /**
   * Whether no geometry-locked layer can feel the batch: none is near the layer,
   * or the layer is outside the flow before and after, so that nothing but what
   * it holds depends on it, and nothing in it is locked.
   */
  private beyondReach(): boolean {
    if (!this.roots.some((root) => holdsGeometryLock(this.doc, root))) return true;
    // A layer of a component is shown wherever it has an instance.
    if (this.roots.length !== 1 || holdsGeometryLock(this.doc, this.id)) return false;
    if (this.other.length > 0) return false;
    const node = nodeOf(this.doc, this.id);
    const now = this.node(this.id);
    if (node?.layoutItem?.absolute !== true || now.layoutItem?.absolute !== true) return false;
    const inside = new Set(subtreeIds(this.doc, this.id));
    return [...this.sets.keys()].every((id) => inside.has(id));
  }

  /** A batch that is not made of `set` commands, held to the same lock check. */
  verify(command: Command): EditResult {
    const applied = applyCommands(this.trial, [command]);
    if (!applied.ok) return refuse('LAYOUT_TARGET', this.id, applied.message);
    this.trial = applied.document;
    this.current = undefined;
    this.other.push(command);
    return this.finish();
  }

  finish(): EditResult {
    const commands: Command[] = [
      ...[...this.sets].map(([id, props]): Command => ({ type: 'set', id, props })),
      ...this.other,
    ];
    const done: EditResult = { ok: true, commands, diagnostics: this.warnings };
    if (commands.length === 0 || this.beyondReach()) return done;
    const moved = this.disturbed();
    if (moved !== undefined)
      return refuse(
        'LAYOUT_LOCKED',
        moved,
        `this would move or resize "${moved}", whose geometry is locked`,
      );
    // Locks also cover stored values, such as the sizes that place a sibling.
    let locked: string | undefined;
    if (this.other.length === 0) locked = refusedBySets(this.doc, this.sets);
    else {
      const checked = applyCommands(this.doc, commands);
      if (!checked.ok && checked.code !== 'LOCKED')
        return refuse('LAYOUT_TARGET', this.id, checked.message);
      locked = checked.ok ? undefined : checked.locked?.[0]?.nodeId;
    }
    if (locked === undefined) return done;
    return refuse(
      'LAYOUT_LOCKED',
      locked,
      `the lock on "${locked}" does not allow the values this would change`,
    );
  }
}

/** Refusal for a layout that is not of this design, or `undefined` when it is. */
export function stale(
  doc: DesignDocument,
  layout: ResolvedLayout,
  id: string,
): EditResult | undefined {
  if (layoutMatches(doc, layout, id)) return undefined;
  return refuse(
    'LAYOUT_TARGET',
    id,
    sourceOf(layout)
      ? 'the layout is older than the design; resolve it again'
      : 'this layout is a copy; pass the object resolveLayout returned, not a clone or a spread of it',
  );
}
