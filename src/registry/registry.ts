/**
 * Registry and discovery surfaces.
 *
 * `catalog()` is the compact, token-cheap listing an agent can afford to load
 * up front. `describe(type)` is the full contract, paid for only for the blocks
 * that were actually selected. The published JSON Schema is generated from the
 * same definitions, so a documented prop and a validated prop cannot disagree.
 */

import { BLOCK_GROUPS } from '../blocks/index.js';
import {
  BLOCK_DATA_JSON_SCHEMA_PROPERTIES,
  DATA_JSON_SCHEMA_DEFS,
} from '../data/data-json-schema.js';
import { RenderError } from '../errors.js';
import { ICON_PROFILE_NAMES } from '../icons/icon-packs.js';
import { INLINE_SPAN_JSON_SCHEMA } from '../inline-text.js';
import {
  motionJsonSchema,
  motionPresetsFor,
  specificMotionPresetsFor,
  UNIVERSAL_MOTION_PRESETS,
} from '../motion/recipes.js';
import { LIMITS } from '../spec/bounds.js';
import { CONDITION_JSON_SCHEMA } from '../spec/conditions.js';
import { EMBEDDED_ASSET_LIMITS, EMBEDDED_ASSET_TYPES } from '../spec/embedded-assets.js';
import { THEME_RECIPES_JSON_SCHEMA } from '../theme/recipes.js';
import { ACTION_DEFINITIONS, type ActionType, ALLOWED_EVENTS, actionsCatalog } from './actions.js';
import { BLOCK_CATEGORIES, type BlockCategory, type BlockRegistry } from './block-module.js';
import { propSchemaToJsonSchema } from './prop-schema.js';
import { buildRegistry } from './registry-builder.js';
import type { BlockDefinition } from './roster.js';

export { buildRegistry } from './registry-builder.js';

/** The registry every compile uses unless a caller passes its own. */
export const DEFAULT_REGISTRY: BlockRegistry = buildRegistry(BLOCK_GROUPS);

/** Every block definition: core roster entries, then each group's blocks. */
export const BLOCK_DEFINITIONS: readonly BlockDefinition[] = DEFAULT_REGISTRY.definitions;
const BLOCKS_BY_TYPE = DEFAULT_REGISTRY.byType;

/** Page Spec schema version implemented by this compiler. */
export const SPEC_SCHEMA_VERSION = 1;

export interface CatalogEntry {
  type: string;
  kind: 'semantic' | 'primitive';
  version: number;
  summary: string;
  category: BlockCategory;
  /** Search tags; `searchCatalog` also matches use cases, which stay out of the listing. */
  tags: string[];
}

/**
 * A group of related blocks listed as one entry so the catalog stays within its
 * byte budget as the group grows. Members stay full blocks in every other surface.
 */
export interface CatalogFamily {
  name: string;
  summary: string;
  types: string[];
}

/** Families keyed by a shared tag, in listing order. */
const CATALOG_FAMILIES: readonly { name: string; tag: string; summary: string }[] = [
  {
    name: '3d',
    tag: '3d',
    summary:
      'WebGL 3D blocks with a static fallback; describe <type> --compact for props, search-catalog 3d to compare.',
  },
];

function familyOf(tags: readonly string[]): string | undefined {
  return CATALOG_FAMILIES.find((family) => tags.includes(family.tag))?.name;
}

export interface Catalog {
  schemaVersion: number;
  /** Number of blocks in this listing (the category's, when filtered). */
  blockCount: number;
  /** Present only when the listing is filtered to one category. */
  category?: BlockCategory;
  /** Blocks listed one per entry; members of a family are listed under `families` instead. */
  blocks: CatalogEntry[];
  /** Block families listed by name only; `describe <type> --compact` has each member's props. */
  families: CatalogFamily[];
  actions: { type: ActionType; summary: string }[];
}

export interface CatalogOptions {
  /** List only this category; an unknown name is an error that lists the allowed ones. */
  category?: BlockCategory | (string & {});
}

export function getBlockDefinition(
  type: string,
  registry: BlockRegistry = DEFAULT_REGISTRY,
): BlockDefinition | undefined {
  return registry.byType.get(type);
}

export function blockTypes(registry: BlockRegistry = DEFAULT_REGISTRY): string[] {
  return registry.definitions.map((definition) => definition.type);
}

function isBlockCategory(value: string): value is BlockCategory {
  return (BLOCK_CATEGORIES as readonly string[]).includes(value);
}

/**
 * Compact discovery surface: names, kinds, categories, tags and one-line
 * summaries, in registry order. `category` narrows it to one group.
 */
