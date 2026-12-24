/**
 * Variant sets: definitions that share a `set` name and differ along axes.
 * Switching keeps each override on the layer with the same part.
 */
import type { Command } from '../../design/commands/types.js';
import { nodeOf } from '../../design/tree.js';
import type { ComponentNode, DesignDocument, InstanceNode, Variant } from '../../design/types.js';
import { type Reconciled, reconcile, sideOf } from './reconcile.js';

export interface Member {
  id: string;
  values: Record<string, string>;
}

const valuesOf = (variant: Variant): Record<string, string> =>
  Object.fromEntries(variant.values.map((v) => [v.axis, v.value]));

/** The members of the variant set `component` belongs to, itself included. */
export function variantsOf(doc: DesignDocument, component: string): Member[] {
  const node = nodeOf(doc, component) as ComponentNode | undefined;
  const set = node?.type === 'component' ? node.variant?.set : undefined;
  if (set === undefined) return [];
  return Object.values(doc.nodes)
    .filter((n) => n.type === 'component')
    .map((n) => n as ComponentNode)
    .filter((n) => n.variant?.set === set)
    .map((n) => ({ id: n.id, values: valuesOf(n.variant as Variant) }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Each axis of a variant set with the values its members have. */
export function axesOf(members: readonly Member[]): Map<string, string[]> {
  const out = new Map<string, Set<string>>();
  for (const { values } of members)
    for (const [axis, value] of Object.entries(values))
      out.set(axis, (out.get(axis) ?? new Set()).add(value));
  return new Map([...out].map(([axis, values]) => [axis, [...values].sort()]));
}

const some = (ids: readonly string[]): string =>
  ids.length === 0 ? 'none' : `${ids.slice(0, 20).join(', ')}${ids.length > 20 ? ', ...' : ''}`;

export type VariantSwitch =
  | ({ ok: true; component: string; commands: Command[] } & Omit<Reconciled, 'props'>)
  | { ok: false; message: string };

/**
 * The member that has every asked value and agrees with the current one on
 * most other axes.
 */
export function switchVariant(
  doc: DesignDocument,
  instanceId: string,
  wanted: Readonly<Record<string, string>>,
): VariantSwitch {
  const instance = nodeOf(doc, instanceId) as InstanceNode | undefined;
  if (instance?.type !== 'instance') {
    const known = Object.values(doc.nodes)
      .filter((n) => n.type === 'instance')
      .map((n) => n.id);
    return { ok: false, message: `not an instance; the instances are ${some(known)}` };
  }
  const members = variantsOf(doc, instance.component);
  if (members.length === 0) return { ok: false, message: 'the component has no variants' };
  const current = members.find((m) => m.id === instance.component) as Member;
  const agree = (m: Member) =>
    Object.entries(current.values).filter(([axis, value]) => m.values[axis] === value).length;
  const found = members
    .filter((m) => Object.entries(wanted).every(([axis, value]) => m.values[axis] === value))
    .sort((a, b) => agree(b) - agree(a))[0];
  if (!found) {
    const axes = [...axesOf(members)].map(([axis, values]) => `${axis}=${values.join('|')}`);
    return { ok: false, message: `no variant has those values; it has ${axes.join(', ')}` };
  }
  if (found.id === instance.component)
    return {
      ok: true,
      component: found.id,
      commands: [],
      kept: [],
      orphaned: [],
      restored: [],
      returned: [],
    };
  const { props, ...rest } = reconcile(
    instance,
    sideOf(doc, instance.component),
    sideOf(doc, found.id),
  );
  const before = nodeOf(doc, instance.component) as ComponentNode;
  const after = nodeOf(doc, found.id) as ComponentNode;
  // An instance at its definition's size takes the new definition's size.
  const sized =
    instance.width === before.width && instance.height === before.height
      ? { width: after.width, height: after.height }
      : {};
  return {
    ok: true,
    component: found.id,
    commands: [
      {
        type: 'set',
        id: instanceId,
        props: { ...props, ...sized, component: found.id },
      },
    ],
    ...rest,
  };
}
