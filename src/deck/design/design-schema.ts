/**
 * Design data of a deck: the approved brand kit it was composed with, and
 * deck-local layouts built from the same slot primitives as the built-in ones.
 * Data only; a layout is never code.
 */

import type { EmbeddedAsset } from '../../spec/embedded-assets.js';
import { isSafeFontStack } from '../../theme/tokens.js';
import { LAYOUT_NAMES, type Slot } from '../layouts.js';
import type { Schema } from '../schema.js';
import { STAGE } from '../stage.js';
import {
  COLOR_ROLES,
  type ColorRole,
  type DeckDocument,
  OBJECT_TYPES,
  TEXT_ALIGNS,
} from '../types.js';
import { fontFamilies } from './brand.js';

export type Palette = Record<ColorRole, string>;

export interface BrandKit {
  name: string;
  palette: { light: Palette; dark: Palette };
  /** Font family names. */
  heading: string;
  body: string;
  /** Ids of embedded image assets. */
  logos?: string[];
  references?: string[];
  approved: true;
}

export interface DeckLayout {
  name: string;
  summary?: string;
  slots: (Omit<Slot, 'textStyle'> & { textStyle?: Partial<Slot['textStyle']> })[];
}

const ID: Schema = { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,63}$' };
const label: Schema = { type: 'string', minLength: 1, maxLength: 200 };
const colour: Schema = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };

export const PALETTE_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: COLOR_ROLES,
  properties: Object.fromEntries(COLOR_ROLES.map((role) => [role, colour])),
};

const assetIds: Schema = { type: 'array', maxItems: 20, uniqueItems: true, items: ID };

export const BRAND_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'palette', 'heading', 'body', 'approved'],
  properties: {
    name: label,
    palette: {
      type: 'object',
      additionalProperties: false,
      required: ['light', 'dark'],
      properties: { light: PALETTE_SCHEMA, dark: PALETTE_SCHEMA },
    },
    heading: label,
    body: label,
    logos: assetIds,
    references: assetIds,
    approved: { type: 'boolean', const: true },
  },
};

const length = (minimum: number, maximum: number): Schema => ({
  type: 'number',
  minimum,
  maximum,
});

export const SLOT_BOX_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['x', 'y', 'w', 'h'],
  properties: {
    x: length(0, STAGE.width),
    y: length(0, STAGE.height),
    w: length(1, STAGE.width),
    h: length(1, STAGE.height),
  },
};

export const SLOT_TEXT_STYLE_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    font: { type: 'string', enum: ['heading', 'body'] },
    size: length(12, 200),
    minSize: length(12, 200),
    weight: { type: 'integer', enum: [400, 700] },
    lineHeight: length(1, 3),
    align: { type: 'string', enum: TEXT_ALIGNS },
    valign: { type: 'string', enum: ['top', 'middle', 'bottom'] },
    color: { type: 'string', enum: COLOR_ROLES },
  },
};

export const SLOT_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'box', 'accepts', 'flow'],
  properties: {
    name: ID,
    box: SLOT_BOX_SCHEMA,
    accepts: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: { type: 'string', enum: OBJECT_TYPES },
    },
    flow: { type: 'string', enum: ['column', 'row'] },
    textStyle: SLOT_TEXT_STYLE_SCHEMA,
  },
};

export const LAYOUT_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'slots'],
  properties: {
    name: ID,
    summary: label,
    slots: { type: 'array', minItems: 1, maxItems: 20, items: SLOT_SCHEMA },
  },
};

export function checkDesign(
  deck: DeckDocument,
  assets: ReadonlyMap<string, EmbeddedAsset>,
  report: (path: string, message: string, rule: string) => void,
): void {
  const brand = deck.brand;
  if (brand !== undefined) {
    for (const key of ['heading', 'body'] as const) {
      if (!isSafeFontStack(brand[key]) || fontFamilies(brand[key]) === undefined) {
        report(`brand.${key}`, 'expected font family names only', 'deck/pattern');
      }
    }
    for (const key of ['logos', 'references'] as const) {
      (brand[key] ?? []).forEach((id, i) => {
        if (assets.get(id)?.kind !== 'image') {
          report(
            `brand.${key}[${i}]`,
            `no image asset "${id}" in assets`,
            'deck/dangling-reference',
          );
        }
      });
    }
  }
  const names = new Set<string>(LAYOUT_NAMES);
  (deck.layouts ?? []).forEach((layout, i) => {
    const path = `layouts[${i}]`;
    if (names.has(layout.name)) {
      report(`${path}.name`, `layout "${layout.name}" already exists`, 'deck/duplicate-id');
    }
    names.add(layout.name);
    const slots = new Set<string>();
    layout.slots.forEach((slot, j) => {
      const at = `${path}.slots[${j}]`;
      if (slots.has(slot.name)) {
        report(`${at}.name`, `slot "${slot.name}" already exists`, 'deck/duplicate-id');
      }
      slots.add(slot.name);
      const { x, y, w, h } = slot.box;
      if (x + w > STAGE.width || y + h > STAGE.height) {
        report(`${at}.box`, 'reaches outside the stage', 'deck/bounds');
      }
      const { size, minSize } = slot.textStyle ?? {};
      if (size !== undefined && minSize !== undefined && minSize > size) {
        report(`${at}.textStyle.minSize`, 'must not exceed size', 'deck/range');
      }
    });
  });
}
