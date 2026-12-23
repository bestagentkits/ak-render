/**
 * The flexbox form of a resolved layout, for HTML output. Values are numbers
 * and fixed keywords only, never text from the document. Where a browser's
 * flexbox cannot say what the resolver does, resolved pixels are emitted
 * instead; `LAYOUT_LIMITS` names those places.
 */
import { finite, isUpright, rotatedSize, tidy } from '../geometry/index.js';
import type { ResolvedLayout, ResolvedNode } from './types.js';

export type CssDeclarations = Record<string, string>;

export interface LayerCss {
  style: CssDeclarations;
  /** A rotated layer in flow needs a box of its rotated size around it. */
  wrapper?: CssDeclarations;
}

/** Where HTML output is not the resolver's geometry, or only is in pixels. */
export const LAYOUT_LIMITS: readonly string[] = [
  'Text is measured by the browser, which may not match the injected measurement.',
  'A wrapping column and the widths of its items are emitted in pixels; a browser measures hugged heights.',
  'A wrapping column that hugs its width keeps the width of the lines at its authored or maximum height, even when its final height breaks other lines.',
  'A wrapping column does not re-wrap a stretched text that is wider than itself; it is emitted overflowing, in pixels.',
  'Rotated layers in flow are emitted at their resolved size and do not reflow.',
  'Layers outside auto layout are positioned in pixels and do not follow constraints.',
  'Filling layers with padding in a wrapping row are emitted in pixels.',
  'A stretched layer that sets the thickness of a hugged or wrapped line is emitted in pixels.',
];

const px = (value: number) => `${tidy(value, 4)}px`;

const KEYWORDS = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  stretch: 'flex-start',
  'space-between': 'space-between',
} as const;

function transform(node: ResolvedNode): string | undefined {
  const rotation = finite(node.node.rotation);
  const sx = node.node.flipX ? -1 : 1;
  const sy = node.node.flipY ? -1 : 1;
  if (rotation === 0 && sx === 1 && sy === 1) return undefined;
  return `rotate(${tidy(rotation)}deg) scale(${sx}, ${sy})`;
}

function container(node: ResolvedNode, style: CssDeclarations): void {
  const { layout } = node;
  if (!layout) return;
  const { top, right, bottom, left } = layout.padding;
  Object.assign(style, {
    display: 'flex',
    'flex-direction': layout.mode,
    'flex-wrap': layout.wrap ? 'wrap' : 'nowrap',
    'align-content': 'flex-start',
    'align-items': KEYWORDS[layout.align],
    'justify-content': KEYWORDS[layout.justify],
    gap: px(layout.gap),
    padding: `${px(top)} ${px(right)} ${px(bottom)} ${px(left)}`,
  });
}

function paddingAlong(node: ResolvedNode, axis: 'width' | 'height'): number {
  if (!node.layout) return 0;
  const { top, right, bottom, left } = node.layout.padding;
  return axis === 'width' ? left + right : top + bottom;
}

// Every filling layer of a container needs it, so the siblings are read once.
const fillPadding = new WeakMap<ResolvedNode, number>();

/** The widest padding of the layers that fill `parent` along its main axis. */
function widestPadding(
  resolved: ResolvedLayout,
  parent: ResolvedNode,
  main: 'width' | 'height',
): number {
  let found = fillPadding.get(parent);
  if (found === undefined) {
    found = 0;
    for (const child of parent.children) {
      const s = resolved.nodes.get(child) as ResolvedNode;
      if (s.inFlow && s.sizing[main] === 'fill') found = Math.max(found, paddingAlong(s, main));
    }
    fillPadding.set(parent, found);
  }
  return found;
}

/** Whether the size of `node` on `axis` comes, directly or not, from what is inside it. */
function sizedByContent(
  resolved: ResolvedLayout,
  node: ResolvedNode,
  axis: 'width' | 'height',
): boolean {
  if (node.sizing[axis] === 'hug') return true;
  const parent = node.parent === null ? undefined : resolved.nodes.get(node.parent);
  if (!node.inFlow || !parent?.layout) return false;
  const cross = parent.layout.mode === 'row' ? 'height' : 'width';
  const takes =
    node.sizing[axis] === 'fill' ||
    (axis === cross && parent.layout.align === 'stretch' && node.auto[axis]);
  return takes && (parent.layout.wrap || sizedByContent(resolved, parent, axis));
}

