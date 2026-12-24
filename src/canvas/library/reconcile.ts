/**
 * The overrides of one instance against a new version of its definition. An
 * override whose layer is gone is kept aside, never dropped, and returns when
 * the layer does.
 */
import type { Command } from '../../design/commands/types.js';
import { createPathResolver, type PathResolver } from '../../design/instance-paths.js';
import { DESIGN_LIMITS } from '../../design/limits.js';
import { overridden } from '../../design/resolve.js';
import { nodeOf, subtreeIds } from '../../design/tree.js';
import type {
  DesignDocument,
  DesignNode,
  InstanceNode,
  Override,
  PathOverride,
  TextNode,
} from '../../design/types.js';
import { jsonEqual } from '../../spec/json-patch.js';

export interface OverrideRef {
  instance: string;
  at: string;
}

/** Fields set on a path, by name. */
export interface Returned {
  at: string;
  fields: string[];
}

export interface Reconciled {
  /** `set` properties for the instance; absent when nothing about it changes. */
  props?: Record<string, unknown>;
  kept: string[];
  /** Paths newly without a layer. */
  orphaned: string[];
  /** Paths whose layer is back. */
  restored: string[];
  /** What came back from being kept aside, field by field. */
  returned: Returned[];
}

/** One side of a change: the design and the definition the instance shows there. */
export interface Side {
  doc: DesignDocument;
  component: string;
  layerAt: PathResolver;
  /** Layers of this side that have another id than on the other, by the old one. */
  renamed?: ReadonlyMap<string, string>;
}

export const sideOf = (
  doc: DesignDocument,
  component: string,
  layerAt: PathResolver = createPathResolver(doc),
  renamed?: ReadonlyMap<string, string>,
): Side => ({ doc, component, layerAt, ...(renamed ? { renamed } : {}) });

/** The first layer of each match key in one definition, in layer order. */
interface Keys {
  part: Map<string, string>;
  name: Map<string, string>;
  /** Layer order of the definition. */
  order: Map<string, number>;
}

const keyIndex = new WeakMap<DesignDocument, Map<string, Keys>>();
function keysOf(doc: DesignDocument, component: string): Keys {
  let byComponent = keyIndex.get(doc);
  if (!byComponent) {
    byComponent = new Map();
    keyIndex.set(doc, byComponent);
  }
  let found = byComponent.get(component);
  if (!found) {
    found = { part: new Map(), name: new Map(), order: new Map() };
    for (const [at, id] of subtreeIds(doc, component).slice(1).entries()) {
      const node = nodeOf(doc, id) as DesignNode;
      found.order.set(id, at);
      const { part, name } = matchKeys(node);
      if (part !== undefined && !found.part.has(part)) found.part.set(part, id);
      if (name !== undefined && !found.name.has(name)) found.name.set(name, id);
    }
    byComponent.set(component, found);
  }
  return found;
}

/**
 * What makes two layers of two definitions the same one, besides their id: the
 * part (a library layer's id in its library), and the name the author gave it.
 */
function matchKeys(node: DesignNode): { part?: string; name?: string } {
  const part = node.part ?? node.name;
  return {
    ...(part === undefined ? {} : { part: `${node.type}/${part}` }),
    ...(node.name === undefined ? {} : { name: `${node.type}/${node.name}` }),
  };
}

const alike = (a: DesignNode, b: DesignNode): boolean => {
  const one = matchKeys(a);
  const two = matchKeys(b);
  return (
    (one.part !== undefined && one.part === two.part) ||
    (one.name !== undefined && one.name === two.name)
  );
};

/**
 * The layer of `after` that stands for `node` of `before`. A layer that shares
 * its key with an earlier one is ambiguous and leads nowhere by that key.
 */
function counterpart(
  from: DesignDocument,
  before: string,
  node: DesignNode,
  to: DesignDocument,
  after: string,
): string | undefined {
  const source = keysOf(from, before);
  const target = keysOf(to, after);
  if (target.order.has(node.id) && nodeOf(to, node.id)?.type === node.type) {
    const here = nodeOf(to, node.id) as DesignNode;
    if (alike(node, here)) return node.id;
  }
  const keys = matchKeys(node);
  for (const kind of ['part', 'name'] as const) {
    const key = keys[kind];
    if (key === undefined || source[kind].get(key) !== node.id) continue;
    const match = target[kind].get(key);
    // A layer that was already there beside this one stands for itself, not for it.
    if (match !== undefined && !source.order.has(match)) return match;
  }
  return undefined;
}

interface Mapped {
  path: string;
  /** The path still leads where it did, without being matched by key. */
  direct: boolean;
}

/**
 * The path in `to` of the layer `at` names in `from`: the same ids where they
 * still lead there, else layer by layer by part or name.
 */
