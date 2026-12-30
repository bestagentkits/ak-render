/**
 * Built-in theme presets.
 *
 * The presets carry over the curated visual language that the legacy HTML
 * references owned in prose (see `docs/adr/0001-page-spec-compiler-boundary.md`
 * and `html-design-guidelines.md`), now as validated token data.
 *
 * Each preset leads its display stack with one bundled SIL OFL face (see
 * `src/render/font-faces.ts`), which the compiler inlines as `data:` so the
 * offline contract holds. A system stack always follows as the fallback, and a
 * custom stack that names no bundled face embeds nothing.
 */

import type { IconProfileName } from '../icons/icon-packs.js';
import { DIALECT_PRESETS } from './dialect-presets.js';
import {
  face,
  type PresetDefinition,
  preset,
  SYSTEM_MONO,
  SYSTEM_SANS,
  SYSTEM_SERIF,
} from './preset-builder.js';

export type { PresetDefinition } from './preset-builder.js';

/**
 * Palette notes, kept next to the data so a reviewer can check the intent:
 * every preset pairs a warm/cool background with a matching accent family, uses
 * a tinted hairline border rather than a neutral grey, and keeps body text at a
 * contrast ratio above 7:1 against its background.
 */
export const PRESETS: Readonly<Record<string, PresetDefinition>> = {
  blueprint: preset({
    name: 'blueprint',
    icons: 'tabler',
    description:
      'Drafting sheet: grid paper (cobalt blueprint in dark), square corners, registration marks and a dimensioned title frame.',
    typing: { 'font-heading': face('Geist', SYSTEM_SANS), 'font-body': face('Geist', SYSTEM_SANS) },
    recipes: {
      skin: 'drafting',
    },
    colors: {
      light: {
        'color-background': '#eaf1fb',
        'color-surface': '#fbfdff',
        'color-surface-raised': '#dfe9f8',
        'color-border': '#b9ccea',
        'color-text': '#0b1c3d',
        'color-text-muted': '#40557c',
        'color-accent': '#1246c4',
        'color-accent-contrast': '#ffffff',
        'color-info': '#1246c4',
        'color-success': '#1d6f4a',
        'color-warning': '#8a5a00',
        'color-danger': '#a32a1f',
      },
      dark: {
        'color-background': '#0a2a5e',
        'color-surface': '#0c2d68',
        'color-surface-raised': '#113a7e',
        'color-border': '#2b5596',
        'color-text': '#f2f7ff',
        'color-text-muted': '#c2d6f5',
        'color-accent': '#a9d4ff',
        'color-accent-contrast': '#06204a',
        'color-info': '#a9d4ff',
        'color-success': '#8fe3b4',
        'color-warning': '#ffd27a',
        'color-danger': '#ffb3a8',
      },
    },
  }),

  editorial: preset({
    name: 'editorial',
    icons: 'lucide',
    description:
      'Magazine cover: masthead band, centred light serif, gold ornaments, unboxed gold-ruled cards and italic numerals.',
    typing: {
      'font-heading': face('Fraunces', SYSTEM_SERIF),
      'font-body': SYSTEM_SERIF,
      'line-height': '1.7',
    },
    structure: { 'font-size-base': '17px', 'font-scale': '1.333', measure: '68ch' },
    recipes: {
      skin: 'magazine',
    },
    colors: {
      light: {
        'color-background': '#faf8f2',
        'color-surface': '#ffffff',
        'color-surface-raised': '#f5f0e6',
        'color-border': '#e0d9c8',
        'color-text': '#1a1814',
        'color-text-muted': '#6b6558',
        'color-accent': '#8a6100',
        'color-accent-contrast': '#ffffff',
        'color-info': '#1f4e79',
        'color-success': '#2f6b46',
        'color-warning': '#8a6100',
        'color-danger': '#9c2c25',
      },
      dark: {
        'color-background': '#0f1729',
        'color-surface': '#162040',
        'color-surface-raised': '#1d2b52',
        'color-border': '#35446b',
        'color-text': '#f0ece0',
        'color-text-muted': '#b0a890',
        'color-accent': '#e2c069',
        'color-accent-contrast': '#1a1814',
        'color-info': '#8fb8e0',
        'color-success': '#88c9a1',
        'color-warning': '#e2c069',
        'color-danger': '#eb9a90',
      },
    },
  }),

  'paper-ink': preset({
    name: 'paper-ink',
    icons: 'phosphor',
    description:
      'Risograph zine: speckled stock, heavy ink outlines, hard offset shadows, hand-cut corners and marker highlights.',
    typing: { 'font-heading': face('Bricolage Grotesque', SYSTEM_SANS), 'font-body': SYSTEM_SANS },
    recipes: {
      skin: 'riso',
    },
    colors: {
      light: {
        'color-background': '#f1e6d0',
        'color-surface': '#fdf8ec',
        'color-surface-raised': '#ebdfc6',
        'color-border': '#cdbd9c',
        'color-text': '#1f1b14',
        'color-text-muted': '#574e3d',
        'color-accent': '#a5340c',
        'color-accent-contrast': '#ffffff',
        'color-info': '#2f5f7a',
        'color-success': '#376030',
        'color-warning': '#75490a',
        'color-danger': '#9c2f21',
      },
      dark: {
        'color-background': '#201c17',
        'color-surface': '#2a251e',
        'color-surface-raised': '#373026',
        'color-border': '#5a5041',
        'color-text': '#f6ecd9',
        'color-text-muted': '#c2b5a0',
        'color-accent': '#ff8f5e',
        'color-accent-contrast': '#1c1916',
        'color-info': '#8dbdd8',
        'color-success': '#96c288',
        'color-warning': '#e0b273',
        'color-danger': '#ef9c90',
      },
    },
  }),

  'terminal-mono': preset({
    name: 'terminal-mono',
    icons: 'codicons',
    description:
      'Terminal: plain printout by day, phosphor glow by night under a scanlined title, bracketed panels and monospace throughout.',
    typing: {
      'font-heading': face('JetBrains Mono', SYSTEM_MONO),
      'font-body': face('JetBrains Mono', SYSTEM_MONO),
      'font-mono': face('JetBrains Mono', SYSTEM_MONO),
    },
    structure: {
      'radius-small': '2px',
      'radius-medium': '3px',
      'radius-large': '6px',
      density: 'compact',
    },
    recipes: {
      skin: 'phosphor',
    },
    colors: {
      light: {
        'color-background': '#eef6e9',
        'color-surface': '#fbfef8',
        'color-surface-raised': '#e1eeda',
        'color-border': '#b3ccaa',
        'color-text': '#0c2310',
        'color-text-muted': '#40593f',
        'color-accent': '#14622c',
        'color-accent-contrast': '#ffffff',
        'color-info': '#1f4e79',
        'color-success': '#14622c',
        'color-warning': '#7a5200',
        'color-danger': '#952c22',
      },
      dark: {
        'color-background': '#020d05',
        'color-surface': '#05160a',
        'color-surface-raised': '#0a2312',
        'color-border': '#1f4a2c',
        'color-text': '#c4f7cf',
        'color-text-muted': '#7fb78c',
        'color-accent': '#46f27f',
        'color-accent-contrast': '#02140a',
        'color-info': '#7fb6e8',
        'color-success': '#46f27f',
        'color-warning': '#e8c15f',
        'color-danger': '#ef8b7f',
      },
    },
  }),

  'swiss-clean': preset({
    name: 'swiss-clean',
    description:
      'Swiss poster: enormous grotesque type, thick black rules, one red square and block, zero radius and no boxes.',
    typing: {
      'font-heading': face('Inter Tight', SYSTEM_SANS),
      'font-body': face('Inter Tight', SYSTEM_SANS),
    },
    structure: {
      'radius-small': '0px',
      'radius-medium': '0px',
      'radius-large': '0px',
      'elevation-card': 'none',
      'elevation-popover': 'subtle',
      'font-scale': '1.2',
      measure: '76ch',
    },
    recipes: {
      skin: 'swiss',
    },
    colors: {
      light: {
        'color-background': '#ffffff',
        'color-surface': '#ffffff',
        'color-surface-raised': '#f4f4f4',
        'color-border': '#d4d4d4',
        'color-text': '#0a0a0a',
        'color-text-muted': '#5a5a5a',
        'color-accent': '#d11507',
        'color-accent-contrast': '#ffffff',
        'color-info': '#1a4f8a',
        'color-success': '#1c6b3f',
        'color-warning': '#8a5a00',
        'color-danger': '#d11507',
      },
      dark: {
        'color-background': '#000000',
        'color-surface': '#0d0d0d',
        'color-surface-raised': '#1a1a1a',
        'color-border': '#3a3a3a',
        'color-text': '#ffffff',
        'color-text-muted': '#b0b0b0',
        'color-accent': '#ff5a48',
        'color-accent-contrast': '#000000',
        'color-info': '#8ab6ea',
        'color-success': '#7fd0a1',
        'color-warning': '#e6bb63',
        'color-danger': '#ff5a48',
      },
    },
  }),

  'warm-signal': preset({
    name: 'warm-signal',
    description:
      'Sunrise signal: a solid gradient hero with concentric rings, large radius, pill shapes and tone-washed KPI tiles.',
    typing: {
      'font-heading': face('Plus Jakarta Sans', SYSTEM_SANS),
      'font-body': face('Plus Jakarta Sans', SYSTEM_SANS),
    },
    structure: { density: 'spacious', 'radius-medium': '12px', 'radius-large': '20px' },
    recipes: {
      skin: 'sunrise',
    },
    colors: {
      light: {
        'color-background': '#fff5e8',
        'color-surface': '#ffffff',
        'color-surface-raised': '#fcead2',
        'color-border': '#efd9ba',
        'color-text': '#2a2620',
        'color-text-muted': '#6e6558',
        'color-accent': '#b04207',
        'color-accent-contrast': '#ffffff',
        'color-info': '#2a5f86',
        'color-success': '#2c6b3f',
        'color-warning': '#8a5a00',
        'color-danger': '#a11d45',
      },
      dark: {
        'color-background': '#1d130c',
        'color-surface': '#2a1c12',
        'color-surface-raised': '#382618',
        'color-border': '#553a25',
        'color-text': '#f3ece1',
        'color-text-muted': '#b5a894',
        'color-accent': '#ffa24d',
        'color-accent-contrast': '#1d1006',
        'color-info': '#8ec0e2',
        'color-success': '#8fc79c',
        'color-warning': '#f0c366',
        'color-danger': '#eda091',
      },
    },
  }),
  ...DIALECT_PRESETS,
};