function flowItem(
  resolved: ResolvedLayout,
  node: ResolvedNode,
  parent: ResolvedNode,
  style: CssDeclarations,
): void {
  const layout = parent.layout as NonNullable<ResolvedNode['layout']>;
  const main = layout.mode === 'row' ? 'width' : 'height';
  const cross = layout.mode === 'row' ? 'height' : 'width';
  const content = (axis: 'width' | 'height') => (axis === 'width' ? 'max-content' : 'auto');
  style.position = 'relative';
  style.flex = '0 0 auto';
  // Flex items otherwise refuse to be smaller than their content.
  style['min-width'] = '0';
  style['min-height'] = '0';
  for (const axis of ['width', 'height'] as const) {
    const { min, max } = node.limits[axis];
    if (min > 0) style[`min-${axis}`] = px(min);
    if (Number.isFinite(max)) style[`max-${axis}`] = px(max);
  }
  if (layout.mode === 'column' && layout.wrap) {
    // A browser breaks such lines before it knows their widths, so widths are
    // given. A hugged height is left to it, measured at that width.
    style.width = px(node.width);
    style.height = node.sizing.height === 'hug' ? 'auto' : px(node.height);
    return;
  }
  if (node.sizing[main] === 'fill') {
    // A browser shares out what is left after padding, so equal bases that hold
    // the widest padding are needed for equal sizes. A wrapping row would break
    // its lines elsewhere with them, so it gets pixels.
    const base = widestPadding(resolved, parent, main);
    if (layout.wrap && base > 0) style[main] = px(node[main]);
    else style.flex = `1 1 ${base > 0 ? px(base) : '0'}`;
  } else style[main] = node.sizing[main] === 'hug' ? content(main) : px(node[main]);

  const stretched = layout.align === 'stretch' && node.auto[cross];
  if (stretched || node.sizing[cross] === 'fill') {
    // Where the line takes its thickness from its content, a browser would
    // count what is inside a layer that offers its authored size or nothing.
    const offers = layout.wrap || sizedByContent(resolved, parent, cross);
    const empty = !node.layout && node.node.type !== 'text';
    // A limit that stops the stretch leaves the layer where the container
    // aligns it, which `align-self: stretch` would not.
    const { min, max } = node.limits[cross];
    const held = node[cross] === max || (min > 0 && node[cross] === min);
    if (held || (offers && (node.sizing[cross] === 'fixed' || empty)))
      style[cross] = px(node[cross]);
    else {
      style['align-self'] = 'stretch';
      style[cross] = 'auto';
    }
  } else style[cross] = node.sizing[cross] === 'hug' ? content(cross) : px(node[cross]);
}

/** Declarations for one resolved layer; boxes are `border-box`. */
export function layerCss(resolved: ResolvedLayout, key: string): LayerCss | undefined {
  const node = resolved.nodes.get(key);
  if (!node) return undefined;
  const parent = node.parent === null ? undefined : resolved.nodes.get(node.parent);
  const style: CssDeclarations = { 'box-sizing': 'border-box' };
  const turn = transform(node);
  const rigid = node.inFlow && !isUpright(finite(node.node.rotation));
  let wrapper: CssDeclarations | undefined;
  if (rigid) {
    const outer = rotatedSize(node.width, node.height, finite(node.node.rotation));
    wrapper = {
      position: 'relative',
      flex: '0 0 auto',
      width: px(outer.width),
      height: px(outer.height),
    };
    Object.assign(style, {
      position: 'absolute',
      left: px((outer.width - node.width) / 2),
      top: px((outer.height - node.height) / 2),
      width: px(node.width),
      height: px(node.height),
    });
  } else if (node.inFlow && parent?.layout) {
    flowItem(resolved, node, parent, style);
  } else
    Object.assign(style, {
      position: 'absolute',
      left: px(node.x),
      top: px(node.y),
      width: px(node.width),
      height: px(node.height),
    });
  container(node, style);
  if (node.layout?.mode === 'column' && node.layout.wrap && !rigid) {
    // Browsers do not size a box to the lines of a wrapping column.
    Object.assign(style, { width: px(node.width), height: px(node.height), flex: '0 0 auto' });
    delete style['align-self'];
  }
  if (turn) style.transform = turn;
  if (node.clip) style.overflow = 'hidden';
  if (node.node.hidden === true) style.display = 'none';
  return wrapper ? { style, wrapper } : { style };
}
