/**
 * Authoring classification of every block type: how the block editor treats
 * it (`BlockAuthoring`). A block module may declare its own `authoring`; this
 * table classifies the core roster and every module that declares none, so
 * one place answers "can a person edit this, and how". The compiler never
 * reads it: classification changes the editor, not the page.
 *
 * - Direct: prose, lists, tables and code, edited in place.
 * - Inspector: KPIs, stats, charts, timelines, steps and media, configured
 *   through controls generated from the prop schema.
 * - Opaque: advanced layouts, diagrams, 3D, interactive and data-bound
 *   widgets, kept as locked units that can be moved, copied or removed.
 *
 * A test asserts that every registered type has an explicit entry, so a new
 * block cannot reach the editor unclassified.
 */

import type { JsonValue } from '../json.js';
import type {
  AuthoringCategory,
  BlockAuthoring,
  BlockCategory,
  BlockRegistry,
  EditingMode,
} from './block-module.js';

const direct = (category: AuthoringCategory, insertable = true): BlockAuthoring => ({
  editing: 'direct',
  category,
  insertable,
});
const inspector = (
  category: AuthoringCategory,
  extra: Omit<BlockAuthoring, 'editing' | 'category'> = {},
): BlockAuthoring => ({ editing: 'inspector', category, ...extra });
const opaque = (category: AuthoringCategory = 'advanced'): BlockAuthoring => ({
  editing: 'opaque',
  category,
  insertable: false,
});

const ITEMS = (items: JsonValue[]): Record<string, JsonValue> => ({ items });

/** Core blocks and modules without their own `authoring`. */
export const AUTHORING: Readonly<Record<string, BlockAuthoring>> = {
  // The page root is the document itself, never a block in the editor.
  page: opaque('structure'),

  // Direct: the editor's own schema has a node for each.
  section: direct('structure'),
  heading: direct('text'),
  text: direct('text'),
  'rich-text': direct('text', false),
  quote: direct('text'),
  code: direct('text'),
  callout: direct('text'),
  hero: direct('text', false),
  divider: direct('structure'),
  list: direct('text'),
  checklist: direct('text'),
  table: direct('data'),

  // Inspector: generated property controls over the prop schema.
  kpi: inspector('data', {
    insertable: true,
    defaults: {
      items: [
        { label: 'Revenue', value: '$1.2M', delta: '+8%', trend: 'up' },
        { label: 'Customers', value: '320', delta: '+12', trend: 'up' },
      ],
    },
    inspect: ['title', 'items'],
  }),
  stats: inspector('data', {
    insertable: true,
    defaults: ITEMS([
      { label: 'Users', value: '1,200' },
      { label: 'Uptime', value: '99.9%' },
    ]),
  }),
  chart: inspector('data', {
    insertable: true,
    defaults: {
      kind: 'bar',
      title: 'Quarterly results',
      labels: ['Q1', 'Q2', 'Q3', 'Q4'],
      series: [{ label: 'Revenue', values: [12, 18, 15, 22] }],
    },
    inspect: ['kind', 'title', 'description', 'labels', 'series'],
  }),
  timeline: inspector('data', {
    insertable: true,
    defaults: ITEMS([
      { when: '2026-01', title: 'Kick-off' },
      { when: '2026-03', title: 'Launch' },
    ]),
  }),
  steps: inspector('text', {
    insertable: true,
    defaults: ITEMS([{ title: 'Plan' }, { title: 'Build' }, { title: 'Ship' }]),
  }),
  progress: inspector('data', {
    insertable: true,
    defaults: { label: 'Progress', value: 40 },
  }),
  'key-value': inspector('data', {
    insertable: true,
    defaults: ITEMS([
      { key: 'Owner', value: 'Team' },
      { key: 'Status', value: 'Draft' },
    ]),
  }),
  alert: inspector('text', {
    insertable: true,
    defaults: { tone: 'info', title: 'Note', text: 'Write the message.' },
    inspect: ['tone', 'title', 'text'],
  }),
  badge: inspector('text', { insertable: false }),
  link: inspector('text', { insertable: false }),
  // Media: inserted from a local file, which the editor embeds in the spec.
  image: inspector('media', { insertable: true, inspect: ['alt', 'caption', 'width', 'height'] }),
  video: inspector('media', { insertable: true, inspect: ['title', 'caption', 'fallback'] }),
  audio: inspector('media', { insertable: true, inspect: ['title', 'caption', 'fallback'] }),

  // Opaque: kept whole. Layouts hold slots of other blocks.
  spacer: opaque('structure'),
  card: opaque('structure'),
  stack: opaque('structure'),
  grid: opaque('structure'),
  split: opaque('structure'),
  'grid-item': opaque('structure'),
  'sidebar-layout': opaque('structure'),
  'main-aside': opaque('structure'),
  'rail-layout': opaque('structure'),
  'editorial-layout': opaque('structure'),
  // Content and showcase blocks with rich, nested or styled items.
  kbd: opaque(),
  icon: opaque(),
  'card-grid': opaque(),
  comparison: opaque(),
  'risk-matrix': opaque(),
  toolbar: opaque(),
  marquee: opaque(),
  bento: opaque(),
  showcase: opaque(),
  cta: opaque(),
  pricing: opaque(),
  'feature-matrix': opaque(),
  testimonial: opaque(),
  'logo-cloud': opaque(),
  people: opaque(),
  calendar: opaque(),
  references: opaque(),
  gallery: opaque('media'),
  'annotated-image': opaque('media'),
  'before-after': opaque('media'),
  'publication-header': opaque(),
  story: opaque(),
  'digest-list': opaque(),
  'social-post': opaque(),
  'social-feed': opaque(),
  // Engineering widgets.
  'diagram-panel': opaque(),
  terminal: opaque(),
  'file-tree': opaque(),
  'diff-summary': opaque(),
  'code-review': opaque(),
  kanban: opaque(),
  roadmap: opaque(),
  'test-results': opaque(),
  'log-viewer': opaque(),
  'api-endpoint': opaque(),
  'schema-viewer': opaque(),
  // Data-bound widgets: their rows come from datasets the editor does not edit.
  'data-table': opaque('data'),
  'benchmark-comparison': opaque('data'),
  'metric-breakdown': opaque('data'),
  // Interactive controls carry actions and state bindings.
  button: opaque(),
  slider: opaque(),
  search: opaque(),
  dialog: opaque(),
  tabs: opaque(),
  accordion: opaque(),
  carousel: opaque(),
  select: opaque(),
  'radio-group': opaque(),
  checkbox: opaque(),
  switch: opaque(),
  'text-input': opaque(),
  'number-input': opaque(),
  'date-input': opaque(),
  'filter-bar': opaque(),
  decision: opaque(),
  feedback: opaque(),
  // 3D scenes.
  'scene-3d': opaque('media'),
  'model-3d': opaque('media'),
  'network-3d': opaque(),
  'scatter-3d': opaque('data'),
  'bars-3d': opaque('data'),
  'particles-3d': opaque('media'),
  'shader-3d': opaque('media'),
  'text-3d': opaque('media'),
  'product-3d': opaque('media'),
  'globe-3d': opaque(),
  'morph-3d': opaque('media'),
  'point-cloud-3d': opaque('data'),
  'timeline-3d': opaque(),
  'terrain-3d': opaque('media'),
};

