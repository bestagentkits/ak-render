/**
 * What an instance carries for the layers of definitions, under a grant: its
 * `overrides`, the `nested` ones for layers of inner instances, and the
 * `orphaned` ones it holds aside. Each field needs the class it would need on
 * the layer itself, respects the locks along the path to that layer, and names
 * a layer the path reaches.
 */
import { effectiveLocks } from '../../design/commands/locks.js';
import { subtreeIds } from '../../design/tree.js';
import { type DesignDocument, type DesignNode, OVERRIDE_FIELDS } from '../../design/types.js';
import { canonicalStringify, type JsonValue } from '../../json.js';
import { clip, refuse } from './answers.js';
import { classOfField, type EditClass, type Rejection, runClasses } from './classes.js';
import { CANVAS_AGENT_LIMITS } from './limits.js';

type Patches = Record<string, Record<string, unknown>>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The layers of the definition an instance takes, which overrides may name. */
function definitionLayers(
  nodes: DesignDocument['nodes'],
  document: DesignDocument,
  component: unknown,
): string[] {
  if (typeof component !== 'string' || nodes[component]?.type !== 'component') return [];
  return [...subtreeIds({ ...document, nodes }, component)].filter((id) => id !== component);
}

/** The fields an override can change on a layer of this type. */
function fieldsOf(type: string): string[] {
  const only: Record<string, string> = { text: 'text,textStyle,runs', image: 'asset,alt' };
  const special = Object.values(only).join().split(',');
  return OVERRIDE_FIELDS.filter(
    (field) => !special.includes(field) || only[type]?.split(',').includes(field),
  );
}

/**
 * What an agent can override on each instance among `nodes`. Where the list is
 * cut, `more` has the total and the call that reads all the layers.
 */
export function overridable(document: DesignDocument, nodes: readonly DesignNode[], file: unknown) {
  const found: Record<string, unknown[]> = {};
  const more: Record<string, unknown> = {};
  for (const node of nodes) {
    if (node.type !== 'instance') continue;
    const { component } = node as { component?: string };
    const layers = definitionLayers(document.nodes, document, component);
    if (layers.length > CANVAS_AGENT_LIMITS.fullNodes)
      more[node.id] = {
        total: layers.length,
        next: { action: 'inspect', file, under: component },
      };
    found[node.id] = layers.slice(0, CANVAS_AGENT_LIMITS.fullNodes).map((id) => {
      const layer = document.nodes[id] as DesignNode;
      const locks = effectiveLocks(document, id);
      return {
        id,
        type: clip(layer.type),
        ...(layer.name === undefined ? {} : { name: clip(layer.name) }),
        fields: fieldsOf(layer.type),
        ...(locks.length > 0 ? { locks } : {}),
      };
    });
  }
  if (Object.keys(found).length === 0) return {};
  return {
    overridable: found,
    ...(Object.keys(more).length > 0 ? { overridableMore: more } : {}),
  };
}

/** Text runs are compared span by span, so each must be whole before that. */
export function wholeRuns(value: unknown, path: string): void {
  if (!Array.isArray(value)) return;
  for (const [at, run] of value.entries())
    if (!isObject(run) || !isObject(run.textStyle))
      refuse('DOC_REJECTED', `${path}[${at}].textStyle: is required`);
}

/** The fields of a layer that carry content or style of other layers. */
export const OTHER_LAYER_FIELDS = ['overrides', 'nested', 'orphaned'] as const;

/** Those fields, as a layer or a `set` of it has them. */
export type Carried = Partial<Record<(typeof OTHER_LAYER_FIELDS)[number], unknown>>;

export interface OverrideChange {
  /**
   * The instance, the nodes as the commands leave them, the design as it was,
   * and what is locked in it and in the copies the commands made.
   */
  instance: DesignNode;
  nodes: DesignDocument['nodes'];
  document: DesignDocument;
  locked: DesignDocument;
  before: Carried;
  after: Carried;
}

type Fields = Record<string, unknown>;
interface Entry {
  /** Ids of definition layers, outermost first. */
  path: string[];
  override: Fields;
}

const fields = (value: unknown): Fields => (isObject(value) ? value : {});

const entries = (value: unknown): Entry[] =>
  (Array.isArray(value) ? value : []).filter(isObject).map((entry) => ({
    path: String(entry.at).split('/'),
    override: fields(entry.override),
  }));

