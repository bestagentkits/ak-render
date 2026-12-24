/**
 * What the locks of a batch are judged against: the design as it was, with
 * each copy added as the batch makes it, so that a copy keeps what was locked
 * on its source whatever else the batch does.
 */
import { runCommands } from '../../design/commands/apply.js';
import type { Command } from '../../design/commands/types.js';
import { parentIndex } from '../../design/tree.js';
import type { DesignDocument, DesignNode } from '../../design/types.js';

const childrenOf = (node: DesignNode | undefined): string[] =>
  (node as { children?: string[] } | undefined)?.children ?? [];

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
 * The lock baseline of `commands`, or undefined when they can only be applied
 * all together and the copies cannot be told apart. `placing` are the commands
 * that put copies in their places.
 */
export function copyBase(
  document: DesignDocument,
  commands: readonly Command[],
  placing: ReadonlySet<number>,
): DesignDocument | undefined {
  if (!commands.some((command) => command.type === 'duplicate')) return document;
  const base = { ...document, children: [...document.children], nodes: { ...document.nodes } };
  let state = document;
  for (const [op, command] of commands.entries()) {
    // Locks are judged once, at the end: here each step only has to happen.
    const step = runCommands(
      state,
      [command],
      { allowLockChanges: true },
      { ...state, children: [], nodes: {} },
    );
    if (!step.ok) return undefined;
    const next = step.document;
    if (command.type === 'duplicate' && Object.hasOwn(base.nodes, command.id)) {
      const made = Object.keys(next.nodes).filter((id) => !Object.hasOwn(state.nodes, id));
      for (const id of made)
        if (!Object.hasOwn(base.nodes, id)) base.nodes[id] = next.nodes[id] as DesignNode;
      const parents = parentIndex(next);
      for (let id = made.find((at) => !made.includes(parents.get(at) ?? '')); id !== undefined; ) {
        const parent = parents.get(id) ?? null;
        if (parent === null) {
          base.children = placed(base.children, next.children, id);
          break;
        }
        const held = Object.hasOwn(base.nodes, parent);
        const node = (held ? base.nodes[parent] : next.nodes[parent]) as DesignNode;
        const children = held
          ? placed(childrenOf(node), childrenOf(next.nodes[parent]), id)
          : childrenOf(node).filter((child) => Object.hasOwn(base.nodes, child));
        base.nodes[parent] = { ...node, children } as DesignNode;
        id = held ? undefined : parent;
      }
    } else if (placing.has(op) && command.type === 'set' && Object.hasOwn(base.nodes, command.id))
      base.nodes[command.id] = { ...base.nodes[command.id], ...command.props } as DesignNode;
    state = next;
  }
  return base;
}
