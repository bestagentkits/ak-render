/**
 * Authored layout intent to absolute geometry. One pure, deterministic pass
 * over the design: widths are settled top-down, then heights, so nothing is
 * iterated to convergence. The document is never written.
 *
 * Widths come first because text height depends on width. Intrinsic (hugged)
 * sizes are computed bottom-up on demand and remembered.
 */
import { DESIGN_LIMITS } from '../../design/limits.js';
import {
  type ExpandedNode,
  type ExpansionCache,
  expandNode,
  resolveToken,
  resolveTokens,
} from '../../design/resolve.js';
import { nodeOf } from '../../design/tree.js';
import type {
  DesignDocument,
  DesignNode,
  LayoutContainer,
  LayoutItem,
  LockAspect,
  NumberValue,
  TextNode,
} from '../../design/types.js';
import { LOCK_ASPECTS } from '../../design/types.js';
import {
  boundsOf,
  boxMatrix,
  finite,
  IDENTITY,
  isUpright,
  type Matrix,
  multiply,
  rotatedSize,
  tidy,
} from '../geometry/index.js';
import { constrain, horizontalAnchor, reanchor, verticalAnchor } from './constraints.js';
import { expansionCheck } from './expansion.js';
import { breakLines, clamp, distribute, EPSILON, justifyLine, type Limits } from './flex.js';
import type {
  Axis,
  LayoutDiagnostic,
  LayoutOverride,
  MeasureText,
  OverrideReason,
  ResolvedFlex,
  ResolvedLayout,
  ResolvedNode,
  SizeMode,
  TextMetrics,
} from './types.js';

interface Item {
  key: string;
  node: DesignNode;
  parent: Item | undefined;
  children: Item[];
  layout: ResolvedFlex | undefined;
  clip: boolean;
  inFlow: boolean;
  /** Rotated off the axes: flow treats it as a fixed block. */
  rigid: boolean;
  /** Authored size the children's coordinates refer to. */
  refWidth: number;
  refHeight: number;
  modeWidth: SizeMode;
  modeHeight: SizeMode;
  /** No explicit `fixed`, so a stretching parent may resize it. */
  autoWidth: boolean;
  autoHeight: boolean;
  limitWidth: Limits;
  limitHeight: Limits;
  hidden: boolean;
  locks: ReadonlySet<LockAspect>;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Set once the height is settled, which is when a wrapping column knows where it breaks. */
  assignedHeight?: number;
  hugWidth?: number;
  hugHeight?: number;
  /** Width the subtree has been laid out for. */
  laidWidth?: number;
  stretchedWidth?: boolean;
  stretchedHeight?: boolean;
  measured?: Map<number | null, TextMetrics>;
  line?: number;
  wrapped?: Map<number, Wrapped>;
}

/** Lines of a wrapping column and how wide each is. */
interface Wrapped {
  lines: Array<[number, number]>;
  thickness: number[];
  /** The longest line, without padding. */
  height: number;
}

const NO_LOCKS: ReadonlySet<LockAspect> = new Set();
const KNOWN = new Set([
  'artboard',
  'frame',
  'group',
  'component',
  'text',
  'shape',
  'path',
  'image',
  'instance',
  'widget',
]);

/** A node's own locks plus `inherited`. A layer of an unknown type without locks holds them all. */
function locksOf(node: DesignNode, inherited: ReadonlySet<LockAspect>): ReadonlySet<LockAspect> {
  const own = node.locks
    ? (Object.keys(node.locks) as LockAspect[])
    : KNOWN.has(node.type)
      ? []
      : LOCK_ASPECTS;
  return own.length === 0 ? inherited : new Set([...inherited, ...own]);
}

class Resolver {
  readonly diagnostics: LayoutDiagnostic[] = [];
  dropped = 0;

  constructor(
    private readonly doc: DesignDocument,
    private readonly measure: MeasureText,
  ) {}

  report(diagnostic: LayoutDiagnostic): void {
    if (this.diagnostics.length < DESIGN_LIMITS.diagnostics) this.diagnostics.push(diagnostic);
    else this.dropped += 1;
  }

