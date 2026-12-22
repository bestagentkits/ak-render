/** Test helpers for the layout tests: a fake text measure, a design builder and a seeded PRNG. */

import type { MeasureText } from '../../src/canvas/layout/index.js';
import type { DesignDocument, DesignNode, TextNode } from '../../src/design/types.js';

/**
 * A character is half the font size wide, a line `lineHeight` (1.2) font sizes
 * tall, words wrap greedily and spaces take no width, which a browser can
 * reproduce exactly with one inline block per word.
 */
export const fakeMeasure: MeasureText = (node: TextNode, maxWidth) => {
  const size = typeof node.textStyle?.fontSize === 'number' ? node.textStyle.fontSize : 10;
  const factor = typeof node.textStyle?.lineHeight === 'number' ? node.textStyle.lineHeight : 1.2;
  const words = wordWidths(node.text, size);
  const lines: number[] = [];
  for (const word of words) {
    const last = lines.length - 1;
    if (last < 0 || (maxWidth !== null && (lines[last] as number) + word > maxWidth + 1e-6))
      lines.push(word);
    else lines[last] = (lines[last] as number) + word;
  }
  return { width: Math.max(0, ...lines), height: lines.length * size * factor, lines };
};

export const wordWidths = (text: string, fontSize: number) =>
  text
    .split(' ')
    .filter(Boolean)
    .map((word) => [...word].length * (fontSize / 2));

export type Spec = Partial<Record<string, unknown>> & { id: string; kids?: Spec[] };

/** A design from nested node specs. Frames are the default type when `kids` is given. */
export function design(...roots: Spec[]): DesignDocument {
  const nodes: Record<string, DesignNode> = {};
  const add = ({ kids, ...spec }: Spec): string => {
    const type = (spec.type as string | undefined) ?? (kids ? 'frame' : 'shape');
    const node: Record<string, unknown> = {
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      ...(type === 'shape' ? { shape: 'rectangle' } : {}),
      ...spec,
      type,
    };
    if (kids) node.children = kids.map(add);
    else if (['frame', 'group', 'component', 'artboard'].includes(type)) node.children = [];
    nodes[spec.id] = node as unknown as DesignNode;
    return spec.id;
  };
  return { format: 'akdesign', version: 1, id: 'd', children: roots.map(add), nodes };
}

export function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    // mulberry32
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)] as T;
  return { next, int, pick, chance: (p: number) => next() < p };
}

/**
 * A random nested design inside the part of the model flexbox can express:
 * rows and columns with every alignment and sizing mode, wrapping rows,
 * limits, rotated and hidden children, detached layers and text.
 */
export function randomDesign(seed: number): DesignDocument {
  const r = random(seed);
  let count = 0;
  const layout = (mode: 'row' | 'column') => ({
    mode,
    gap: r.int(0, 8),
    padding: [r.int(0, 6), r.int(0, 6), r.int(0, 6), r.int(0, 6)],
    align: r.pick(['start', 'center', 'end', 'stretch']),
    justify: r.pick(['start', 'center', 'end', 'space-between']),
    ...(mode === 'row' && r.chance(0.3) ? { wrap: true } : {}),
  });
  const node = (depth: number): Spec => {
    const id = `n${count++}`;
    const kind = depth < 3 && r.chance(0.4) ? 'frame' : r.chance(0.35) ? 'text' : 'shape';
    const item: Record<string, unknown> = {};
    for (const axis of ['width', 'height'] as const) {
      const mode = r.pick([undefined, undefined, 'fixed', 'fill', 'hug']);
      if (mode && (mode !== 'hug' || kind !== 'shape')) item[axis] = mode;
    }
    if (r.chance(0.15)) item.minWidth = r.int(10, 60);
    if (r.chance(0.15)) item.maxHeight = r.int(20, 80);
    if (r.chance(0.08)) item.absolute = true;
    const base: Spec = {
      id,
      type: kind,
      x: r.int(0, 40),
      y: r.int(0, 40),
      width: r.int(10, 120),
      height: r.int(10, 80),
      layoutItem: item,
    };
    if (r.chance(0.08)) base.rotation = r.pick([90, 180, 270, 30]);
    if (r.chance(0.04)) base.hidden = true;
    if (kind === 'text')
      base.text = Array.from({ length: r.int(1, 6) }, () => 'Việt'.slice(0, r.int(1, 4))).join(' ');
    if (kind === 'frame') {
      base.layout = layout(r.pick(['row', 'column']));
      base.kids = Array.from({ length: r.int(1, 4) }, () => node(depth + 1));
    }
    return base;
  };
  return design({
    id: 'root',
    type: 'frame',
    width: r.int(150, 500),
    height: r.int(150, 400),
    layout: layout(r.pick(['row', 'column'])),
    kids: Array.from({ length: r.int(2, 5) }, () => node(1)),
  });
}
