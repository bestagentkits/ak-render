/**
 * The dependency graph: tokens to tokens, and component definitions to the
 * definitions their instances use. It must be acyclic. Prototype links are
 * navigation, not dependencies, and are deliberately not part of it.
 */
import { nodeOf, subtreeIds } from './tree.js';
import type { DesignDocument, TokenRef } from './types.js';

export function isTokenRef(value: unknown): value is TokenRef {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as TokenRef).token === 'string'
  );
}

/** Keys are `token:<name>` and `component:<id>`. */
export function dependencyGraph(doc: DesignDocument): Map<string, string[]> {
  const graph = new Map<string, string[]>();
  for (const [name, token] of Object.entries(doc.tokens ?? {})) {
    // Every mode's reference is an edge, so no mode can loop.
    const values = [token.value, ...Object.values(token.modes ?? {})];
    const uses = values.filter(isTokenRef).map((ref) => `token:${ref.token}`);
    graph.set(`token:${name}`, [...new Set(uses)].sort());
  }
  for (const [id, node] of Object.entries(doc.nodes)) {
    if (node.type !== 'component') continue;
    const uses = new Set<string>();
    for (const inner of subtreeIds(doc, id)) {
      const child = nodeOf(doc, inner);
      if (child?.type === 'instance' && typeof child.component === 'string')
        uses.add(`component:${child.component}`);
    }
    graph.set(`component:${id}`, [...uses].sort());
  }
  return graph;
}

/** Every dependency cycle found, each as the keys along it. */
export function findCycles(graph: Map<string, string[]>): string[][] {
  const state = new Map<string, 'open' | 'done'>();
  const cycles: string[][] = [];
  for (const start of [...graph.keys()].sort()) {
    if (state.has(start)) continue;
    const path: string[] = [];
    const stack: Array<{ key: string; next: number }> = [{ key: start, next: 0 }];
    state.set(start, 'open');
    path.push(start);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1] as { key: string; next: number };
      const target = graph.get(frame.key)?.[frame.next++];
      if (target === undefined) {
        state.set(frame.key, 'done');
        stack.pop();
        path.pop();
      } else if (state.get(target) === 'open') {
        cycles.push(path.slice(path.indexOf(target)));
      } else if (!state.has(target) && graph.has(target)) {
        state.set(target, 'open');
        path.push(target);
        stack.push({ key: target, next: 0 });
      }
    }
  }
  return cycles;
}
