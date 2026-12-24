/**
 * The deck document: the canonical, versioned source of a presentation.
 *
 * A deck is its own top-level document kind (`kind: deck`); Page Specs are
 * untouched by it. It is typed data only: no HTML, CSS or script, and every
 * picture is an embedded `asset:<id>`.
 */

import type { NumberMarks } from '../data/number-marks.js';
import type { InlineSpan } from '../inline-text.js';
import type { Frame } from './stage.js';

export const DECK_VERSION = 1;

export const OBJECT_TYPES = ['text', 'image', 'shape', 'table', 'chart', 'block'] as const;
export type DeckObjectType = (typeof OBJECT_TYPES)[number];

export const SHAPE_KINDS = ['rect', 'round-rect', 'ellipse', 'triangle', 'line', 'arrow'] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number];

export const CHART_KINDS = ['column', 'bar', 'line', 'area', 'pie', 'doughnut'] as const;
export type ChartKind = (typeof CHART_KINDS)[number];

/** Theme colour roles. A deck never carries a literal colour outside `theme`. */
export const COLOR_ROLES = [
  'text',
  'muted',
  'accent',
  'accent-contrast',
  'background',
  'surface',
  'border',
  'info',
  'success',
  'warning',
  'danger',
] as const;
export type ColorRole = (typeof COLOR_ROLES)[number];

/** What a lock protects from editing operations. */
export const LOCK_KINDS = ['content', 'geometry', 'motion'] as const;
export type LockKind = (typeof LOCK_KINDS)[number];

export const TEXT_ALIGNS = ['left', 'center', 'right'] as const;
export type TextAlign = (typeof TEXT_ALIGNS)[number];

export type RichText = string | InlineSpan[];

export interface ListItem {
  text: RichText;
  /** Indent level, 0 to 4. */
  level?: number;
}

interface ObjectBase {
  id?: string;
  /** A slot of the slide's layout; omitted, the layout assigns one. */
  slot?: string;
  /** Geometry override; each given field replaces the slot's value. */
  frame?: Partial<Frame>;
  /** 0 or omitted: visible at once. N: appears on the Nth click. */
  step?: number;
  hidden?: boolean;
  locks?: LockKind[];
}

export interface TextStyleOverride {
  fontSize?: number;
  align?: TextAlign;
  color?: ColorRole;
}

export interface TextObject extends ObjectBase, TextStyleOverride {
  type: 'text';
  /** Paragraphs separated by newlines, or typed inline spans. */
  text?: RichText;
  /** A bulleted list instead of `text`. */
  items?: (RichText | ListItem)[];
}

export interface ImageObject extends ObjectBase {
  type: 'image';
  /** `asset:<id>`; omitted, a placeholder is shown. */
  src?: string;
  alt?: string;
  fit?: 'contain' | 'cover';
}

export interface ShapeObject extends ObjectBase, TextStyleOverride {
  type: 'shape';
  shape: ShapeKind;
  fill?: ColorRole | 'none';
  stroke?: ColorRole | 'none';
  strokeWidth?: number;
  text?: RichText;
  alt?: string;
}

export interface TableObject extends ObjectBase {
  type: 'table';
  columns: string[];
  rows: (string | number)[][];
  alt?: string;
}

export interface ChartSeries {
  name: string;
  values: number[];
}

export interface ChartObject extends ObjectBase {
  type: 'chart';
  chart: ChartKind;
  categories: string[];
  series: ChartSeries[];
  title?: string;
  alt?: string;
  /**
   * The marks of the deck's language, added when the deck is resolved. Not part
   * of the schema, so a deck cannot write it.
   */
  marks?: NumberMarks;
}

/** A Page Spec block (a widget), validated by the page registry. */
export interface BlockObject extends ObjectBase {
  type: 'block';
  block: Record<string, unknown>;
  alt?: string;
}

export type DeckObject =
  | TextObject
  | ImageObject
  | ShapeObject
  | TableObject
  | ChartObject
  | BlockObject;

export interface Slide {
  id?: string;
  layout: string;
  /** Back-to-front paint order. */
  objects?: DeckObject[];
  /** Private speaker notes. */
  notes?: string;
  /** Target speaking time in seconds. */
  duration?: number;
  hidden?: boolean;
  background?: ColorRole;
  /** Object ids in the order assistive technology reads them. */
  readingOrder?: string[];
}

export interface DeckDocument {
  kind: 'deck';
  version: typeof DECK_VERSION;
  meta: { title: string; description?: string; lang?: string; author?: string };
  /** A theme preset name, or typed token overrides, as in a Page Spec. */
  theme?: string | Record<string, unknown>;
  assets?: Record<string, unknown>;
  slides: Slide[];
}
