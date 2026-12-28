/**
 * The `.akdesign` document: AK's own source format for freeform design work.
 *
 * The file is canonical and typed. It carries no raw HTML, CSS or script, no
 * compiler output, and no view state or selection. Browser-safe: no Node
 * built-ins anywhere under `src/design/`.
 */

export const DESIGN_FORMAT = 'akdesign';
export const DESIGN_VERSION = 1;
export const DESIGN_EXTENSION = '.akdesign';

/** A literal value or a reference to a document token. */
export type TokenRef = { token: string };
export type ColorValue = string | TokenRef;
export type NumberValue = number | TokenRef;

export interface Point {
  x: number;
  y: number;
}

export interface GradientStop {
  at: number;
  color: ColorValue;
}

export type Paint =
  | { kind: 'solid'; color: ColorValue; opacity?: number }
  | {
      kind: 'linear' | 'radial';
      stops: GradientStop[];
      from?: Point;
      to?: Point;
      opacity?: number;
    };

export interface Stroke {
  paint: Paint;
  width: NumberValue;
  align?: 'inside' | 'center' | 'outside';
  dash?: number[];
  cap?: 'butt' | 'round' | 'square';
  join?: 'miter' | 'round' | 'bevel';
}

export interface Shadow {
  x: number;
  y: number;
  blur: number;
  spread?: number;
  color: ColorValue;
  inset?: boolean;
}

export interface TextStyle {
  fontFamily?: string | TokenRef;
  fontSize?: NumberValue;
  fontWeight?: NumberValue;
  italic?: boolean;
  /** Multiple of the font size. */
  lineHeight?: NumberValue;
  /** In pixels. */
  letterSpacing?: NumberValue;
  color?: ColorValue;
  decoration?: 'none' | 'underline' | 'strikethrough';
}

/** A styled range of `text`, in UTF-16 code units. Runs are ordered and do not overlap. */
export interface TextRun {
  start: number;
  end: number;
  textStyle: TextStyle;
  /** Link target of this range: a relative path, `#anchor`, or an http, https or mailto URL. */
  href?: string;
}

export type LockAspect = 'content' | 'style' | 'geometry' | 'motion';
export const LOCK_ASPECTS: readonly LockAspect[] = ['content', 'style', 'geometry', 'motion'];
export type Locks = Partial<Record<LockAspect, true>>;

/** How a layer follows its parent's resize. */
export interface Constraints {
  horizontal?: 'left' | 'right' | 'left-right' | 'center' | 'scale';
  vertical?: 'top' | 'bottom' | 'top-bottom' | 'center' | 'scale';
}

/** Auto-layout of a container's children. The layout engine owns the semantics. */
export interface LayoutContainer {
  mode: 'row' | 'column';
  gap?: NumberValue;
  padding?: NumberValue | [number, number, number, number];
  align?: 'start' | 'center' | 'end' | 'stretch';
  justify?: 'start' | 'center' | 'end' | 'space-between';
  wrap?: boolean;
}

/** A child's sizing inside an auto-layout parent. */
export interface LayoutItem {
  width?: 'fixed' | 'fill' | 'hug';
  height?: 'fixed' | 'fill' | 'hug';
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  /** Takes the child out of the flow and keeps its own coordinates. */
  absolute?: boolean;
}

export interface Motion {
  /** A recipe name from the motion registry; unknown names are a renderer concern. */
  recipe: string;
  delayMs?: number;
  durationMs?: number;
}

/** A prototype navigation edge. Links may form loops. */
export interface PrototypeLink {
  on: 'click' | 'hover';
  /** Also the static destination of back and close when there is no history. */
  to: string;
  action?: 'navigate' | 'overlay' | 'back' | 'close';
  transition?: 'instant' | 'dissolve' | 'slide-left' | 'slide-right';
  /** Public, accessible action name. Layer names remain private. */
  label?: string;
}

export interface NodeBase {
  id: string;
  name?: string;
  /** Position in the parent's coordinate space (the canvas for top-level nodes). */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Degrees clockwise around the box centre. */
  rotation?: number;
  flipX?: boolean;
  flipY?: boolean;
  opacity?: number;
  hidden?: boolean;
  locks?: Locks;
  fills?: Paint[];
  strokes?: Stroke[];
  radius?: NumberValue | [number, number, number, number];
  shadows?: Shadow[];
  constraints?: Constraints;
  layoutItem?: LayoutItem;
  motion?: Motion;
  links?: PrototypeLink[];
  /**
   * The role of this layer inside a definition. Variants and library releases
   * match layers by it, so an override follows its layer when ids differ.
   */
  part?: string;
}