/** The insert-menu group a catalog category maps to, when an entry names none. */
const CATEGORY_OF: Readonly<Record<BlockCategory, AuthoringCategory>> = {
  layout: 'structure',
  content: 'text',
  data: 'data',
  interaction: 'advanced',
  media: 'media',
  showcase: 'advanced',
  engineering: 'advanced',
  product: 'advanced',
};

export interface ResolvedAuthoring {
  type: string;
  editing: EditingMode;
  category: AuthoringCategory;
  insertable: boolean;
  defaults?: Record<string, JsonValue>;
  inspect?: readonly string[];
  /** Where the classification came from; `fallback` only for an unclassified type. */
  source: 'module' | 'table' | 'fallback';
}

/**
 * The authoring metadata of one registered type: the module's own, else the
 * table's, else a locked opaque unit (the safe default for a block the
 * editor has never been told about).
 */
export function authoringOf(registry: BlockRegistry, type: string): ResolvedAuthoring {
  const own = registry.modules.get(type)?.authoring;
  const entry = own ?? AUTHORING[type];
  const definition = registry.byType.get(type);
  const category =
    entry?.category ?? (definition === undefined ? 'advanced' : CATEGORY_OF[definition.category]);
  const resolved: ResolvedAuthoring = {
    type,
    editing: entry?.editing ?? 'opaque',
    category,
    insertable: entry?.insertable === true,
    source: own !== undefined ? 'module' : entry !== undefined ? 'table' : 'fallback',
  };
  if (entry?.defaults !== undefined) resolved.defaults = structuredClone(entry.defaults);
  if (entry?.inspect !== undefined) resolved.inspect = entry.inspect;
  return resolved;
}

/** Every registered type by capability, in registry order (page root excluded). */
export function authoringCatalog(registry: BlockRegistry): ResolvedAuthoring[] {
  return registry.definitions
    .filter((definition) => definition.type !== 'page')
    .map((definition) => authoringOf(registry, definition.type));
}
