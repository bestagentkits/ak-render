/**
 * What a whole batch of commands comes to, judged apart from how it was
 * written: the fields of a layer that was removed and made again, and the
 * layers outside the grant that look, sit or are covered differently.
 */
import { applyChanges } from '../../design/commands/apply.js';
import type { Change } from '../../design/commands/types.js';
import { parentIndex, subtreeIds } from '../../design/tree.js';
import type { DesignDocument } from '../../design/types.js';
import { canonicalStringify, type JsonValue } from '../../json.js';
import { overlap, paintedExtents, type Rect, within } from '../render/painted.js';
import { type ResolvedScene, resolveScene, type SceneItem } from '../render/resolved.js';
import { createFontRegistry, documentFonts } from '../text/fonts.js';
import { nodeDecompressors } from '../text/node-fonts.js';
import { layerPaint } from '../vector/paint.js';
import { clip } from './answers.js';
import {
  classOfField,
  type EditClass,
  type Grant,
  type Judged,
  type Rejection,
  runClasses,
  scopeOf,
} from './grants.js';
import { CANVAS_AGENT_LIMITS } from './limits.js';

/** The design as it is drawn: the layout, the text set and tokens filled in. */
export function sceneOf(document: DesignDocument): ResolvedScene {
  const fonts = createFontRegistry(documentFonts(document, nodeDecompressors).faces);
  return resolveScene(document, fonts);
}

/** Scene items in paint order, back to front, without the hidden ones. */
export function paintOrder(scene: ResolvedScene): SceneItem[] {
  const out: SceneItem[] = [];
  const stack = [...scene.roots].reverse();
  while (stack.length > 0) {
    const item = scene.items.get(stack.pop() as string);
    if (!item || item.shown.hidden) continue;
    out.push(item);
    for (let at = item.shown.children.length - 1; at >= 0; at -= 1)
      stack.push(item.shown.children[at] as string);
  }
  return out;
}

const same = (a: unknown, b: unknown) =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    canonicalStringify(a as JsonValue) === canonicalStringify(b as JsonValue));

const collect = (into: Rejection[], rejection: Rejection) => {
  if (into.length < CANVAS_AGENT_LIMITS.rejections) into.push(rejection);
};

const childList = (document: DesignDocument, parent: string | null): string[] =>
  parent === null
    ? document.children
    : ((document.nodes[parent] as { children?: string[] } | undefined)?.children ?? []);

/**
 * A layer that was removed and made again under the same id is an edit of that
 * layer: every field that differs, and a new place, needs its class.
 */
export function checkReplaced(
  before: DesignDocument,
  after: DesignDocument,
  grant: Grant,
  made: ReadonlySet<string>,
): Rejection[] {
  const rejected: Rejection[] = [];
  const was = parentIndex(before);
  const now = parentIndex(after);
  for (const id of made) {
    if (!Object.hasOwn(before.nodes, id) || !Object.hasOwn(after.nodes, id)) continue;
    const a = before.nodes[id] as unknown as Record<string, unknown>;
    const b = after.nodes[id] as unknown as Record<string, unknown>;
    const needed = new Set<EditClass | undefined>();
    for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (field === 'id' || field === 'children' || field === 'locks') continue;
      if (same(a[field], b[field])) continue;
      if (field === 'runs') for (const used of runClasses(a.runs, b.runs)) needed.add(used);
      else needed.add(field === 'type' ? 'content' : classOfField(field));
    }
    const parent = was.get(id) ?? null;
    if ((now.get(id) ?? null) !== parent) needed.add('geometry');
    else {
      const old = childList(before, parent);
      const next = childList(after, parent);
      const at = [old.indexOf(id), next.indexOf(id)] as const;
      const restacked = old.some((other) => {
        const moved = next.indexOf(other);
        return other !== id && moved >= 0 && old.indexOf(other) < at[0] !== moved < at[1];
      });
      if (restacked) needed.add('geometry');
    }
    if (needed.has(undefined))
      collect(rejected, {
        objectId: clip(id),
        reason: 'not-allowed',
        message: 'making it again changes a field an agent may not set',
      });
    const missing = [...needed].filter(
      (name): name is EditClass => name !== undefined && !grant.classes.includes(name),
    );
    if (missing.length > 0)
      collect(rejected, {
        objectId: clip(id),
        reason: 'class',
        message: `making it again changes its ${missing.join(' and ')}, which the grant does not allow`,
      });
  }
  return rejected;
}

/** Everything that decides how a resolved layer looks and where it sits. */
function looks(scene: ResolvedScene, key: string): string {
  const item = scene.items.get(key);
  if (item === undefined) return '';
  const { x, y, width, height, matrix } = item.shown;
  const { children: _, ...node } = item.node as unknown as Record<string, unknown>;
  return canonicalStringify(
    JSON.parse(JSON.stringify({ x, y, width, height, matrix, node })) as JsonValue,
  );
}

/** `before` with only what the batch did to the granted components and tokens. */
function sharedOnly(
  before: DesignDocument,
  after: DesignDocument,
  changes: readonly Change[],
  grant: Grant,
): DesignDocument {
  const nodes = new Set<string>();
  const tokens = new Set<string>();
  for (const entry of grant.sharedDefinitions) {
    if (entry.startsWith('token:')) tokens.add(entry.slice(6));
    else
      for (const document of [before, after])
        if (Object.hasOwn(document.nodes, entry))
          for (const id of subtreeIds(document, entry)) nodes.add(id);
  }
  return applyChanges(
    before,
    changes.filter((change) =>
      change.section === 'nodes'
        ? nodes.has(change.key)
        : change.section === 'tokens' && tokens.has(change.key),
    ),
    'after',
  );
}