export interface ContainerFields {
  /** Ordered child ids, back to front. */
  children: string[];
}

export interface ArtboardNode extends NodeBase, ContainerFields {
  type: 'artboard';
  layout?: LayoutContainer;
  clip?: boolean;
}
export interface FrameNode extends NodeBase, ContainerFields {
  type: 'frame';
  layout?: LayoutContainer;
  clip?: boolean;
}
export interface GroupNode extends NodeBase, ContainerFields {
  type: 'group';
}
export interface ComponentNode extends NodeBase, ContainerFields {
  type: 'component';
  layout?: LayoutContainer;
  clip?: boolean;
  variant?: Variant;
}
/** One member of a variant set: definitions that differ along named axes. */
export interface Variant {
  set: string;
  values: Array<{ axis: string; value: string }>;
}
export interface TextNode extends NodeBase {
  type: 'text';
  text: string;
  textStyle?: TextStyle;
  runs?: TextRun[];
  align?: 'left' | 'center' | 'right' | 'justify';
  verticalAlign?: 'top' | 'middle' | 'bottom';
}
export interface ShapeNode extends NodeBase {
  type: 'shape';
  shape: 'rectangle' | 'ellipse' | 'line' | 'polygon' | 'star';
  /** Corner count for `polygon` and `star`. */
  sides?: number;
  /** Inner radius of a `star` as a fraction of the outer one. */
  ratio?: number;
}
export interface PathPoint extends Point {
  /** Incoming and outgoing Bézier handles, relative to the node box origin. */
  in?: Point;
  out?: Point;
  /** How an editor keeps the two handles; absent is `corner`. Drawing ignores it. */
  kind?: 'corner' | 'smooth' | 'symmetric';
}
export interface Subpath {
  closed: boolean;
  points: PathPoint[];
}
export interface PathNode extends NodeBase {
  type: 'path';
  subpaths: Subpath[];
  fillRule?: 'nonzero' | 'evenodd';
}
export interface ImageNode extends NodeBase {
  type: 'image';
  asset: string;
  fit?: 'fill' | 'contain' | 'cover';
  /** Fractions of the source image. */
  crop?: { x: number; y: number; width: number; height: number };
  alt?: string;
}
/** Fields of a definition node an instance may replace. */
export type Override = Partial<
  Pick<TextNode, 'text' | 'textStyle' | 'runs'> &
    Pick<ImageNode, 'asset' | 'alt'> &
    Pick<NodeBase, 'fills' | 'strokes' | 'opacity' | 'hidden'>
>;
export const OVERRIDE_FIELDS: readonly string[] = [
  'text',
  'textStyle',
  'runs',
  'asset',
  'alt',
  'fills',
  'strokes',
  'opacity',
  'hidden',
];
export interface InstanceNode extends NodeBase {
  type: 'instance';
  /** Id of a `component` node in this document. */
  component: string;
  /** Keyed by the id of a node inside the definition. */
  overrides?: Record<string, Override>;
  /** Overrides of layers inside instances that the definition holds. */
  nested?: PathOverride[];
  /**
   * Overrides whose layer the definition no longer has. Kept so that they come
   * back when the layer does; nothing draws them.
   */
  orphaned?: PathOverride[];
}
/** `at` is a definition layer id, or `<instance id>/.../<layer id>` through nested instances. */
export interface PathOverride {
  at: string;
  override: Override;
}
/**
 * A typed reference to content owned by a Page Spec, a document or a deck.
 * The design holds only the pointer (and optionally a still picture of it), so
 * the content has one writable copy.
 */
export interface WidgetNode extends NodeBase {
  type: 'widget';
  ref: {
    kind: 'page-spec' | 'doc' | 'slides';
    /** Relative file name or document id; never a URL. */
    document: string;
    /** Id of the block or slide inside it. */
    block: string;
  };
  /** Asset shown when the source is not available. */
  preview?: string;
}

export type KnownNode =
  | ArtboardNode
  | FrameNode
  | GroupNode
  | ComponentNode
  | TextNode
  | ShapeNode
  | PathNode
  | ImageNode
  | InstanceNode
  | WidgetNode;
export type NodeType = KnownNode['type'];

/** A node type this version does not know. It is kept verbatim and is always locked. */
export interface UnknownNode extends NodeBase {
  type: string;
  children?: string[];
  [key: string]: unknown;
}

