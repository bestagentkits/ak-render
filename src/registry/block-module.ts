/**
 * Block modules: the unit a block group contributes to the registry.
 *
 * A module pairs a block definition with its renderer and its cross-field
 * checks, so one file owns everything one block type needs. A feature module
 * is the CSS, and optionally the runtime script, that a block declares through
 * `runtimeFeatures`; the compiler emits it only when a page uses the feature.
 */

import type { DataRow } from '../data/dataset-types.js';
import type { NumberMarks } from '../data/number-marks.js';
import type { DiagnosticBag } from '../diagnostics.js';
import type { IrNode } from '../ir.js';
import type { JsonValue } from '../json.js';
import type { RenderContext } from '../render/render-context.js';
import type { EmbeddedAsset } from '../spec/embedded-assets.js';
import type { BlockDefinition } from './roster.js';

/** Catalog grouping for discovery. Every block has exactly one category. */
export type BlockCategory =
  | 'layout'
  | 'content'
  | 'data'
  | 'interaction'
  | 'media'
  | 'showcase'
  | 'engineering'
  | 'product';

export const BLOCK_CATEGORIES: readonly BlockCategory[] = [
  'layout',
  'content',
  'data',
  'interaction',
  'media',
  'showcase',
  'engineering',
  'product',
];

/** What a module's `check` sees: the whole normalized document, read-only. */
export interface CheckContext {
  bag: DiagnosticBag;
  byId: ReadonlyMap<string, IrNode>;
  state: Record<string, JsonValue>;
  datasets: Record<string, DataRow[]>;
  registry: BlockRegistry;
  /** The spec's embedded files, for a block whose file must be valid to build. */
  assets: ReadonlyMap<string, EmbeddedAsset>;
}

/**
 * How the block editor treats a block type.
 *
 * - `direct`: edited in place as text (prose, lists, tables, code).
 * - `inspector`: shown as a preview and configured through property controls
 *   generated from the block's prop schema (KPIs, charts, timelines, media).
 * - `opaque`: kept as one locked unit the editor can move or remove but never
 *   opens (advanced layouts, diagrams, 3D, interactive widgets).
 */
export type EditingMode = 'direct' | 'inspector' | 'opaque';

/** Insert-menu groups, in menu order. */
export const AUTHORING_CATEGORIES = ['text', 'data', 'media', 'structure', 'advanced'] as const;
export type AuthoringCategory = (typeof AUTHORING_CATEGORIES)[number];

/**
 * Optional authoring metadata for the block editor. A module may declare it
 * next to its definition; core blocks are classified in
 * `src/registry/authoring.ts`, which also holds the fallback for a module that
 * declares none. It never changes what the compiler emits.
 */
export interface BlockAuthoring {
  editing: EditingMode;
  /** Insert-menu group; defaults from the block's catalog category. */
  category?: AuthoringCategory;
  /**
   * Offered in the insert menu. Needs `defaults` that validate on their own,
   * unless the editor builds the block itself (direct blocks, media files).
   */
  insertable?: boolean;
  /** Props a freshly inserted block starts with; must validate as a block. */
  defaults?: Record<string, JsonValue>;
  /**
   * Prop names the inspector shows, in order. Absent: every prop the inspector
   * can edit, in schema order. Props it does not show are kept as written.
   */
  inspect?: readonly string[];
}

export interface BlockModule {
  definition: BlockDefinition;
  /** Authoring metadata for the block editor; see `BlockAuthoring`. */
  authoring?: BlockAuthoring;
  render(node: IrNode, context: RenderContext): string;
  /** Cross-field checks; runs after normalization, in IR order. */
  check?(node: IrNode, context: CheckContext): void;
}

export interface FeatureModule {
  /** Kebab-case, unique across core and module features. */
  name: string;
  /** A substring that must appear in the emitted CSS exactly when the feature is used. */
  marker: string;
  /**
   * Token-driven CSS, emitted only when the feature is used. Animations sit
   * behind `(prefers-reduced-motion:no-preference)`.
   */
  css: string;
  /** ES5-style runtime code, like `runtime.ts`, and the call that wires it, e.g. `wireTables();`. */
  script?: {
    code: string;
    boot?: string;
    /** The same script for a page whose language writes figures with other marks. */
    localize?: (code: string, marks: NumberMarks) => string;
  };
  /** True when the feature announces changes and so needs the live region. */
  announces?: boolean;
  /**
   * Turns the feature on when a tag of the compiled body holds this markup, for
   * a sheet that only one variant or slot of a block needs. Authored text keeps
   * its quotes but can open no tag; an attribute value has its quotes escaped,
   * so a markup with a quote in it matches the compiler's own attributes only.
   */
  markup?: string;
}

export interface BlockGroup {
  name: string;
  blocks: readonly BlockModule[];
  features: readonly FeatureModule[];
}

/** The resolved set of blocks and features one compile uses. */
export interface BlockRegistry {
  /** Core definitions first, then each group's blocks in group order. */
  definitions: readonly BlockDefinition[];
  byType: ReadonlyMap<string, BlockDefinition>;
  /** Modules by block type; a type without a module uses a core renderer. */
  modules: ReadonlyMap<string, BlockModule>;
  /** Module features in group order. */
  features: readonly FeatureModule[];
}
