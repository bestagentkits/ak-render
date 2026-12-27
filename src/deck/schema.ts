/**
 * The deck's shape as JSON Schema. It is the one source for both validation
 * (`validate.ts` walks it) and discovery (`describe.ts` publishes it), so a
 * documented field and an accepted field cannot disagree.
 */

import { INLINE_SPAN_JSON_SCHEMA, MAX_INLINE_SPANS } from '../inline-text.js';
import { LIMITS } from '../spec/bounds.js';
import { BRAND_SCHEMA, LAYOUT_SCHEMA } from './design/design-schema.js';
import { LAYOUT_NAMES } from './layouts.js';
import { ANIMATION_SCHEMA, MAX_ANIMATIONS, TRANSITION_SCHEMA } from './motion/motion-schema.js';
import {
  CHART_KINDS,
  COLOR_ROLES,
  DECK_VERSION,
  LOCK_KINDS,
  OBJECT_TYPES,
  SHAPE_KINDS,
  TEXT_ALIGNS,
} from './types.js';
import {
  CAPTION_SETTINGS_SCHEMA,
  NARRATION_SCHEMA,
  SOUNDTRACK_SCHEMA,
} from './video/narration-schema.js';

export interface Schema {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean';
  description?: string;
  properties?: Record<string, Schema>;
  required?: readonly string[];
  additionalProperties?: boolean;
  items?: Schema;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  enum?: readonly (string | number)[];
  const?: string | number | boolean;
  anyOf?: readonly Schema[];
  oneOf?: readonly Schema[];
  $ref?: string;
  $defs?: Record<string, Schema>;
  $schema?: string;
  title?: string;
}

export const DECK_LIMITS = {
  maxSlides: 100,
  maxObjects: 40,
  maxTableColumns: 12,
  maxTableRows: 50,
  maxSeries: 8,
  maxCategories: 50,
  maxListItems: 30,
  maxNotes: 20_000,
  /** Smallest width or height, in stage units, a layout may give an object. */
  minSlotSide: 24,
  maxStep: 50,
  maxGroups: 20,
  maxSources: 20,
  maxSourceRef: 500,
  maxLabel: 200,
  /** Smallest font size a deck may ask for, in stage units. */
  minFontSize: 12,
  maxFontSize: 200,
} as const;

const ID: Schema = { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,63}$' };
const line = (description?: string): Schema => ({
  type: 'string',
  maxLength: LIMITS.maxStringLength,
  ...(description === undefined ? {} : { description }),
});
const oneOfStrings = (values: readonly string[], description?: string): Schema => ({
  type: 'string',
  enum: values,
  ...(description === undefined ? {} : { description }),
});

const RICH_TEXT: Schema = { $ref: '#/$defs/richText' };

const FRAME: Schema = {
  type: 'object',
  description: 'Geometry override in stage units (1280 x 720); given fields replace the slot box.',
  additionalProperties: false,
  properties: {
    x: { type: 'number', minimum: 0, maximum: 1280 },
    y: { type: 'number', minimum: 0, maximum: 720 },
    w: { type: 'number', minimum: 1, maximum: 1280 },
    h: { type: 'number', minimum: 1, maximum: 720 },
    rotation: { type: 'number', minimum: 0, maximum: 359.99, description: 'Clockwise degrees.' },
  },
};

const COMMON: Record<string, Schema> = {
  id: { ...ID, description: 'Stable id, unique in the deck.' },
  slot: { type: 'string', description: 'Layout slot; assigned by order when omitted.' },
  frame: FRAME,
  step: {
    type: 'integer',
    minimum: 0,
    maximum: DECK_LIMITS.maxStep,
    description: 'Reveal on the Nth click; 0 is visible at once.',
  },
  hidden: { type: 'boolean' },
  animation: { type: 'array', maxItems: MAX_ANIMATIONS, items: ANIMATION_SCHEMA },
  locks: { type: 'array', uniqueItems: true, items: oneOfStrings(LOCK_KINDS) },
};

const TEXT_STYLE: Record<string, Schema> = {
  fontSize: { type: 'number', minimum: DECK_LIMITS.minFontSize, maximum: DECK_LIMITS.maxFontSize },
  align: oneOfStrings(TEXT_ALIGNS),
  color: oneOfStrings(COLOR_ROLES),
};

const object = (
  type: (typeof OBJECT_TYPES)[number],
  properties: Record<string, Schema>,
  required: string[] = [],
  oneOf?: readonly Schema[],
): Schema => ({
  type: 'object',
  ...(oneOf === undefined ? {} : { oneOf }),
  title: type,
  additionalProperties: false,
  required: ['type', ...required],
  properties: { type: { const: type }, ...COMMON, ...properties },
});

const FILL = oneOfStrings([...COLOR_ROLES, 'none']);