function mapPath(from: Side, to: Side, at: string): Mapped | undefined {
  // A layer that was only given another id is still the one the path names.
  const followed = at
    .split('/')
    .map((segment) => to.renamed?.get(segment) ?? segment)
    .join('/');
  if (followed !== at && to.layerAt(to.component, followed))
    return { path: followed, direct: true };
  const direct = to.layerAt(to.component, at);
  const was = from.layerAt(from.component, at);
  if (direct && (from.component === to.component || !was || alike(direct, was)))
    return { path: at, direct: true };
  if (!was) return undefined;
  const out: string[] = [];
  // Only a layer that itself left its definition is followed: when one of two
  // places showing it goes, what was set on that place is not the other's.
  const moved = () => {
    if (direct) return undefined;
    const owner = ownerOf(from, at);
    if (nodeOf(to.doc, owner) && keysOf(to.doc, owner).order.has(was.id)) return undefined;
    return shownElsewhere(to, was);
  };
  let before = from.component;
  let after = to.component;
  for (const segment of at.split('/')) {
    const node = nodeOf(from.doc, segment);
    if (!node) return moved();
    const match = counterpart(from.doc, before, node, to.doc, after);
    if (match === undefined) return moved();
    out.push(match);
    const next = nodeOf(to.doc, match) as DesignNode;
    if (node.type === 'instance' && next.type === 'instance') {
      before = (node as InstanceNode).component;
      after = (next as InstanceNode).component;
    }
  }
  return { path: out.join('/'), direct: false };
}

/** The definition that holds the layer a path ends at. */
function ownerOf(side: Side, at: string): string {
  let component = side.component;
  for (const segment of at.split('/').slice(0, -1)) {
    const node = nodeOf(side.doc, segment);
    if (node?.type === 'instance') component = (node as InstanceNode).component;
  }
  return component;
}

/** Every layer a definition shows, by id, with up to two paths to it. */
const shownIn = new WeakMap<DesignDocument, Map<string, Map<string, string[]>>>();
function pathsIn(doc: DesignDocument, component: string, depth = 0): Map<string, string[]> {
  let byComponent = shownIn.get(doc);
  if (!byComponent) {
    byComponent = new Map();
    shownIn.set(doc, byComponent);
  }
  const known = byComponent.get(component);
  if (known) return known;
  const found = new Map<string, string[]>();
  const add = (id: string, path: string) => {
    const paths = found.get(id);
    if (!paths) found.set(id, [path]);
    else if (paths.length < 2) paths.push(path);
  };
  if (depth < DESIGN_LIMITS.expandedDepth && nodeOf(doc, component))
    for (const id of subtreeIds(doc, component).slice(1)) {
      add(id, id);
      const node = nodeOf(doc, id) as DesignNode;
      if (node.type !== 'instance') continue;
      for (const [inner, paths] of pathsIn(doc, (node as InstanceNode).component, depth + 1))
        for (const path of paths) add(inner, `${id}/${path}`);
    }
  byComponent.set(component, found);
  return found;
}

/** The one place the instance still shows a layer that left its own, if there is one. */
function shownElsewhere(to: Side, was: DesignNode): Mapped | undefined {
  const [path, second] = pathsIn(to.doc, to.component).get(was.id) ?? [];
  if (path === undefined || second !== undefined) return undefined;
  const here = to.layerAt(to.component, path);
  return here && alike(was, here) ? { path, direct: false } : undefined;
}

/** Where a path sits in the layer order of its definition, for one path to come first. */
function position(side: Side, at: string): number[] {
  const out: number[] = [];
  let component = side.component;
  for (const segment of at.split('/')) {
    out.push(keysOf(side.doc, component).order.get(segment) ?? Number.MAX_SAFE_INTEGER);
    const node = nodeOf(side.doc, segment);
    if (node?.type === 'instance') component = (node as InstanceNode).component;
  }
  return out;
}

function inOrder(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1)
    if (a[i] !== b[i]) return (a[i] as number) - (b[i] as number);
  return a.length - b.length;
}

/** Whether a layer of this type draws what the field says. */
function takes(node: DesignNode, field: string): boolean {
  if (field === 'text' || field === 'textStyle' || field === 'runs') return node.type === 'text';
  if (field === 'asset') return node.type === 'image';
  if (field === 'fills' || field === 'strokes' || field === 'alt') return node.type !== 'group';
  return true;
}

/** Whether runs without a text of their own still fit the definition's text. */
function runsFit(source: DesignNode, patch: Override): boolean {
  if (patch.runs === undefined || patch.text !== undefined || source.type !== 'text') return true;
  const { text } = overridden(source, {}) as TextNode;
  const splits = (at: number) => /[\udc00-\udfff]/.test(text.charAt(at));
  return patch.runs.every((r) => r.end <= text.length && !splits(r.start) && !splits(r.end));
}

const merged = (base: Override | undefined, top: Override): Override => ({ ...base, ...top });

/**
 * Keep fields aside under a path. A field already held there with another value
 * gets an entry of its own, so nothing held aside is ever written over.
 */
function keep(list: PathOverride[], at: string, patch: Override): void {
  const fields = patch as Record<string, unknown>;
  const room = list.find(
    (entry) =>
      entry.at === at &&
      Object.entries(entry.override).every(
        ([field, value]) => !Object.hasOwn(fields, field) || jsonEqual(value, fields[field]),
      ),
  );
  if (room) room.override = merged(room.override, patch);
  else list.push({ at, override: patch });
}

