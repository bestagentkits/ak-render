/**
 * What the locks of a batch are judged against: the design as it was, with
 * each copy added as the batch makes it, so that a copy keeps what was locked
 * on its source whatever else the batch does.
 */
import type { Step } from '../../design/commands/apply.js';
import type { DesignDocument, DesignNode } from '../../design/types.js';

const childrenOf = (node: DesignNode | undefined): string[] =>
  (node as { children?: string[] } | undefined)?.children ?? [];

/** A layer as it stands now, apart from the child list the batch goes on changing. */
const kept = (node: DesignNode): DesignNode =>
  Array.isArray((node as { children?: unknown }).children)
    ? ({ ...node, children: [...childrenOf(node)] } as DesignNode)
    : { ...node };

/**
 * `list` with `id` put where `made` has it: after the nearest layer before it
 * that both hold. Layers already in `list` keep their order.
 */
function placed(list: string[], made: string[], id: string): string[] {
  if (list.includes(id)) return list;
  let at = 0;
  for (const before of made.slice(0, made.indexOf(id))) {
    const found = list.indexOf(before);
    if (found >= at) at = found + 1;
  }
  return [...list.slice(0, at), id, ...list.slice(at)];
}

/**
 * The lock baseline of one run of a batch. `watch` is given to that run and
 * fills in `base` as copies are made, so it costs no run of its own. `placing`
 * are the commands that put copies in their places.
 */
export function copyBase(document: DesignDocument, placing: ReadonlySet<number>) {
  const base = { ...document, children: [...document.children], nodes: { ...document.nodes } };
  const held = (id: string) => Object.hasOwn(base.nodes, id);

  function add({ draft, parents, copies, made }: Step): void {
    for (const id of made) {
      const copy = kept(draft.nodes[id] as DesignNode);
      // A layer that was deleted gives its id away; its locks stay with it.
      const earlier = held(id) ? (base.nodes[id] as DesignNode) : undefined;
      base.nodes[id] = earlier?.locks
        ? ({ ...earlier, locks: { ...copy.locks, ...earlier.locks } } as DesignNode)
        : copy;
    }
    const fresh = new Set(made);
    let id = made.find((at) => !fresh.has(parents.get(at) ?? ''));
    while (id !== undefined) {
      const parent: string | null = parents.get(id) ?? null;
      if (parent === null) {
        base.children = placed(base.children, draft.children, id);
        return;
      }
      const known = held(parent);
      const now = draft.nodes[parent] as DesignNode;
      const node = known ? (base.nodes[parent] as DesignNode) : now;
      // A layer put in the list by the batch may be elsewhere in the base.
      const below = id;
      const children = known
        ? placed(childrenOf(node), childrenOf(now), id)
        : childrenOf(now).filter((child) => child === below || (copies.has(child) && held(child)));
      base.nodes[parent] = { ...node, children } as DesignNode;
      id = known ? undefined : parent;
    }
  }

  return {
    base: base as DesignDocument,
    watch(step: Step): void {
      const { command, index } = step;
      if (command.type === 'duplicate') add(step);
      else if (placing.has(index) && command.type === 'set' && held(command.id))
        base.nodes[command.id] = { ...base.nodes[command.id], ...command.props } as DesignNode;
    },
  };
}