  private warn(
    code: LayoutDiagnostic['code'],
    nodeId: string,
    message: string,
    more: Partial<LayoutDiagnostic> = {},
  ): void {
    this.report({ code, severity: 'warning', nodeId, message, ...more });
  }

  private length(value: NumberValue | undefined, key: string, what: string): number {
    if (value === undefined) return 0;
    const literal = typeof value === 'object' ? resolveToken(this.doc, value.token) : value;
    if (typeof literal === 'number' && Number.isFinite(literal) && literal >= 0)
      return finite(literal);
    this.warn('LAYOUT_TOKEN', key, `${what} is not a number of zero or more`, { applied: '0' });
    return 0;
  }

  private flex(layout: LayoutContainer | undefined, key: string): ResolvedFlex | undefined {
    if (!layout || (layout.mode !== 'row' && layout.mode !== 'column')) return undefined;
    const raw = layout.padding;
    const [top, right, bottom, left] = Array.isArray(raw) ? raw : [raw, raw, raw, raw];
    return {
      mode: layout.mode,
      gap: this.length(layout.gap, key, 'gap'),
      padding: {
        top: this.length(top, key, 'padding'),
        right: this.length(right, key, 'padding'),
        bottom: this.length(bottom, key, 'padding'),
        left: this.length(left, key, 'padding'),
      },
      align: layout.align ?? 'start',
      justify: layout.justify ?? 'start',
      wrap: layout.wrap === true,
    };
  }

  private limits(item: LayoutItem, axis: Axis, key: string): Limits {
    const [lo, hi] =
      axis === 'width' ? [item.minWidth, item.maxWidth] : [item.minHeight, item.maxHeight];
    const min = lo === undefined ? 0 : Math.max(0, finite(lo));
    const max =
      hi === undefined ? Number.POSITIVE_INFINITY : Math.max(0, finite(hi, Number.MAX_VALUE));
    if (min > max)
      this.warn('LAYOUT_MIN_MAX', key, `the minimum ${axis} is above the maximum`, {
        axis,
        applied: 'the minimum',
      });
    return { min, max };
  }

  /** Settle a sizing mode: parents are settled first, so a cycle is found here. */
  private sizing(
    item: Item,
    axis: Axis,
    requested: SizeMode | undefined,
    hugs: boolean,
    absolute: boolean,
  ): SizeMode {
    const ignored = (why: string): SizeMode => {
      this.warn('LAYOUT_IGNORED', item.key, why, { axis, applied: 'fixed' });
      return 'fixed';
    };
    if (requested === 'hug')
      return hugs ? 'hug' : ignored('only auto layout containers and text can hug');
    if (requested !== 'fill') return 'fixed';
    const parent = item.parent;
    // A detached or hidden layer keeps its modes for when it returns to the flow.
    if (!item.inFlow) return absolute || item.hidden ? 'fixed' : ignored('fill needs auto layout');
    if (item.rigid) return ignored('a rotated layer cannot fill');
    if (parent && (axis === 'width' ? parent.modeWidth : parent.modeHeight) === 'hug') {
      const applied: SizeMode = hugs ? 'hug' : 'fixed';
      this.warn(
        'LAYOUT_CYCLE',
        item.key,
        `"${item.key}" fills the ${axis} that its parent "${parent.key}" hugs`,
        { otherId: parent.key, axis, applied },
      );
      return applied;
    }
    return 'fill';
  }