/** Default preset used when a spec does not name one. */
export const DEFAULT_PRESET = 'editorial';

export function presetNames(): string[] {
  return Object.keys(PRESETS).sort();
}

/**
 * A preset in its declarative, catalog-friendly form.
 *
 * Built-in presets are complete token sets; a file-authored preset typically
 * declares `extends` plus overrides. Both are the same shape, so resolution has
 * one code path.
 */
export interface PresetEntry {
  name: string;
  version: number;
  description: string;
  extends?: string;
  /** Light-scheme token values. */
  tokens: Record<string, string>;
  /** Dark-scheme token values. */
  dark: Record<string, string>;
  /** Component recipes the preset selects; unset surfaces inherit. */
  recipes?: Record<string, string>;
  /** Icon profile the preset draws with; unset inherits. */
  icons?: IconProfileName;
  origin: 'built-in' | 'user' | 'project' | 'file';
  file?: string;
}

/** Built-in presets expressed as catalog entries. */
export function builtinPresetEntries(): Record<string, PresetEntry> {
  const entries: Record<string, PresetEntry> = {};
  for (const definition of Object.values(PRESETS)) {
    const entry: PresetEntry = {
      name: definition.name,
      version: 1,
      description: definition.description,
      tokens: { ...definition.light },
      dark: { ...definition.dark },
      origin: 'built-in',
    };
    if (definition.recipes !== undefined) entry.recipes = { ...definition.recipes };
    if (definition.icons !== undefined) entry.icons = definition.icons;
    entries[definition.name] = entry;
  }
  return entries;
}