/** The entries that are drawn, by path. A key of `overrides` is one layer id. */
function drawn({ overrides, nested }: Carried): Map<string, Entry> {
  const out = new Map<string, Entry>();
  for (const [layer, override] of Object.entries(fields(overrides)))
    out.set(layer, { path: [layer], override: fields(override) });
  for (const entry of entries(nested)) out.set(entry.path.join('/'), entry);
  return out;
}

const text = (value: unknown) => canonicalStringify((value ?? null) as JsonValue);

/** The entries of `list` that `from` does not hold as often. */
function beyond(list: Entry[], from: Entry[]): Entry[] {
  const left = new Map<string, number>();
  for (const entry of from) left.set(text(entry), (left.get(text(entry)) ?? 0) + 1);
  return list.filter((entry) => {
    const count = left.get(text(entry)) ?? 0;
    left.set(text(entry), count - 1);
    return count <= 0;
  });
}

/** What the change of what an instance carries needs, path by path. */
export function overrideEdits({
  instance,
  nodes,
  document,
  before,
  after,
}: Omit<OverrideChange, 'locked'>) {
  const layers = new Map<unknown, string[]>();
  const layersOf = (component: unknown) => {
    let found = layers.get(component);
    if (!found) {
      found = definitionLayers(nodes, document, component);
      layers.set(component, found);
    }
    return found;
  };
  /** The layers a path may name at its last step that it takes, if it gets there. */
  const reach = (path: string[]) => {
    let component = (instance as { component?: unknown }).component;
    for (const [at, layer] of path.entries()) {
      const named = layersOf(component);
      if (!named.includes(layer)) return { known: false, named };
      if (at === path.length - 1) return { known: true, named };
      const inner = nodes[layer];
      if (inner?.type !== 'instance') return { known: false, named: [] };
      component = (inner as { component?: unknown }).component;
    }
    return { known: false, named: [] };
  };
  const edits: Array<{
    path: string[];
    classes: EditClass[];
    known: boolean;
    named: string[];
  }> = [];
  const edit = (path: string[], a: Fields, b: Fields, stays: boolean, added: boolean) => {
    const classes = new Set<EditClass>();
    let differs = added;
    for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (text(a[field]) === text(b[field])) continue;
      differs = true;
      if (field === 'runs') {
        wholeRuns(b.runs, `$.nodes.${clip(instance.id)}.overrides.${clip(path.join('/'))}.runs`);
        for (const used of runClasses(a.runs, b.runs)) classes.add(used);
      } else {
        const used = classOfField(field);
        if (used) classes.add(used);
      }
    }
    if (!differs && stays) return;
    const { known, named } = reach(path);
    // An entry that is only taken away may name a layer the definition lost.
    edits.push({ path, classes: [...classes], known: known || !stays, named });
  };
  const was = drawn(before);
  const now = drawn(after);
  for (const at of new Set([...was.keys(), ...now.keys()])) {
    const a = was.get(at);
    const b = now.get(at);
    edit((b ?? a)!.path, a?.override ?? {}, b?.override ?? {}, b !== undefined, a === undefined);
  }
  // Entries held aside draw nothing until their layer returns, so each one that
  // is written or dropped counts in full. Those carried over unchanged do not.
  const [old, held] = [entries(before.orphaned), entries(after.orphaned)];
  for (const entry of beyond(held, old)) edit(entry.path, {}, entry.override, true, true);
  for (const entry of beyond(old, held)) edit(entry.path, entry.override, {}, false, true);
  return edits;
}

/** Judge the change of what an instance carries; `reject` takes each refusal. */
export function judgeOverrides(
  change: OverrideChange,
  granted: readonly EditClass[],
  reject: (reason: Rejection['reason'], objectId: string, message: string) => void,
): void {
  const { instance, locked } = change;
  for (const { path, classes, known, named } of overrideEdits(change)) {
    const at = `${instance.id}/${path.join('/')}`;
    if (!known) {
      reject(
        'not-allowed',
        at,
        `the definition of ${clip(instance.id)} has no layer ${clip(path.join('/'))}; an override names one of: ${clip(named.join(', '), 200)}`,
      );
      continue;
    }
    const locks = new Map<EditClass | string, string>();
    for (const layer of path)
      if (Object.hasOwn(locked.nodes, layer))
        for (const lock of effectiveLocks(locked, layer)) locks.set(lock, layer);
    for (const used of classes) {
      if (!granted.includes(used)) reject('class', at, `the grant does not allow ${used} changes`);
      else if (locks.has(used))
        reject(
          'locked',
          at,
          `a lock protects the ${used} of ${clip(locks.get(used) as string)} in the definition`,
        );
    }
  }
}