  build(expanded: ExpandedNode, parent: Item | undefined): Item {
    const { node, key } = expanded;
    const definition = node.type === 'instance' ? nodeOf(this.doc, node.component as string) : node;
    const shape = (definition ?? node) as DesignNode & {
      layout?: LayoutContainer;
      clip?: boolean;
    };
    const holds = shape.type === 'artboard' || shape.type === 'frame' || shape.type === 'component';
    // An instance sizes itself as its definition does unless it says otherwise.
    const own = node.layoutItem ?? {};
    const sizes: LayoutItem =
      node.type === 'instance' ? { ...shape.layoutItem, ...own } : { ...own };
    const absolute = own.absolute === true;
    const hidden = node.hidden === true || parent?.hidden === true;
    const item: Item = {
      key,
      node,
      parent,
      children: [],
      layout: holds ? this.flex(shape.layout, key) : undefined,
      clip: holds && shape.clip === true,
      inFlow: !!parent?.layout && !absolute && node.hidden !== true,
      rigid: !isUpright(finite(node.rotation)),
      refWidth: Math.max(0, finite(shape.width)),
      refHeight: Math.max(0, finite(shape.height)),
      modeWidth: 'fixed',
      modeHeight: 'fixed',
      autoWidth: sizes.width !== 'fixed',
      autoHeight: sizes.height !== 'fixed',
      limitWidth: this.limits(sizes, 'width', key),
      limitHeight: this.limits(sizes, 'height', key),
      hidden,
      locks: locksOf(node, parent?.locks ?? NO_LOCKS),
      x: finite(node.x),
      y: finite(node.y),
      width: 0,
      height: 0,
    };
    if (item.layout) {
      // An auto layout container is never smaller than its padding, as in CSS.
      const { top, right, bottom, left } = item.layout.padding;
      item.limitWidth.min = Math.max(item.limitWidth.min, left + right);
      item.limitHeight.min = Math.max(item.limitHeight.min, top + bottom);
    }
    const hugs = !!item.layout || node.type === 'text';
    item.modeWidth = this.sizing(item, 'width', sizes.width, hugs, absolute);
    item.modeHeight = this.sizing(item, 'height', sizes.height, hugs, absolute);
    for (const child of expanded.children) item.children.push(this.build(child, item));
    return item;
  }

  private text(item: Item, maxWidth: number | null): TextMetrics {
    item.measured ??= new Map();
    let found = item.measured.get(maxWidth);
    if (found) return found;
    const authored = {
      width: Math.max(0, finite(item.node.width)),
      height: Math.max(0, finite(item.node.height)),
    };
    try {
      const got = this.measure(resolveTokens(this.doc, item.node as TextNode), maxWidth);
      const ok = (n: number) => Number.isFinite(n) && n >= 0;
      if (ok(got.width) && ok(got.height))
        found = { ...got, width: finite(got.width), height: finite(got.height) };
      else {
        this.warn('LAYOUT_MEASURE', item.key, 'the text measurement is not a size', {
          applied: 'the authored size',
        });
        found = authored;
      }
    } catch (error) {
      this.warn(
        'LAYOUT_MEASURE',
        item.key,
        `the text could not be measured: ${error instanceof Error ? error.message : error}`,
        { applied: 'the authored size' },
      );
      found = authored;
    }
    item.measured.set(maxWidth, found);
    return found;
  }

  /**
   * The measurement at the laid-out width. A width hugged to the unwrapped text
   * is measured unwrapped, so rounding cannot break a line that fits.
   */
  private textAtWidth(item: Item): TextMetrics {
    const hugged = item.modeWidth === 'hug' && item.width === this.intrinsicWidth(item);
    return this.text(item, hugged ? null : item.width);
  }

  private cap(value: number, key: string): number {
    const capped = finite(value);
    if (capped !== value)
      this.warn('LAYOUT_BOUNDS', key, 'the computed size is past the limit', {
        applied: String(capped),
      });
    return capped;
  }

  /** The width the content wants. */
  private intrinsicWidth(item: Item): number {
    if (item.hugWidth !== undefined) return item.hugWidth;
    const layout = item.layout;
    let width = 0;
    if (layout) {
      const flow = item.children.filter((c) => c.inFlow);
      const { padding, gap } = layout;
      if (layout.mode === 'column' && layout.wrap) {
        const { lines, thickness } = this.wrapColumn(item, flow);
        for (const line of thickness) width += line;
        width += gap * Math.max(0, lines.length - 1);
      } else if (layout.mode === 'row') {
        for (const child of flow) width += this.wantedWidth(child);
        width += gap * Math.max(0, flow.length - 1);
      } else for (const child of flow) width = Math.max(width, this.wantedWidth(child));
      width += padding.left + padding.right;
    } else if (item.node.type === 'text') width = this.text(item, null).width;
    item.hugWidth = this.cap(width, item.key);
    return item.hugWidth;
  }

