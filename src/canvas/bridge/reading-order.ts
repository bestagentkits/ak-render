/**
 * What a reader who does not see a drawing gets from it, in reading order: a
 * laid-out box in the order it places its layers, a free one from the top
 * row down and left to right.
 */

import { isSafeHref } from '../../design/run-links.js';
import type { ImageNode, TextNode, WidgetNode } from '../../design/types.js';
import type { PreparedFrame } from '../io/export-frame.js';
import { nearby } from '../render/nearby.js';
import { placeholderSize } from '../render/nodes.js';
import { mapped, overlap, type Rect } from '../render/painted.js';
import type { SceneItem } from '../render/resolved.js';
import { layerPaint, parseColor } from '../vector/paint.js';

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
 * Only skip type when all of its ink fits behind an opaque rectangle.
 * Prepared layers are in paint order. An uncertain clip (rounded or turned),
 * a picture or a translucent ancestor cannot prove that the text is hidden.
 */
function coversAbove(frame: PreparedFrame) {
  const order = new Map<string, number>();
  const parents = new Map<string, { opaque: boolean; clip: Rect | undefined }>();
  const covers: { at: number; box: Rect }[] = [];
  for (const [key, { item, left, unseen }] of frame.layers) {
    if (left || unseen || !item.shown) continue;
    const at = order.size;
    order.set(key, at);
    const { shown, node } = item;
    const parent = shown.parent === null ? undefined : parents.get(shown.parent);
    const paint = layerPaint(frame.document, node);
    const square =
      shown.matrix[1] === 0 && shown.matrix[2] === 0 && paint.radii.every((radius) => radius === 0);
    const opaque = paint.opacity === 1 && (parent?.opaque ?? true);
    const box = parent?.clip ? overlap(shown.bounds, parent.clip) : shown.bounds;
    parents.set(key, {
      opaque: opaque && (!shown.clip || square),
      clip: shown.clip ? box : parent?.clip,
    });
    if (!opaque || !square) continue;
    const rectangle =
      node.type === 'shape'
        ? (node as { shape?: string }).shape === 'rectangle'
        : ['frame', 'component', 'instance', 'text'].includes(node.type);
    if (
      node.type === 'widget' ||
      (rectangle && paint.fills.some((fill) => fill.kind === 'solid' && fill.alpha === 1))
    )
      covers.push({ at, box });
  }
  const near = nearby(covers, (cover) => cover.box);
  return (item: SceneItem, ink: Rect) => {
    const at = order.get(item.key);
    if (at === undefined || !covers.length) return false;
    return near(ink).some(
      ({ at: layer, box }) =>
        layer > at &&
        ink.x >= box.x &&
        ink.y >= box.y &&
        ink.x + ink.width <= box.x + box.width &&
        ink.y + ink.height <= box.y + box.height,
    );
  };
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
  const covered = coversAbove(frame);
  for (const entry of reading) {
    const item = frame.layers.get(entry.layer)?.item;
    if (!item) continue;
    if (entry.kind === 'widget') {
      const { width, height, matrix } = item.shown;
      const own = placeholderSize(width, height);
      // The SVG centres its label without clipping it to the placeholder.
      // Allow a wide glyph per character when proving a widget is hidden.
      const w = Math.max(width, [...entry.text].length * own * 1.5);
      const h = Math.max(height, 2 * own);
      const label = mapped(matrix, {
        x: (width - w) / 2,
        y: (height - h) / 2,
        width: w,
        height: h,
      });
      if (own < size && !covered(item, label)) {
        size = own;
        from = 0;
        to = entry.text.length;
        words = entry.text;
      }
    }
    if (entry.kind !== 'text' || !item.text) continue;
    for (const line of item.text.lines) {
      let extending = false;
      for (const fragment of line.fragments) {
        if (fragment.tab || fragment.gap || fragment.shaped.trim() === '') continue;
        const own = fragment.style.fontSize;
        if (
          own > size ||
          (own === size && !extending) ||
          (fragment.style.color && parseColor(fragment.style.color)?.alpha === 0)
        ) {
          extending = false;
          continue;
        }
        if (item.shown) {
          const lean = fragment.style.italic ? own / 4 : 0;
          const top = fragment.ink ? line.baseline - fragment.ink.above : item.text.ink.top;
          const bottom = fragment.ink ? line.baseline + fragment.ink.below : item.text.ink.bottom;
          const ink = mapped(item.shown.matrix, {
            x: fragment.x - lean,
            y: top,
            width: fragment.width + 2 * lean,
            height: bottom - top,
          });
          if (covered(item, ink)) {
            extending = false;
            continue;
          }
        }
        if (own < size) {
          size = own;
          from = fragment.start;
          to = fragment.end;
          words = entry.text;
          extending = true;
        } else if (extending) {
          from = Math.min(from, fragment.start);
          to = Math.max(to, fragment.end);
        }
      }
    }
  }
  return Number.isFinite(size) ? { size, text: quotable(words.slice(from, to)) } : undefined;
}
