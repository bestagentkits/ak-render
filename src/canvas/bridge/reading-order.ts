/**
 * What a reader who does not see a drawing gets from it, in reading order: a
 * laid-out box in the order it places its layers, a free one from the top
 * row down and left to right.
 */

import { isSafeHref } from '../../design/run-links.js';
import type { ImageNode, TextNode, WidgetNode } from '../../design/types.js';
import type { PreparedFrame } from '../io/export-frame.js';
import type { SceneItem } from '../render/resolved.js';

export interface ReadingEntry {
  /** Layer key in the drawing: a node id, or a path through instances. */
  layer: string;
  kind: 'text' | 'image' | 'widget';
  text: string;
  links?: Array<{ text: string; href: string }>;
}

function inRows(items: SceneItem[]): SceneItem[] {
  const byTop = [...items].sort((a, b) => a.shown.bounds.y - b.shown.bounds.y);
  const rows: SceneItem[][] = [];
  for (const item of byTop) {
    const row = rows.at(-1);
    const first = row?.[0]?.shown.bounds;
    // The same row when it starts above the middle of what began the row.
    if (row && first && item.shown.bounds.y < first.y + first.height / 2) row.push(item);
    else rows.push([item]);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.shown.bounds.x - b.shown.bounds.x));
}

export function readingOrder(frame: PreparedFrame): ReadingEntry[] {
  const out: ReadingEntry[] = [];
  const stack = [frame.frameId];
  while (stack.length > 0) {
    const key = stack.pop() as string;
    const layer = frame.layers.get(key);
    if (!layer || layer.left || layer.unseen) continue;
    const { item } = layer;
    const node = item.node;
    if (node.type === 'text') {
      const { text, runs } = node as TextNode;
      const links = (runs ?? []).flatMap((run) =>
        run.href && isSafeHref(run.href)
          ? [{ text: text.slice(run.start, run.end), href: run.href }]
          : [],
      );
      if (text.trim() !== '')
        out.push({ layer: key, kind: 'text', text, ...(links.length ? { links } : {}) });
    } else if (node.type === 'image') {
      const { alt } = node as ImageNode;
      if (alt?.trim()) out.push({ layer: key, kind: 'image', text: alt });
    } else if (node.type === 'widget') {
      const { ref } = node as WidgetNode;
      out.push({ layer: key, kind: 'widget', text: node.name?.trim() || ref.block });
    }
    const children = item.shown.children.flatMap((child) => {
      const found = frame.layers.get(child)?.item;
      return found ? [found] : [];
    });
    const laidOut = 'layout' in node && node.layout !== undefined;
    const ordered = laidOut ? children : inRows(children);
    for (let i = ordered.length - 1; i >= 0; i -= 1) stack.push((ordered[i] as SceneItem).key);
  }
  return out;
}