  /** What a flow child adds to the width its parent hugs. */
  private wantedWidth(child: Item): number {
    if (child.rigid) {
      this.ownSize(child);
      return this.outer(child).width;
    }
    const width =
      child.modeWidth === 'fixed' ? finite(child.node.width) : this.intrinsicWidth(child);
    return clamp(width, child.limitWidth);
  }

  /** The height the content wants at the widths already laid out. */
  private intrinsicHeight(item: Item): number {
    if (item.hugHeight !== undefined) return item.hugHeight;
    const layout = item.layout;
    let height = 0;
    if (layout) {
      const flow = item.children.filter((c) => c.inFlow);
      const { padding, gap } = layout;
      if (layout.mode === 'row') {
        const lines = this.rowLines(item, flow);
        for (const [from, to] of lines)
          height += flow.slice(from, to).reduce((max, c) => Math.max(max, this.wantedHeight(c)), 0);
        height += gap * Math.max(0, lines.length - 1);
      } else if (layout.wrap) {
        height = this.wrapColumn(item, flow).height;
      } else {
        for (const child of flow) height += this.wantedHeight(child);
        height += gap * Math.max(0, flow.length - 1);
      }
      height += padding.top + padding.bottom;
    } else if (item.node.type === 'text') height = this.textAtWidth(item).height;
    item.hugHeight = this.cap(height, item.key);
    return item.hugHeight;
  }

  /** What a flow child adds to the height its parent hugs, or to its line. */
  private wantedHeight(child: Item): number {
    if (child.rigid) return this.outer(child).height;
    // A layer that fills the length of a column asks for nothing of its own.
    if (child.modeHeight === 'fill' && child.parent?.layout?.mode === 'column')
      return clamp(0, child.limitHeight);
    const hugs =
      child.modeHeight === 'hug' ||
      (child.modeHeight === 'fill' && (!!child.layout || child.node.type === 'text'));
    return clamp(hugs ? this.intrinsicHeight(child) : finite(child.node.height), child.limitHeight);
  }

  /** Size a layer from itself alone: rotated layers and the items of a wrapping column. */
  private ownSize(item: Item): void {
    this.layoutWidth(
      item,
      clamp(
        item.modeWidth === 'hug' ? this.intrinsicWidth(item) : finite(item.node.width),
        item.limitWidth,
      ),
    );
    item.height = clamp(
      item.modeHeight === 'hug' ? this.intrinsicHeight(item) : finite(item.node.height),
      item.limitHeight,
    );
  }

  /** The axis-aligned box a layer takes in the flow. */
  private outer(item: Item): { width: number; height: number } {
    return item.rigid
      ? rotatedSize(item.width, item.height, finite(item.node.rotation))
      : { width: item.width, height: item.height };
  }

  private rowLines(item: Item, flow: Item[]): Array<[number, number]> {
    const layout = item.layout as ResolvedFlex;
    if (!layout.wrap) return flow.length > 0 ? [[0, flow.length]] : [];
    const inner = Math.max(0, item.width - layout.padding.left - layout.padding.right);
    return breakLines(
      flow.map((c) => (c.modeWidth === 'fill' ? clamp(0, c.limitWidth) : this.outer(c).width)),
      layout.gap,
      inner,
    );
  }

  private columnMain(child: Item): number {
    return child.modeHeight === 'fill' ? clamp(0, child.limitHeight) : this.outer(child).height;
  }

