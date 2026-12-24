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

export interface SmallestText {
  /** Font size in the frame's pixels. */
  size: number;
  /** The words set at that size, cut to a quotable length. */
  text: string;
}

const QUOTED = 40;

function quotable(text: string): string {
  const chars = [...text.replace(/\s+/gu, ' ').trim()];
  if (chars.length <= QUOTED) return chars.join('');
  const head = chars.slice(0, QUOTED).join('');
  return `${head.slice(0, head.lastIndexOf(' ') > 0 ? head.lastIndexOf(' ') : head.length)}\u2026`;
}

/**
 * The smallest text a drawing shows. Only layers in the reading order count, so
 * what is hidden or outside the frame does not, and neither does a run that
 * draws nothing.
 */
export function smallestText(
  frame: PreparedFrame,
  reading: readonly ReadingEntry[],
): SmallestText | undefined {
  let size = Number.POSITIVE_INFINITY;
  let from = 0;
  let to = 0;
  let words = '';
  for (const entry of reading) {
    if (entry.kind !== 'text') continue;
    for (const line of frame.layers.get(entry.layer)?.item.text?.lines ?? [])
      for (const fragment of line.fragments) {
        if (fragment.tab || fragment.gap || fragment.shaped.trim() === '') continue;
        const own = fragment.style.fontSize;
        if (own < size) {
          size = own;
          from = fragment.start;
          to = fragment.end;
          words = entry.text;
        } else if (own === size && words === entry.text) to = Math.max(to, fragment.end);
      }
  }
  return Number.isFinite(size) ? { size, text: quotable(words.slice(from, to)) } : undefined;
}
