/**
 * Instance overrides under a grant. Each overridden field needs the class it
 * would need on the layer itself, respects the locks of that layer in the
 * definition, and names a layer the definition has.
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

/** What an agent can override on each instance among `nodes`. */
export function overridable(document: DesignDocument, nodes: readonly DesignNode[]) {
  const found: Record<string, unknown[]> = {};
  for (const node of nodes) {
    if (node.type !== 'instance') continue;
    const layers = definitionLayers(
      document.nodes,
      document,
      (node as { component?: unknown }).component,
    );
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
  return Object.keys(found).length > 0 ? found : undefined;
}

/** Text runs are compared span by span, so each must be whole before that. */
export function wholeRuns(value: unknown, path: string): void {
  if (!Array.isArray(value)) return;
  for (const [at, run] of value.entries())
    if (!isObject(run) || !isObject(run.textStyle))
      refuse('DOC_REJECTED', `${path}[${at}].textStyle: is required`);
}

export interface OverrideChange {
  /** The instance, the nodes as the commands leave them, and the design as it was. */
  instance: DesignNode;
  nodes: DesignDocument['nodes'];
  document: DesignDocument;
  before: unknown;
  after: unknown;
}

/** What the change of an instance's overrides needs, layer by layer. */
export function overrideEdits({ instance, nodes, document, before, after }: OverrideChange) {
  const was = (isObject(before) ? before : {}) as Patches;
  const now = (isObject(after) ? after : {}) as Patches;
  const layers = definitionLayers(nodes, document, (instance as { component?: unknown }).component);
  const edits: Array<{ layer: string; classes: EditClass[]; known: boolean; named: string[] }> = [];
  for (const layer of new Set([...Object.keys(was), ...Object.keys(now)])) {
    const a = isObject(was[layer]) ? (was[layer] as Record<string, unknown>) : {};
    const b = isObject(now[layer]) ? (now[layer] as Record<string, unknown>) : {};
    const classes = new Set<EditClass>();
    let differs = !Object.hasOwn(was, layer);
    for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (
        canonicalStringify((a[field] ?? null) as JsonValue) ===
        canonicalStringify((b[field] ?? null) as JsonValue)
      )
        continue;
      differs = true;
      if (field === 'runs') {
        wholeRuns(b.runs, `$.nodes.${clip(instance.id)}.overrides.${clip(layer)}.runs`);
        for (const used of runClasses(a.runs, b.runs)) classes.add(used);
      } else {
        const used = classOfField(field);
        if (used) classes.add(used);
      }
    }
    if (!differs && Object.hasOwn(now, layer)) continue;
    // An entry that is only taken away may name a layer the definition lost.
    const known = layers.includes(layer) || !Object.hasOwn(now, layer);
    edits.push({ layer, classes: [...classes], known, named: layers });
  }
  return edits;
}

/** Judge the change of an instance's overrides; `reject` takes each refusal. */
export function judgeOverrides(
  change: OverrideChange,
  granted: readonly EditClass[],
  reject: (reason: Rejection['reason'], objectId: string, message: string) => void,
): void {
  const { instance, document } = change;
  for (const { layer, classes, known, named } of overrideEdits(change)) {
    const path = `${instance.id}/${layer}`;
    if (!known) {
      reject(
        'not-allowed',
        path,
        `the definition of ${clip(instance.id)} has no layer ${clip(layer)}; an override names one of: ${clip(named.join(', '), 200)}`,
      );
      continue;
    }
    const locks = Object.hasOwn(document.nodes, layer) ? effectiveLocks(document, layer) : [];
    for (const used of classes) {
      if (!granted.includes(used))
        reject('class', path, `the grant does not allow ${used} changes`);
      else if (locks.includes(used))
        reject('locked', path, `a lock protects the ${used} of ${clip(layer)} in the definition`);
    }
  }
}