  /**
   * The lines of a wrapping column and the width of every child. It breaks at
   * the authored height. A hugging column stays on one line while that fits the
   * most it may take, and breaks there otherwise. A column that was since given
   * less than its lines need, by a stretch or a fill, breaks again at what it
   * was given. Its own hug height never breaks it: that height came from these
   * lines, measured with these sizes.
   */
  private wrapColumn(item: Item, flow: Item[]): Wrapped {
    const layout = item.layout as ResolvedFlex;
    const padding = layout.padding.top + layout.padding.bottom;
    const breakAt = (height: number) => this.breakColumn(item, flow, Math.max(0, height - padding));
    const hugs = item.modeHeight === 'hug';
    const undecided = hugs
      ? // A minimum above the maximum wins, as everywhere else.
        Math.max(item.limitHeight.max, item.limitHeight.min)
      : clamp(finite(item.node.height), item.limitHeight);
    const given = item.assignedHeight;
    if (hugs) {
      // One line, when that fits with the sizes it would be measured with.
      const whole = breakAt(Number.POSITIVE_INFINITY);
      const fits = whole.height + padding <= undecided + EPSILON;
      const open = fits ? whole : breakAt(undecided);
      // Its own height back again, or more room than that, changes no line.
      if (given === undefined) return open;
      if (given >= clamp(open.height + padding, item.limitHeight) - EPSILON) return open;
    }
    return breakAt(given ?? undecided);
  }

  /**
   * Break a column at `limit`. A child that fills or is stretched takes the
   * width of its line, so a height it hugs is measured again there, and the
   * lines are broken once more on the result. Remembered per limit, which also
   * keeps nested columns linear.
   */
  private breakColumn(item: Item, flow: Item[], limit: number): Wrapped {
    const layout = item.layout as ResolvedFlex;
    item.wrapped ??= new Map();
    const known = item.wrapped.get(limit);
    if (known) return known;
    for (const child of flow) this.ownSize(child);
    const natural = flow.map((c) => this.outer(c).width);
    const breaks = () =>
      breakLines(
        flow.map((c) => this.columnMain(c)),
        layout.gap,
        limit,
      );
    let lines = breaks();
    let thickness: number[] = [];
    for (let pass = 0; ; pass += 1) {
      thickness = lines.map(([from, to]) =>
        natural.slice(from, to).reduce((max, width) => Math.max(max, width), 0),
      );
      lines.forEach(([from, to], index) => {
        for (const child of flow.slice(from, to)) {
          child.stretchedWidth = !child.rigid && layout.align === 'stretch' && child.autoWidth;
          if (child.rigid || !(child.stretchedWidth || child.modeWidth === 'fill')) continue;
          this.layoutWidth(child, clamp(thickness[index] as number, child.limitWidth));
          if (child.modeHeight === 'hug')
            child.height = clamp(this.intrinsicHeight(child), child.limitHeight);
        }
      });
      if (pass > 0) break;
      const next = breaks();
      if (next.length === lines.length && next.every(([from], i) => from === lines[i]?.[0])) break;
      lines = next;
    }
    let height = 0;
    for (const [from, to] of lines) {
      let line = layout.gap * (to - from - 1);
      for (const child of flow.slice(from, to)) line += this.columnMain(child);
      height = Math.max(height, line);
    }
    const wrapped = { lines, thickness, height };
    item.wrapped.set(limit, wrapped);
    return wrapped;
  }