/**
 * `from` is what the instance showed, `to` what it will show. Active overrides
 * follow their layer or move to `orphaned`; orphaned ones whose layer exists
 * again return, without replacing an override made since. When two lead to one
 * layer, the one whose path is unchanged wins, else the first in layer order.
 */
export function reconcile(
  instance: InstanceNode,
  from: Side,
  to: Side,
  /** What the update being taken back brought out of being kept aside: it goes back there. */
  again: readonly Returned[] = [],
): Reconciled {
  const active = new Map<string, Override>();
  const aside: PathOverride[] = [];
  const kept: string[] = [];
  const orphaned: string[] = [];
  const restored: string[] = [];
  const returned: Returned[] = [];
  const orphan = (at: string, patch: Override) => {
    keep(aside, at, patch);
    orphaned.push(at);
  };
  const listed: Array<[string, Override]> = [
    ...Object.entries(instance.overrides ?? {}),
    ...(instance.nested ?? []).map((e) => [e.at, e.override] as [string, Override]),
  ];
  for (const entry of listed) {
    const [at, patch] = entry;
    const fields = new Set(again.filter((held) => held.at === at).flatMap((held) => held.fields));
    const [gone, stays] = [true, false].map((go) =>
      Object.fromEntries(Object.entries(patch).filter(([field]) => fields.has(field) === go)),
    ) as [Override, Override];
    if (Object.keys(gone).length === 0) continue;
    orphan(at, gone);
    entry[1] = stays;
  }
  const mapped = listed
    .filter(([, patch]) => Object.keys(patch).length > 0)
    .map(([at, patch]) => ({
      at,
      patch,
      next: mapPath(from, to, at),
      order: position(from, at),
    }));
  mapped.sort(
    (a, b) =>
      Number(b.next?.direct ?? false) - Number(a.next?.direct ?? false) ||
      inOrder(a.order, b.order),
  );
  const claimed = new Set<string>();
  for (const { at, patch, next } of mapped) {
    if (next === undefined || claimed.has(next.path)) {
      orphan(at, patch);
      continue;
    }
    claimed.add(next.path);
    const source = to.layerAt(to.component, next.path) as DesignNode;
    const changed = from.layerAt(from.component, at)?.type !== source.type;
    const here: Record<string, unknown> = {};
    const away: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(patch))
      (changed && !takes(source, field) ? away : here)[field] = value;
    if (here.runs !== undefined && !runsFit(source, here as Override)) {
      away.runs = here.runs;
      delete here.runs;
    }
    if (Object.keys(away).length > 0) orphan(at, away as Override);
    if (Object.keys(here).length > 0) {
      active.set(next.path, here as Override);
      kept.push(next.path);
    }
  }
  // What was already held aside comes back where its layer can take it, the latest first.
  const still: PathOverride[] = [];
  for (const { at, override } of [...(instance.orphaned ?? [])].reverse()) {
    const source = to.layerAt(to.component, at);
    const held = active.get(at);
    const back: Record<string, unknown> = {};
    const stays: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(override)) {
      const fits =
        source &&
        !(held && Object.hasOwn(held, field)) &&
        takes(source, field) &&
        runsFit(source, { ...held, [field]: value });
      (fits ? back : stays)[field] = value;
    }
    if (Object.keys(back).length > 0) {
      active.set(at, merged(held, back as Override));
      restored.push(at);
      returned.push({ at, fields: Object.keys(back) });
    }
    if (Object.keys(stays).length > 0) still.unshift({ at, override: stays as Override });
  }
  for (const entry of aside) keep(still, entry.at, entry.override);
  const overrides: Record<string, Override> = {};
  const nested: PathOverride[] = [];
  for (const [at, override] of active)
    if (at.includes('/')) nested.push({ at, override });
    else overrides[at] = override;
  const next: Record<string, unknown> = {
    overrides: Object.keys(overrides).length > 0 ? overrides : undefined,
    nested: nested.length > 0 ? nested : undefined,
    orphaned: still.length > 0 ? still : undefined,
  };
  const props: Record<string, unknown> = {};
  const held = instance as unknown as Record<string, unknown>;
  for (const [field, value] of Object.entries(next)) {
    const was = held[field];
    const empty =
      was === undefined ||
      (Array.isArray(was) ? was.length === 0 : Object.keys(was as object).length === 0);
    if (value === undefined ? !empty : !jsonEqual(was, value)) props[field] = value ?? null;
  }
  return {
    ...(Object.keys(props).length > 0 ? { props } : {}),
    kept,
    orphaned: [...new Set(orphaned)],
    restored: [...new Set(restored)],
    returned,
  };
}

/** The step that forgets what an instance keeps aside, for a person who asks for it. */
export function dropOrphaned(doc: DesignDocument, instance: string): Command | undefined {
  const node = nodeOf(doc, instance) as InstanceNode | undefined;
  return node?.type === 'instance' && node.orphaned
    ? { type: 'set', id: instance, props: { orphaned: null } }
    : undefined;
}