export function catalog(options: CatalogOptions = {}): Catalog {
  const { category } = options;
  if (category !== undefined && !isBlockCategory(category)) {
    throw new RenderError(
      'SPEC_VALIDATION_ERROR',
      `unknown category "${category}"; expected one of: ${BLOCK_CATEGORIES.join(', ')}`,
      { path: 'category', details: { category, allowed: [...BLOCK_CATEGORIES] } },
    );
  }
  const listed = BLOCK_DEFINITIONS.filter(
    (definition) => category === undefined || definition.category === category,
  );
  const families = CATALOG_FAMILIES.map(({ name, summary }) => ({
    name,
    summary,
    types: listed
      .filter((definition) => familyOf(definition.tags) === name)
      .map((definition) => definition.type),
  })).filter((family) => family.types.length > 0);
  const blocks = listed
    .filter((definition) => familyOf(definition.tags) === undefined)
    .map((definition) => ({
      type: definition.type,
      kind: definition.kind,
      version: definition.version,
      summary: definition.summary,
      category: definition.category,
      tags: [...definition.tags],
    }));
  return {
    schemaVersion: SPEC_SCHEMA_VERSION,
    blockCount: listed.length,
    ...(category === undefined ? {} : { category }),
    blocks,
    families,
    actions: actionsCatalog(),
  };
}

/**
 * The catalog as JSON text, one block and one action per line.
 *
 * Indenting every entry field would cost more bytes than the entries carry, and
 * the catalog is the one listing an agent loads up front. The value is the
 * same JSON a parser reads from any other formatting.
 */
export function formatCatalogJson(listing: Catalog): string {
  const members = Object.entries(listing).map(([key, value]) => {
    const name = JSON.stringify(key);
    if (!Array.isArray(value)) return `  ${name}: ${JSON.stringify(value)}`;
    if (value.length === 0) return `  ${name}: []`;
    const rows = value.map((item) => `    ${JSON.stringify(item)}`).join(',\n');
    return `  ${name}: [\n${rows}\n  ]`;
  });
  return `{\n${members.join(',\n')}\n}`;
}

/**
 * Full contract for one block type.
 *
 * Returns a deep copy so a caller cannot mutate the registry through the
 * contract object.
 */
export function describe(type: string): BlockDefinition {
  const definition = BLOCKS_BY_TYPE.get(type);
  if (definition === undefined) {
    throw new RenderError('SPEC_UNKNOWN_BLOCK', `unknown block type "${type}"`, {
      path: 'blocks',
      details: { type, known: blockTypes().sort() },
    });
  }
  return JSON.parse(JSON.stringify(definition)) as BlockDefinition;
}

function blockListSchema(): Record<string, unknown> {
  return {
    type: 'array',
    minItems: 1,
    maxItems: LIMITS.maxBlocks,
    items: { $ref: '#/$defs/block' },
  };
}

function blockSchema(definition: BlockDefinition): Record<string, unknown> {
  const properties: Record<string, unknown> = {
    type: { const: definition.type },
  };
  const required: string[] = ['type'];

  for (const [key, schema] of Object.entries(definition.props)) {
    properties[key] = propSchemaToJsonSchema(schema);
    if (schema.required === true) required.push(key);
  }

  if (definition.slots?.children !== undefined) {
    properties.blocks = { $ref: '#/$defs/blockList' };
  }
  if (definition.data !== undefined) {
    Object.assign(properties, BLOCK_DATA_JSON_SCHEMA_PROPERTIES);
  }
  properties.visibleWhen = { $ref: '#/$defs/condition' };
  if (motionPresetsFor(definition.type).length > 0) {
    properties.motion = { $ref: `#/$defs/${motionDefName(definition.type)}` };
  }

  return {
    type: 'object',
    additionalProperties: false,
    required,
    properties,
    description: definition.summary,
  };
}

/**
 * The `$defs` entry for a block's motion field. Blocks that accept the same
 * recipes share one entry: most take only the universal ones (`motion`).
 */
function motionDefName(type: string): string {
  const specific = specificMotionPresetsFor(type);
  return specific.length === 0 ? 'motion' : `motion-${specific.join('-')}`;
}

function actionMapSchema(): Record<string, unknown> {
  return {
    type: 'object',
    minProperties: 1,
    maxProperties: ALLOWED_EVENTS.length,
    propertyNames: { enum: [...ALLOWED_EVENTS] },
    additionalProperties: {
      oneOf: [
        { $ref: '#/$defs/action' },
        { type: 'array', minItems: 1, maxItems: 8, items: { $ref: '#/$defs/action' } },
      ],
    },
    description: 'Declarative action bindings, keyed by event name.',
  };
}