  /** Set the width of a layer and of everything whose width follows from it. */
  layoutWidth(item: Item, width: number): void {
    const next = this.cap(width, item.key);
    if (item.laidWidth === next) {
      item.width = next;
      return;
    }
    item.laidWidth = next;
    item.width = next;
    delete item.hugHeight;
    const layout = item.layout;
    const flow = layout ? item.children.filter((c) => c.inFlow) : [];
    if (layout) {
      const inner = Math.max(0, next - layout.padding.left - layout.padding.right);
      if (layout.mode === 'column' && layout.wrap) this.wrapColumn(item, flow);
      else if (layout.mode === 'column')
        for (const child of flow) {
          if (child.rigid) {
            this.ownSize(child);
            continue;
          }
          child.stretchedWidth = layout.align === 'stretch' && child.autoWidth;
          const wanted =
            child.stretchedWidth || child.modeWidth === 'fill'
              ? inner
              : child.modeWidth === 'hug'
                ? this.intrinsicWidth(child)
                : finite(child.node.width);
          this.layoutWidth(child, clamp(wanted, child.limitWidth));
        }
      else {
        for (const child of flow) {
          if (child.rigid) this.ownSize(child);
          else if (child.modeWidth !== 'fill')
            this.layoutWidth(
              child,
              clamp(
                child.modeWidth === 'hug' ? this.intrinsicWidth(child) : finite(child.node.width),
                child.limitWidth,
              ),
            );
        }
        for (const [from, to] of this.rowLines(item, flow)) {
          const line = flow.slice(from, to);
          const filling = line.filter((c) => c.modeWidth === 'fill');
          let free = inner - layout.gap * (line.length - 1);
          for (const child of line) if (child.modeWidth !== 'fill') free -= this.outer(child).width;
          const sizes = distribute(
            free,
            filling.map((c) => c.limitWidth),
          );
          filling.forEach((child, i) => {
            this.layoutWidth(child, sizes[i] as number);
          });
        }
      }
    }
    for (const child of item.children) {
      if (child.inFlow) continue;
      const anchor = horizontalAnchor(child.node.constraints);
      const span = constrain(
        anchor,
        { position: finite(child.node.x), size: Math.max(0, finite(child.node.width)) },
        item.refWidth,
        next,
      );
      const size = clamp(
        child.modeWidth === 'hug' ? this.intrinsicWidth(child) : span.size,
        child.limitWidth,
      );
      this.layoutWidth(child, size);
      child.x = finite(reanchor(anchor, span, child.width));
    }
  }

  /** Set the height of a layer, then place its children. Widths are final. */
  layoutHeight(item: Item, height: number): void {
    item.height = this.cap(height, item.key);
    item.assignedHeight = item.height;
    const layout = item.layout;
    if (layout) this.place(item, layout);
    for (const child of item.children) {
      if (!child.inFlow) {
        const anchor = verticalAnchor(child.node.constraints);
        const span = constrain(
          anchor,
          { position: finite(child.node.y), size: Math.max(0, finite(child.node.height)) },
          item.refHeight,
          item.height,
        );
        child.height = clamp(
          child.modeHeight === 'hug' ? this.intrinsicHeight(child) : span.size,
          child.limitHeight,
        );
        child.y = finite(reanchor(anchor, span, child.height));
      }
      this.layoutHeight(child, child.height);
    }
  }

  private place(item: Item, layout: ResolvedFlex): void {
    const row = layout.mode === 'row';
    const flow = item.children.filter((c) => c.inFlow);
    const { padding, gap, align, justify } = layout;
    const innerWidth = Math.max(0, item.width - padding.left - padding.right);
    const innerHeight = Math.max(0, item.height - padding.top - padding.bottom);
    const main = row ? innerWidth : innerHeight;
    const wrapped = !row && layout.wrap ? this.wrapColumn(item, flow) : undefined;
    const lines = row
      ? this.rowLines(item, flow)
      : wrapped
        ? wrapped.lines
        : flow.length > 0
          ? [[0, flow.length] as [number, number]]
          : [];
    let cross = row ? padding.top : padding.left;
    for (const [index, [from, to]] of lines.entries()) {
      const line = flow.slice(from, to);
      for (const child of line) child.line = index;
      // A line that does not wrap is as wide as the container, as in CSS.
      let thickness = row ? innerHeight : innerWidth;
      if (wrapped) thickness = wrapped.thickness[index] as number;
      else if (layout.wrap)
        thickness = line.reduce((max, c) => Math.max(max, this.wantedHeight(c)), 0);
      if (row)
        for (const child of line) {
          if (child.rigid) continue;
          child.stretchedHeight = align === 'stretch' && child.autoHeight;
          const wanted =
            child.stretchedHeight || child.modeHeight === 'fill'
              ? thickness
              : child.modeHeight === 'hug'
                ? this.intrinsicHeight(child)
                : finite(child.node.height);
          child.height = clamp(wanted, child.limitHeight);
        }
      else {
        const filling = line.filter((c) => c.modeHeight === 'fill');
        let free = main - gap * (line.length - 1);
        for (const child of line) {
          if (child.modeHeight === 'fill') continue;
          if (!child.rigid && !layout.wrap)
            child.height = clamp(
              child.modeHeight === 'hug' ? this.intrinsicHeight(child) : finite(child.node.height),
              child.limitHeight,
            );
          free -= this.outer(child).height;
        }
        const sizes = distribute(
          free,
          filling.map((c) => c.limitHeight),
        );
        filling.forEach((child, i) => {
          child.height = sizes[i] as number;
        });
      }
      let used = gap * (line.length - 1);
      for (const child of line) used += row ? this.outer(child).width : this.outer(child).height;
      const spread = justifyLine(justify, main - used, line.length, gap);
      let at = (row ? padding.left : padding.top) + spread.offset;
      for (const child of line) {
        const box = this.outer(child);
        const room = thickness - (row ? box.height : box.width);
        const shift = align === 'center' ? room / 2 : align === 'end' ? room : 0;
        // The layer turns about its centre, so it sits in the middle of its outer box.
        const left = row ? at : cross + shift;
        const top = row ? cross + shift : at;
        child.x = finite(left + (box.width - child.width) / 2);
        child.y = finite(top + (box.height - child.height) / 2);
        at += (row ? box.width : box.height) + spread.gap;
      }
      cross += thickness + gap;
    }
  }

