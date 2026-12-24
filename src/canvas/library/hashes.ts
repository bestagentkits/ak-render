/** Content hashes of what a design holds from a library, to tell who changed it. */

import { childIds } from '../../design/tree.js';
import type { DesignNode } from '../../design/types.js';
import { canonicalStringify, type JsonValue } from '../../json.js';
import { sha256Bytes } from '../../spec/sha256.js';

export const sha256 = (text: string): string => sha256Bytes(new TextEncoder().encode(text));

export const hashOf = (value: unknown): string =>
  // A round trip first: canonical text expects no `undefined` members.
  sha256(canonicalStringify(JSON.parse(JSON.stringify(value)) as JsonValue));

/**
 * Whether the design's own file holds the id of one a library brings: any
 * difference counts, its label too, so what the design recorded about it stays.
 */
export const holdsFileId = (current: unknown, incoming: unknown, brought: boolean): boolean =>
  current !== undefined && !brought && hashOf(current) !== hashOf(incoming);

/**
 * One definition. Where the root sits, whether it shows on the canvas and every
 * lock belong to the design, so changing them is not an edit of the definition.
 */
export function componentHash(
  nodes: Readonly<Record<string, DesignNode>>,
  root: string,
): string | undefined {
  if (!Object.hasOwn(nodes, root)) return undefined;
  const out: unknown[] = [];
  const stack = [root];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (seen.has(id) || !Object.hasOwn(nodes, id)) continue;
    seen.add(id);
    const node = nodes[id] as DesignNode;
    const { locks: _locks, ...rest } = node as unknown as Record<string, unknown>;
    if (id === root) {
      delete rest.x;
      delete rest.y;
      delete rest.hidden;
    }
    out.push(rest);
    const children = childIds(node);
    for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i] as string);
  }
  return hashOf(out);
}
