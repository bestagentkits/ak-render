/**
 * What an approved brand kit changes: the theme's colours and fonts, and a logo
 * the compiler places. The kit's reference images are never compiled.
 */

import { isPlainObject } from '../../json.js';
import { parseEmbeddedAssets } from '../../spec/embedded-assets.js';
import type { Box } from '../stage.js';
import { COLOR_ROLES, type ColorRole, type DeckDocument } from '../types.js';
import type { BrandKit } from './design-schema.js';

const token = (role: ColorRole): string =>
  role === 'muted' ? 'color-text-muted' : `color-${role}`;

function colourTokens(palette: BrandKit['palette']['light']): Record<string, string> {
  return {
    ...Object.fromEntries(COLOR_ROLES.map((role) => [token(role), palette[role]])),
    'color-surface-raised': palette.surface,
  };
}

/**
 * The deck's theme with the brand's palette and faces over it. A deck without a
 * brand keeps the theme it wrote, unchanged.
 */
export function brandTheme(deck: DeckDocument): DeckDocument['theme'] {
  const { brand, theme } = deck;
  if (brand === undefined) return theme;
  const base: Record<string, unknown> =
    typeof theme === 'string' ? { extends: theme, preset: theme } : { ...theme };
  const record = (value: unknown) => (isPlainObject(value) ? value : {});
  return {
    ...base,
    tokens: {
      ...record(base.tokens),
      ...colourTokens(brand.palette.light),
      'font-heading': `${brand.heading}, system-ui, sans-serif`,
      'font-body': `${brand.body}, system-ui, sans-serif`,
    },
    dark: { ...record(base.dark), ...colourTokens(brand.palette.dark) },
  };
}

export interface BrandLogo {
  id: string;
  type: string;
  /** The `data:` URI of the approved picture. */
  uri: string;
}

/** The first logo of the kit, which is the one drawn. */
export function brandLogo(deck: DeckDocument): BrandLogo | undefined {
  const id = deck.brand?.logos?.[0];
  if (id === undefined) return undefined;
  const entry = deck.assets?.[id];
  const asset = parseEmbeddedAssets({ [id]: entry }).assets.get(id);
  if (asset === undefined) return undefined;
  return { id, type: asset.type, uri: `data:${asset.type};base64,${asset.data}` };
}

/**
 * Where the logo sits on a slide of this layout: large on the slides that open
 * and close, small and clear of the title elsewhere. A blank slide is the
 * author's own, so it gets none.
 */
export function logoBox(layout: string): Box | undefined {
  if (layout === 'blank') return undefined;
  if (layout === 'cover' || layout === 'closing' || layout === 'section') {
    return { x: 80, y: 40, w: 220, h: 56 };
  }
  if (layout === 'image-story') return { x: 80, y: 20, w: 160, h: 36 };
  return { x: 1040, y: 14, w: 160, h: 36 };
}

/** Whether that box is at the right edge, so a narrow logo hugs it. */
export const logoAlignsRight = (box: Box): boolean => box.x > 640;
