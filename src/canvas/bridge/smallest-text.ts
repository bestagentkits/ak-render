/**
 * The smallest text a drawing shows. Only layers in the reading order count, so
 * what is hidden or outside the frame does not, and neither does a run that
 * draws nothing.
 */

import type { PreparedFrame } from '../io/export-frame.js';
import type { ReadingEntry } from './reading-order.js';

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