export const DECK_OBJECT_SCHEMAS: Readonly<Record<(typeof OBJECT_TYPES)[number], Schema>> = {
  text: object(
    'text',
    {
      text: RICH_TEXT,
      items: {
        type: 'array',
        minItems: 1,
        maxItems: DECK_LIMITS.maxListItems,
        description: 'Bulleted list; use instead of text.',
        items: {
          anyOf: [
            {
              type: 'object',
              additionalProperties: false,
              required: ['text'],
              properties: { text: RICH_TEXT, level: { type: 'integer', minimum: 0, maximum: 4 } },
            },
            RICH_TEXT,
          ],
        },
      },
      ...TEXT_STYLE,
    },
    [],
    [{ required: ['text'] }, { required: ['items'] }],
  ),
  image: object('image', {
    src: { type: 'string', description: 'asset:<id>. Omitted: a placeholder.' },
    alt: line('Text alternative.'),
    fit: oneOfStrings(['contain', 'cover']),
  }),
  shape: object(
    'shape',
    {
      shape: oneOfStrings(SHAPE_KINDS),
      fill: FILL,
      stroke: FILL,
      strokeWidth: { type: 'number', minimum: 0, maximum: 40 },
      text: RICH_TEXT,
      alt: line(),
      ...TEXT_STYLE,
    },
    ['shape'],
  ),
  table: object(
    'table',
    {
      columns: {
        type: 'array',
        minItems: 1,
        maxItems: DECK_LIMITS.maxTableColumns,
        items: line(),
      },
      rows: {
        type: 'array',
        maxItems: DECK_LIMITS.maxTableRows,
        items: { type: 'array', items: { anyOf: [line(), { type: 'number' }] } },
      },
      alt: line(),
    },
    ['columns', 'rows'],
  ),
  chart: object(
    'chart',
    {
      chart: oneOfStrings(CHART_KINDS),
      categories: {
        type: 'array',
        minItems: 1,
        maxItems: DECK_LIMITS.maxCategories,
        items: line(),
      },
      series: {
        type: 'array',
        minItems: 1,
        maxItems: DECK_LIMITS.maxSeries,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'values'],
          properties: {
            name: line(),
            values: { type: 'array', items: { type: 'number' } },
          },
        },
      },
      title: line(),
      alt: line(),
    },
    ['chart', 'categories', 'series'],
  ),
  block: object(
    'block',
    {
      block: {
        type: 'object',
        additionalProperties: true,
        description: 'One Page Spec block; see describe <type>.',
      },
      alt: line(),
    },
    ['block'],
  ),
};

const LABEL: Schema = { type: 'string', maxLength: DECK_LIMITS.maxLabel };

export const DECK_GROUP_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'members'],
  properties: {
    id: ID,
    members: {
      type: 'array',
      minItems: 2,
      maxItems: DECK_LIMITS.maxObjects,
      uniqueItems: true,
      items: ID,
    },
    name: { ...LABEL, description: 'Private label.' },
  },
};

export const DECK_SOURCE_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['ref'],
  properties: {
    ref: {
      type: 'string',
      minLength: 1,
      maxLength: DECK_LIMITS.maxSourceRef,
      description: 'Relative path, optionally #block-id or #heading.',
    },
    label: LABEL,
  },
};

const SLIDE: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['layout'],
  properties: {
    id: ID,
    layout: {
      ...ID,
      description: `A built-in layout (${LAYOUT_NAMES.join(', ')}) or one the deck declares in \`layouts\`.`,
    },
    objects: {
      type: 'array',
      maxItems: DECK_LIMITS.maxObjects,
      description: 'Back to front.',
      items: { oneOf: OBJECT_TYPES.map((type) => ({ $ref: `#/$defs/${type}` })) },
    },
    notes: {
      type: 'string',
      maxLength: DECK_LIMITS.maxNotes,
      description: 'Private speaker notes.',
    },
    duration: { type: 'number', minimum: 1, maximum: 36_000, description: 'Seconds.' },
    hidden: { type: 'boolean' },
    background: oneOfStrings(COLOR_ROLES),
    readingOrder: { type: 'array', uniqueItems: true, items: ID },
    groups: { type: 'array', maxItems: DECK_LIMITS.maxGroups, items: DECK_GROUP_SCHEMA },
    sources: {
      type: 'array',
      maxItems: DECK_LIMITS.maxSources,
      description: 'Private source references.',
      items: DECK_SOURCE_SCHEMA,
    },
    section: { ...LABEL, description: 'Private talk section; its time is the sum of duration.' },
    transition: TRANSITION_SCHEMA,
    narration: { ...NARRATION_SCHEMA, description: 'Private recorded voice, cues and captions.' },
  },
};

export const DECK_JSON_SCHEMA: Schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'AK Render deck',
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'version', 'meta', 'slides'],
  properties: {
    kind: { const: 'deck' },
    version: { const: DECK_VERSION },
    meta: {
      type: 'object',
      additionalProperties: false,
      required: ['title'],
      properties: {
        title: { type: 'string', minLength: 1, maxLength: LIMITS.maxStringLength },
        description: line(),
        lang: { type: 'string', pattern: '^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$' },
        author: line(),
      },
    },
    theme: {
      anyOf: [{ type: 'string' }, { type: 'object', additionalProperties: true }],
      description: 'Theme preset name or typed tokens, as in a Page Spec.',
    },
    assets: { type: 'object', additionalProperties: true, description: 'As in a Page Spec.' },
    brand: { ...BRAND_SCHEMA, description: 'Private approved brand kit.' },
    layouts: { type: 'array', maxItems: 20, items: LAYOUT_SCHEMA },
    captions: CAPTION_SETTINGS_SCHEMA,
    audio: SOUNDTRACK_SCHEMA,
    slides: { type: 'array', minItems: 1, maxItems: DECK_LIMITS.maxSlides, items: SLIDE },
  },
  $defs: {
    richText: {
      anyOf: [
        { type: 'string', maxLength: LIMITS.maxTextLength },
        {
          type: 'array',
          minItems: 1,
          maxItems: MAX_INLINE_SPANS,
          items: { $ref: '#/$defs/inlineSpan' },
        },
      ],
    },
    inlineSpan: INLINE_SPAN_JSON_SCHEMA as unknown as Schema,
    ...DECK_OBJECT_SCHEMAS,
  },
};
