/** The lock baseline taken from one run equals the one built a command at a time. */
import { describe, expect, it } from 'vitest';
import { copyBase } from '../../src/canvas/agent/copy-locks.js';
import { runCommands } from '../../src/design/commands/apply.js';
import type { Command } from '../../src/design/commands/types.js';
import { parentIndex, subtreeIds } from '../../src/design/tree.js';
import type { DesignDocument, DesignNode } from '../../src/design/types.js';
import { canonicalStringify, type JsonValue } from '../../src/json.js';
import { cardDesign } from './canvas-agent-fixture.js';

const none = new Set<number>();
const childrenOf = (node: DesignNode | undefined): string[] =>
  (node as { children?: string[] } | undefined)?.children ?? [];

/** mulberry32. */
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
}

/**
 * The plain way: run the commands one by one, and after each duplicate keep the
 * copies as they are then, under parents that list them.
 */
function slowBase(document: DesignDocument, commands: Command[]): DesignDocument {
  const base = { ...document, children: [...document.children], nodes: { ...document.nodes } };
  let state = document;
  for (const command of commands) {
    const step = runCommands(
      state,
      [command],
      { allowLockChanges: true },
      {
        ...state,
        children: [],
        nodes: {},
      },
    );
    if (!step.ok) throw new Error(step.message);
    const after = step.document;
    const made =
      command.type === 'duplicate'
        ? Object.keys(after.nodes).filter((id) => !Object.hasOwn(state.nodes, id))
        : [];
    state = after;
    const parents = parentIndex(after);
    // In the order the engine made them: the root of the copy first.
    const order = made.length
      ? [...subtreeIds(after, made.find((id) => !made.includes(parents.get(id) ?? '')) as string)]
      : [];
    for (const id of order) {
      const node = after.nodes[id] as DesignNode;
      const copy = (
        'children' in node ? { ...node, children: [...childrenOf(node)] } : { ...node }
      ) as DesignNode;
      const earlier = Object.hasOwn(base.nodes, id) ? base.nodes[id] : undefined;
      base.nodes[id] = earlier?.locks
        ? ({ ...earlier, locks: { ...copy.locks, ...earlier.locks } } as DesignNode)
        : copy;
    }
    let id: string | undefined = order[0];
    while (id !== undefined) {
      const parent: string | null = parents.get(id) ?? null;
      const now = parent === null ? after.children : childrenOf(after.nodes[parent]);
      const known = parent === null || Object.hasOwn(base.nodes, parent);
      const held =
        parent === null
          ? base.children
          : known
            ? childrenOf(base.nodes[parent])
            : now.filter((child) => child === id || (order.includes(child) && child in base.nodes));
      let at = 0;
      for (const before of now.slice(0, now.indexOf(id)))
        at = Math.max(at, held.indexOf(before) + 1);
      const list =
        held.includes(id) && known ? held : [...held.slice(0, at), id, ...held.slice(at)];
      if (parent === null) {
        base.children = list;
        break;
      }
      const node = known ? (base.nodes[parent] as DesignNode) : (after.nodes[parent] as DesignNode);
      base.nodes[parent] = { ...node, children: known ? list : held } as DesignNode;
      id = known ? undefined : parent;
    }
  }
  return base;
}

describe('the lock baseline of a batch', () => {
  it('is the same from one run as from one run for each command', () => {
    const pick = random(77);
    let compared = 0;
    let copies = 0;
    for (let round = 0; round < 250; round += 1) {
      const document = cardDesign();
      Object.assign(document.nodes[pick(['title', 'body', 'badge', 'stack'])] as object, {
        locks: { content: true },
      });
      const commands: Command[] = [
        {
          type: 'insert',
          parent: 'card',
          nodes: [
            {
              id: 'wrap',
              type: 'frame',
              x: 0,
              y: 0,
              width: 200,
              height: 60,
              children: [],
            } as never,
          ],
        },
      ];
      let state = document;
      for (let at = 0; at < 6; at += 1) {
        const step = runCommands(
          state,
          commands.slice(at),
          { allowLockChanges: true },
          {
            ...state,
            children: [],
            nodes: {},
          },
        );
        if (!step.ok) {
          commands.length = at;
          break;
        }
        state = step.document;
        const layers = Object.keys(state.nodes).filter((id) => id !== 'board' && id !== 'chip');
        const id = pick(layers);
        const frames = layers.filter((name) => state.nodes[name]?.type === 'frame');
        commands.push(
          pick<Command>([
            { type: 'duplicate', id },
            { type: 'duplicate', id },
            { type: 'move', id, parent: pick(frames), index: 0 },
            { type: 'delete', id },
          ]),
        );
      }
      const { base, watch } = copyBase(document, none);
      const applied = runCommands(document, commands, { allowLockChanges: true }, base, watch);
      // A batch the engine refuses has no baseline to compare.
      if (!applied.ok && applied.code !== 'LOCKED') continue;
      const stable = (value: DesignDocument) => canonicalStringify(value as unknown as JsonValue);
      expect(stable(base), JSON.stringify(commands)).toBe(stable(slowBase(document, commands)));
      compared += 1;
      if (commands.filter((command) => command.type === 'duplicate').length > 1) copies += 1;
    }
    expect(compared).toBeGreaterThan(80);
    expect(copies).toBeGreaterThan(30);
  });
});
