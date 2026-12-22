/**
 * Where a report closes a struck element that the same block did not open. An
 * opener left open earlier may strike text in between, which the author has to
 * be told: nothing past its block is hidden.
 */

import type { Nodes, Root } from 'mdast';
import { htmlTokens } from './report-html.js';

export interface Closer {
  offset: number;
  line: number;
}

/** A tag of a block, and where it stands. */
export interface Placed {
  token: ReturnType<typeof htmlTokens>[number];
  offset: number;
  line: number;
}

/** Elements whose text is struck through. */
export const STRUCK = new Set(['del', 's', 'strike']);

const PASSAGE = new Set(['paragraph', 'heading', 'tableCell']);

/** The HTML of one block, in order: a passage's tags, or an HTML block's. */
function tagsOf(block: Nodes): Placed[] {
  const out: Placed[] = [];
  const stack: Nodes[] = [block];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node.type === 'html') {
      const offset = node.position?.start.offset ?? 0;
      let line = node.position?.start.line ?? 1;
      let seen = 0;
      for (const token of htmlTokens(node.value)) {
        for (; seen < token.at; seen += 1) if (node.value[seen] === '\n') line += 1;
        out.push({ token, offset, line });
      }
    } else if ('children' in node) {
      for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push(node.children[i] as Nodes);
    }
  }
  return out;
}

/**
 * The first struck closer at or after `offset` that its own block leaves
 * unmatched, by element name. `matched` answers the closers a block does match.
 */
export function laterClosers(
  root: Root,
  matched: (tags: readonly Placed[]) => ReadonlySet<unknown>,
): (name: string, offset: number) => Closer | undefined {
  const found = new Map<string, Closer[]>();
  const stack: Nodes[] = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node.type !== 'html' && !PASSAGE.has(node.type)) {
      if ('children' in node) {
        for (let i = node.children.length - 1; i >= 0; i -= 1) {
          stack.push(node.children[i] as Nodes);
        }
      }
      continue;
    }
    const tags = tagsOf(node);
    const paired = matched(tags);
    for (const { token, offset, line } of tags) {
      if (token.kind !== 'tag' || !token.closing || token.quoted) continue;
      if (!STRUCK.has(token.name) || paired.has(token)) continue;
      const list = found.get(token.name) ?? [];
      found.set(token.name, list);
      list.push({ offset, line });
    }
  }
  return (name, offset) => {
    const list = found.get(name) ?? [];
    let [low, high] = [0, list.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((list[middle] as Closer).offset < offset) low = middle + 1;
      else high = middle;
    }
    return list[low];
  };
}