export interface Effects {
  rejected: Rejection[];
  /** Layers outside the grant that a granted component or token changed. */
  also: string[];
}

/**
 * Layers outside the grant that look or sit differently afterwards, such as a
 * sibling that auto layout moves or a parent that grows with its content. One
 * is excused only when the batch's changes to the granted shared definitions,
 * applied alone, give it exactly the same result.
 */
export function checkShifts(
  before: DesignDocument,
  after: DesignDocument,
  changes: readonly Change[],
  grant: Grant,
  scenes: { was: ResolvedScene; now: ResolvedScene },
): Effects {
  const { was, now } = scenes;
  const scope = scopeOf(before, grant);
  let alone: ResolvedScene | undefined;
  const rejected: Rejection[] = [];
  const also: string[] = [];
  for (const key of new Set([...was.items.keys(), ...now.items.keys()])) {
    const owner = key.split('/')[0] as string;
    // A layer the commands made, which was judged when they were.
    if (!Object.hasOwn(before.nodes, owner) || scope.covers(owner)) continue;
    const result = looks(now, key);
    if (looks(was, key) === result) continue;
    if (grant.sharedDefinitions.length > 0)
      alone ??= sceneOf(sharedOnly(before, after, changes, grant));
    if (alone && looks(alone, key) === result) also.push(clip(key));
    else
      collect(rejected, {
        objectId: clip(key),
        reason: 'indirect',
        message: 'this layer is outside the grant and the change would alter or move it',
      });
  }
  return { rejected, also: also.slice(0, CANVAS_AGENT_LIMITS.rejections) };
}

const CONTAINERS = new Set(['artboard', 'frame', 'component', 'instance', 'group']);

/** Whether a layer puts paint of its own on the canvas. */
function paints(document: DesignDocument, item: SceneItem): boolean {
  if (item.node.opacity === 0) return false;
  if (item.node.type === 'group') return false;
  if (!CONTAINERS.has(item.node.type)) return true;
  const paint = layerPaint(document, item.node);
  return paint.fills.length > 0 || paint.strokes.length > 0;
}

const meets = (a: Rect | undefined, b: Rect): a is Rect => {
  if (!a) return false;
  const shared = overlap(a, b);
  return shared.width > 0.5 && shared.height > 0.5;
};

/**
 * A granted or new layer that newly lies over a layer outside the grant painted
 * below it, which hides it in part, whether it grew, moved, gained paint or was
 * restacked. Lying over what its source, itself before, or a granted layer
 * around it already covered is not new.
 */
export function checkCovers(
  before: DesignDocument,
  grant: Grant,
  judged: Pick<Judged, 'made' | 'sources'>,
  { was, now }: { was: ResolvedScene; now: ResolvedScene },
): Rejection[] {
  const scope = scopeOf(before, grant);
  const extents = new Map<ResolvedScene, Map<string, Rect>>();
  const extent = (scene: ResolvedScene, key: string): Rect | undefined => {
    let found = extents.get(scene);
    if (!found) {
      found = new Map();
      for (const root of scene.roots)
        for (const [at, rect] of paintedExtents(scene, root)) found.set(at, rect);
      extents.set(scene, found);
    }
    return found.get(key);
  };
  const outside = (key: string) => {
    const owner = key.split('/')[0] as string;
    return Object.hasOwn(before.nodes, owner) && !judged.made.has(owner) && !scope.covers(owner);
  };
  const order = new Map(paintOrder(was).map((item, at) => [item.key, at]));
  const rejected: Rejection[] = [];
  const below: SceneItem[] = [];
  for (const item of paintOrder(now)) {
    const [owner = '', ...rest] = item.key.split('/');
    const edited = judged.made.has(owner) || scope.covers(owner);
    const area = edited && paints(now.document, item) ? extent(now, item.key) : undefined;
    if (area) {
      const chain = new Set<string>();
      for (let at = item.shown.parent; at !== null; at = now.items.get(at)?.shown.parent ?? null)
        chain.add(at);
      const source = [judged.sources.get(owner) ?? owner, ...rest].join('/');
      // What it lay over before counts only if it painted there then.
      const earlierSelf = was.items.get(source);
      const lay =
        earlierSelf && paints(was.document, earlierSelf) ? extent(was, source) : undefined;
      const covered = below.find((under) => {
        if (chain.has(under.key) || !outside(under.key)) return false;
        const target = under.shown.bounds;
        if (!meets(area, target)) return false;
        const already = (order.get(under.key) ?? 0) < (order.get(source) ?? -1);
        if (already && meets(lay, target)) return false;
        const shared = overlap(area, target);
        // A granted layer around it that already painted over this hid it then.
        return ![...chain].some((key) => {
          const held = was.items.get(key);
          if (!held || !scope.covers(key.split('/')[0] as string)) return false;
          if (held.shown.parent === null || !paints(was.document, held)) return false;
          if ((order.get(under.key) ?? 0) > (order.get(key) ?? -1)) return false;
          const earlier = extent(was, key);
          return earlier !== undefined && within(shared, earlier);
        });
      });
      if (covered)
        collect(rejected, {
          objectId: clip(item.key),
          reason: 'covers',
          message: `it would newly lie over ${clip(covered.key)}, which is outside the grant`,
        });
    }
    if (paints(now.document, item)) below.push(item);
  }
  return rejected;
}