  root(item: Item): void {
    this.layoutWidth(
      item,
      clamp(
        item.modeWidth === 'hug' ? this.intrinsicWidth(item) : finite(item.node.width),
        item.limitWidth,
      ),
    );
    this.layoutHeight(
      item,
      clamp(
        item.modeHeight === 'hug' ? this.intrinsicHeight(item) : finite(item.node.height),
        item.limitHeight,
      ),
    );
  }

  emit(item: Item, parent: Matrix, out: Map<string, ResolvedNode>): void {
    // Repeated ids only occur in a document that was never validated.
    if (out.has(item.key)) return;
    const box = {
      x: tidy(item.x),
      y: tidy(item.y),
      width: tidy(item.width),
      height: tidy(item.height),
    };
    const { rotation, flipX, flipY } = item.node;
    const matrix = multiply(
      parent,
      boxMatrix({
        ...box,
        rotation: rotation ?? 0,
        flipX: flipX === true,
        flipY: flipY === true,
      }),
    );
    const resolved: ResolvedNode = {
      key: item.key,
      node: item.node,
      parent: item.parent?.key ?? null,
      children: item.children.map((c) => c.key),
      ...box,
      matrix,
      bounds: boundsOf(matrix, box.width, box.height),
      inFlow: item.inFlow,
      ...(item.inFlow && item.line !== undefined ? { line: item.line } : {}),
      sizing: { width: item.modeWidth, height: item.modeHeight },
      auto: { width: item.autoWidth, height: item.autoHeight },
      limits: { width: item.limitWidth, height: item.limitHeight },
      hidden: item.hidden,
      locks: item.locks,
      clip: item.clip,
      overrides: overridesOf(item, box),
    };
    if (item.node.type === 'text') {
      const { lines } = this.textAtWidth(item);
      if (lines !== undefined) resolved.lines = lines;
    }
    if (item.layout) resolved.layout = item.layout;
    out.set(item.key, resolved);
    for (const child of item.children) this.emit(child, matrix, out);
  }
}