function actionSchema(): Record<string, unknown> {
  return {
    oneOf: ACTION_DEFINITIONS.map((definition) => {
      const properties: Record<string, unknown> = { action: { const: definition.type } };
      const required: string[] = ['action'];
      for (const [key, schema] of Object.entries(definition.params)) {
        properties[key] = propSchemaToJsonSchema(schema);
        if (schema.required === true) required.push(key);
      }
      return {
        type: 'object',
        additionalProperties: false,
        required,
        properties,
        description: definition.summary,
      };
    }),
  };
}

/**
 * The canonical Page Spec JSON Schema (JSON Schema draft 2020-12).
 *
 * Generated, never hand-maintained: `tests/unit/json-schema.test.ts` regenerates
 * it, compares against `schema/page-spec.v1.json`, and validates the fixture
 * corpus with an independent validator.
 */
export function buildPageSpecJsonSchema(): Record<string, unknown> {
  const defs: Record<string, unknown> = {
    block: {
      oneOf: BLOCK_DEFINITIONS.map((definition) => ({ $ref: `#/$defs/block-${definition.type}` })),
    },
    blockList: blockListSchema(),
    actionMap: actionMapSchema(),
    action: actionSchema(),
    condition: CONDITION_JSON_SCHEMA,
    inlineSpan: INLINE_SPAN_JSON_SCHEMA,
    motion: motionJsonSchema(UNIVERSAL_MOTION_PRESETS),
    ...DATA_JSON_SCHEMA_DEFS,
  };
  for (const definition of BLOCK_DEFINITIONS) {
    defs[`block-${definition.type}`] = blockSchema(definition);
    const motion = motionDefName(definition.type);
    if (motion !== 'motion' && defs[motion] === undefined) {
      defs[motion] = motionJsonSchema(motionPresetsFor(definition.type));
    }
  }

  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://agentkit.best/schema/page-spec.v1.json',
    title: 'AgentKit Page Spec',
    description:
      'Declarative page description compiled by @bestagentkits/render into deterministic, offline, interactive HTML.',
    type: 'object',
    additionalProperties: false,
    required: ['version', 'meta', 'blocks'],
    properties: {
      version: { const: SPEC_SCHEMA_VERSION, description: 'Page Spec schema version.' },
      meta: {
        type: 'object',
        additionalProperties: false,
        required: ['title'],
        properties: {
          title: { type: 'string', minLength: 1, maxLength: 200 },
          description: { type: 'string', maxLength: 400 },
          locale: { type: 'string', maxLength: 35 },
          slug: { type: 'string', maxLength: 120 },
        },
      },
      theme: {
        type: 'object',
        additionalProperties: false,
        properties: {
          preset: { type: 'string', maxLength: 120 },
          extends: { type: 'string', maxLength: 120 },
          tokens: { type: 'object' },
          dark: { type: 'object', description: 'Token overrides for the dark scheme.' },
          recipes: THEME_RECIPES_JSON_SCHEMA,
          icons: {
            enum: [...ICON_PROFILE_NAMES],
            description:
              'Icon pack and weight for semantic icons; the first value is the default and a preset may choose another.',
          },
        },
      },
      policy: {
        type: 'object',
        additionalProperties: false,
        properties: {
          network: {
            oneOf: [
              { const: 'deny' },
              {
                type: 'object',
                additionalProperties: false,
                required: ['allow'],
                properties: {
                  allow: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 8,
                    items: { enum: ['media', 'fonts', 'images', 'models'] },
                  },
                },
              },
            ],
          },
        },
      },
      state: {
        type: 'object',
        maxProperties: LIMITS.maxMapKeys,
        additionalProperties: {
          type: ['string', 'number', 'boolean', 'null'],
        },
      },
      datasets: { $ref: '#/$defs/datasets' },
      assets: {
        type: 'object',
        description:
          'Files embedded in the spec, by id; a block refers to one as "asset:<id>". Allowlisted types only, checked by their bytes.',
        maxProperties: EMBEDDED_ASSET_LIMITS.maxAssets,
        propertyNames: { pattern: '^[a-z0-9][a-z0-9-]{0,63}$' },
        additionalProperties: {
          type: 'object',
          additionalProperties: false,
          required: ['type', 'data'],
          properties: {
            type: { enum: Object.keys(EMBEDDED_ASSET_TYPES) },
            data: { type: 'string', description: 'Standard base64, without a data: prefix.' },
            name: { type: 'string', minLength: 1, maxLength: EMBEDDED_ASSET_LIMITS.maxNameLength },
            sha256: {
              type: 'string',
              pattern: '^[0-9a-f]{64}$',
              description:
                'SHA-256 of the decoded file, lowercase hex; checked when present. Stores may key the file by it.',
            },
          },
        },
      },
      blocks: blockListSchema(),
    },
    $defs: defs,
  };
}
