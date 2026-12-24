/** What the layout resolver takes and returns. Resolved values never go back into the document. */
import type { DesignNode, LockAspect, TextNode } from '../../design/types.js';
import type { Bounds, Matrix } from '../geometry/index.js';

export type SizeMode = 'fixed' | 'fill' | 'hug';
export type Axis = 'width' | 'height';

/** What a text measurement returns. `lines` is carried through untouched. */
export interface TextMetrics {
  width: number;
  height: number;
  lines?: unknown;
}

/**
 * Size of a text layer, supplied by the typography code. `node` has its token
 * references replaced by literals. `maxWidth` is `null` for unwrapped text.
 * It must be deterministic: the same arguments give the same result.
 */
export type MeasureText = (node: TextNode, maxWidth: number | null) => TextMetrics;

export type OverrideReason =
  /** Placed by the auto layout of the parent. */
  | 'flow'
  | 'fill'
  | 'stretch'
  | 'hug'
  | 'min'
  | 'max'
  /** Moved or resized because the parent's size differs from the authored one. */
  | 'constraint';

/** An auto layout with its token references and defaults filled in. */
export interface ResolvedFlex {
  mode: 'row' | 'column';
  gap: number;
  padding: { top: number; right: number; bottom: number; left: number };
  align: 'start' | 'center' | 'end' | 'stretch';
  justify: 'start' | 'center' | 'end' | 'space-between';
  wrap: boolean;
}

/** One authored number the resolved layout replaces, and why. */
export interface LayoutOverride {
  field: 'x' | 'y' | 'width' | 'height';
  authored: number;
  resolved: number;
  reason: OverrideReason;
  /** A stretching parent resized a layer that asks to hug. */
  overHug?: true;
}

export type LayoutCode =
  /** A child fills an axis its parent hugs. */
  | 'LAYOUT_CYCLE'
  /** A sizing mode that has no meaning where it is set. */
  | 'LAYOUT_IGNORED'
  | 'LAYOUT_MIN_MAX'
  | 'LAYOUT_MEASURE'
  | 'LAYOUT_TOKEN'
  | 'LAYOUT_BOUNDS'
  /** An edit was refused. */
  | 'LAYOUT_LOCKED'
  | 'LAYOUT_TARGET';

export interface LayoutDiagnostic {
  code: LayoutCode;
  severity: 'error' | 'warning';
  message: string;
  /** Key of the layer. */
  nodeId: string;
  /** Key of the other layer involved, such as the hugging parent of a cycle. */
  otherId?: string;
  axis?: Axis;
  /** What the resolver did instead. */
  applied?: string;
}

export interface ResolvedNode {
  /** The node id, or `<instance id>/<definition node id>` inside an instance. */
  key: string;
  /** The node as drawn, with instance overrides applied. Coordinates are authored. */
  node: DesignNode;
  parent: string | null;
  /** Paint order, back to front. */
  children: string[];
  /** Resolved box in the parent's space. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Box space into canvas space. */
  matrix: Matrix;
  /** Axis-aligned box on the canvas. */
  bounds: Bounds;
  /** Placed by the parent's auto layout. */
  inFlow: boolean;
  /** Which line of that auto layout holds the layer, from 0. Set only when `inFlow`. */
  line?: number;
  /** The auto layout of this container; for an instance, its definition's. */
  layout?: ResolvedFlex;
  /** Modes after ignored values and cycles are settled. */
  sizing: { width: SizeMode; height: SizeMode };
  /** Hidden itself or under a hidden layer. */
  hidden: boolean;
  /** No explicit `fixed`: a stretching parent may resize the layer. */
  auto: { width: boolean; height: boolean };
  /** Sizing limits; `max` may be infinite. */
  limits: { width: { min: number; max: number }; height: { min: number; max: number } };
  /** Lock aspects held by the layer or an ancestor. */
  locks: ReadonlySet<LockAspect>;
  /** Children are clipped to this box. */
  clip: boolean;
  /**
   * `lines` of the text measurement at the resolved width. They start at the top
   * of the layer: the measurement knows no height, so whoever draws them adds the
   * offset of `verticalAlign`, or sets the text again in the resolved box.
   */
  lines?: unknown;
  overrides: LayoutOverride[];
}

export interface ResolvedLayout {
  /** In tree order: parents before children, siblings back to front. */
  nodes: Map<string, ResolvedNode>;
  roots: string[];
  diagnostics: LayoutDiagnostic[];
  /** Diagnostics past the limit, which are counted and not listed. */
  droppedDiagnostics: number;
}