function overridesOf(
  item: Item,
  box: { x: number; y: number; width: number; height: number },
): LayoutOverride[] {
  const out: LayoutOverride[] = [];
  const sizeReason = (axis: Axis): OverrideReason => {
    const width = axis === 'width';
    const limits = width ? item.limitWidth : item.limitHeight;
    if (limits.min > 0 && Math.abs(box[axis] - limits.min) < EPSILON) return 'min';
    if (Math.abs(box[axis] - limits.max) < EPSILON) return 'max';
    if (width ? item.stretchedWidth : item.stretchedHeight) return 'stretch';
    const mode = width ? item.modeWidth : item.modeHeight;
    return mode === 'fixed' ? 'constraint' : mode;
  };
  const hugs = item.modeWidth === 'hug' || item.modeHeight === 'hug';
  for (const field of ['x', 'y', 'width', 'height'] as const) {
    const authored = finite(item.node[field]);
    if (Math.abs(authored - box[field]) < EPSILON) continue;
    const reason: OverrideReason =
      field === 'width' || field === 'height'
        ? sizeReason(field)
        : item.inFlow
          ? 'flow'
          : hugs
            ? 'hug'
            : 'constraint';
    const hugged =
      reason === 'stretch' && (field === 'width' ? item.modeWidth : item.modeHeight) === 'hug';
    out.push({ field, authored, resolved: box[field], reason, ...(hugged && { overHug: true }) });
  }
  return out;
}

const REASONS: Record<OverrideReason, string> = {
  flow: 'auto layout places it',
  fill: 'it fills the space left in its parent',
  stretch: 'its parent stretches it',
  hug: 'it hugs its content',
  min: 'its minimum size or padding holds it',
  max: 'its maximum size holds it',
  constraint: 'its constraint follows the size of its parent',
};

/** A sentence for a person or an agent: what is shown instead of the stored value, and why. */
export function explainOverride(override: LayoutOverride): string {
  const { field, authored, resolved, reason, overHug } = override;
  const why = overHug
    ? `${REASONS[reason]}, which overrides hug; set it to fixed to keep its size`
    : REASONS[reason];
  return `${field} is ${tidy(resolved, 2)}, not ${tidy(authored, 2)}: ${why}`;
}

const sources = new WeakMap<ResolvedLayout, DesignDocument>();

/** The document a layout from `resolveLayout` was resolved from, when known. */
export const sourceOf = (layout: ResolvedLayout): DesignDocument | undefined => sources.get(layout);

/**
 * Resolve every layer of `doc`, instances expanded. The document is read only,
 * and the same document and measurement always give the same result.
 */
export function resolveLayout(
  doc: DesignDocument,
  measure: MeasureText,
  cache?: ExpansionCache,
): ResolvedLayout {
  const resolver = new Resolver(doc, measure);
  const nodes = new Map<string, ResolvedNode>();
  const roots: string[] = [];
  // One budget for the layers of the whole call. A top-level layer too large or
  // too deep to expand takes nothing from it. The first one found costs one
  // wasted expansion; after that they are told apart without expanding.
  let fits: ((id: string) => boolean) | undefined;
  let spent = 0;
  for (const id of doc.children) {
    if (nodes.has(id)) continue;
    if (spent >= DESIGN_LIMITS.expandedNodes) {
      resolver.report({
        code: 'LAYOUT_BOUNDS',
        severity: 'error',
        nodeId: id,
        message: 'the design expands past the layer limit',
      });
      break;
    }
    const tooLarge = () =>
      resolver.report({
        code: 'LAYOUT_BOUNDS',
        severity: 'error',
        nodeId: id,
        message: 'the layers expand past the limit',
      });
    if (fits && !fits(id)) {
      tooLarge();
      continue;
    }
    const expanded = expandNode(doc, id, cache);
    if (!expanded.ok) {
      if (expanded.code === 'NOT_FOUND')
        resolver.report({
          code: 'LAYOUT_TARGET',
          severity: 'error',
          nodeId: id,
          message: expanded.message,
        });
      else {
        fits ??= expansionCheck(doc);
        tooLarge();
      }
      continue;
    }
    const item = resolver.build(expanded.root, undefined);
    resolver.root(item);
    const counted = nodes.size;
    resolver.emit(item, IDENTITY, nodes);
    spent += nodes.size - counted;
    roots.push(item.key);
  }
  const layout = {
    nodes,
    roots,
    diagnostics: resolver.diagnostics,
    droppedDiagnostics: resolver.dropped,
  };
  sources.set(layout, doc);
  return layout;
}