export type DesignNode = KnownNode | UnknownNode;

export type TokenType = 'color' | 'number' | 'font';
/** A token holds a literal or points at another token of the same type. */
export interface Token {
  type: TokenType;
  value: string | number | TokenRef;
  /** Values that replace `value` while the design is in that mode. */
  modes?: Record<string, string | number | TokenRef>;
}

/** Licence of shared material, as its publisher states it. */
export interface LibraryLicense {
  spdx?: string;
  name?: string;
  holder?: string;
  url?: string;
}

/** Components a library borrowed from another one, under that library's terms. */
export interface LibraryNotice {
  library: string;
  release: number;
  license?: LibraryLicense;
  provenance?: { source?: string; author?: string };
  components: string[];
}

/**
 * A library this design has taken definitions from: which release, and the hash
 * of each entry as it was taken. The definitions themselves are ordinary
 * components, tokens and assets of the design, so it opens without the library.
 */
export interface LibraryUse {
  id: string;
  release: number;
  /** Of the library content, not of the file text. */
  sha256: string;
  name?: string;
  pinned?: boolean;
  license?: LibraryLicense;
  provenance?: { source?: string; author?: string };
  /** The release in use before the last update or rollback. */
  previous?: {
    release: number;
    sha256: string;
    /** Assets the update put in the design. */
    brought?: string[];
    /** Tokens the update put in the design. */
    added?: string[];
    /** Tokens the library did not hold before the update. */
    claimed?: string[];
    /** Tokens that already had the new value, which was not what the library had given. */
    own?: string[];
    /** Overrides the update brought out of being kept aside. */
    restored?: Array<{ id: string; at: string; fields: string[] }>;
    /** Definitions the design had already made like the new release. */
    matched?: string[];
    /** Definitions already under another id before the update, which keep it. */
    settled?: string[];
    /** Tokens the library held before the update and no longer does. */
    dropped?: string[];
    /** Tokens of the design's own that the update overwrote, as they were. */
    replaced?: Array<{ id: string; hash: string }>;
    /** Assets the update changed or took out, as they were. */
    lost?: Array<{ id: string; hash: string }>;
    /** Links the update dropped because what they opened left, as they were. */
    unlinked?: Array<{ id: string; links: PrototypeLink[] }>;
    /** Remembered places the update used up or forgot. */
    unplaced?: Array<{ id: string; x: number; y: number; index?: number }>;
  };
  /** Root ids of the components taken on request; absent when all were taken. */
  selection?: string[];
  components: Array<{ id: string; hash: string }>;
  /** Locks the library set on its layers, apart from the ones made here. */
  locks?: Array<{ id: string; locks: Locks }>;
  /** Where a definition a release removed had been put, for when it returns. */
  placed?: Array<{ id: string; x: number; y: number; index?: number }>;
  /** The design's mode, which a release cleared and going back chooses again. */
  clearedMode?: string;
  /** Content this library carries that is under another library's licence. */
  notices?: LibraryNotice[];
  tokens: Array<{ name: string; hash: string }>;
  assets: Array<{ id: string; hash: string }>;
}

export interface Asset {
  mime: string;
  /** SHA-256 of the decoded bytes, lowercase hex. */
  sha256: string;
  /** Decoded length in bytes. */
  size: number;
  /** Base64 bytes. Absent when a package stores the file beside the manifest. */
  data?: string;
  /** Display or file name; text does not find a font by it. */
  name?: string;
  /** Font assets only, and required there: the family that `textStyle.fontFamily` names. */
  family?: string;
  /** Font assets only: one weight, or the range a variable font covers. */
  weight?: FontWeight;
  /** Font assets only. */
  fontStyle?: FontStyle;
}

export type FontWeight = number | [lowest: number, highest: number];
export type FontStyle = 'normal' | 'italic';

export interface DesignDocument {
  format: typeof DESIGN_FORMAT;
  version: typeof DESIGN_VERSION;
  id: string;
  name?: string;
  /** Ordered ids of the top-level nodes on the canvas, back to front. */
  children: string[];
  /** Every node of the document, by id. Each id is listed by exactly one parent. */
  nodes: Record<string, DesignNode>;
  tokens?: Record<string, Token>;
  assets?: Record<string, Asset>;
  /** The token mode the design is drawn in; absent is each token's `value`. */
  mode?: string;
  libraries?: LibraryUse[];
}
