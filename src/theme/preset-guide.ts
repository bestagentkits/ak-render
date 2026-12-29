/**
 * What an agent needs to choose a theme without rendering each one.
 *
 * `mood` and `bestFor` are the only hand-written facts, keyed by built-in
 * preset name; description, fonts and colours are read from the preset's own
 * tokens, so they cannot drift from what the compiler draws. No Node-only
 * import: the Worker bundles this module.
 */

import { DEFAULT_PRESET, type PresetEntry } from './presets.js';
import type { Tokens } from './tokens.js';

export interface PresetGuide {
  mood: string;
  /** Page kinds the preset suits, most fitting first. */
  bestFor: string;
}

export const PRESET_GUIDE: Readonly<Record<string, PresetGuide>> = {
  blueprint: {
    mood: 'technical, precise drafting',
    bestFor: 'architecture, system design, specs',
  },
  'crimson-press': {
    mood: 'bold print editorial, flat',
    bestFor: 'announcements, opinion, workshop notes',
  },
  'data-console': { mood: 'dense ops console', bestFor: 'dashboards, monitoring, test results' },
  editorial: { mood: 'calm serif longform', bestFor: 'explainers, essays, plans, recaps' },
  'executive-report': {
    mood: 'crisp boardroom',
    bestFor: 'executive reports, decision memos, KPI reviews',
  },
  newspaper: { mood: 'broadsheet, no motion', bestFor: 'news digests, newsletters' },
  'paper-ink': { mood: 'warm, informal', bestFor: 'personal notes, retrospectives, guides' },
  'product-studio': { mood: 'polished launch', bestFor: 'product pages, launches, showcases' },
  'research-notebook': {
    mood: 'scholarly lab notebook',
    bestFor: 'research, benchmarks, evidence reports',
  },
  'swiss-clean': { mood: 'stark minimal grid', bestFor: 'proposals, comparisons, documentation' },
  'terminal-mono': { mood: 'hacker terminal, mono', bestFor: 'incidents, logs, CLI and code' },
  'warm-signal': { mood: 'friendly, spacious data', bestFor: 'status updates, roadmaps, metrics' },
};

/** The first family of a font stack, as an agent would name it. */
function family(stack: string | undefined): string {
  const first = (stack ?? '').split(',')[0]?.trim() ?? '';
  if (first.startsWith('AK ')) return first.slice(3);
  if (first === 'ui-serif') return 'system serif';
  if (first === 'ui-monospace') return 'system mono';
  return first === 'ui-sans-serif' ? 'system sans' : first;
}

/** A preset's tokens with its `extends` chain merged, root first. */
function merged(
  entries: Record<string, PresetEntry>,
  entry: PresetEntry,
): { light: Tokens; dark: Tokens } {
  const chain: PresetEntry[] = [];
  let current: PresetEntry | undefined = entry;
  while (current !== undefined && !chain.includes(current)) {
    chain.unshift(current);
    const parent: string | undefined = current.extends;
    current = parent === undefined ? undefined : entries[parent];
  }
  const light: Tokens = {};
  const dark: Tokens = {};
  for (const item of chain) {
    Object.assign(light, item.tokens);
    Object.assign(dark, item.dark);
  }
  return { light, dark };
}

function fonts(light: Tokens): string {
  const heading = family(light['font-heading']);
  const body = family(light['font-body']);
  return heading === body ? heading : `${heading} / ${body}`;
}

function swatch(tokens: Tokens): string {
  return ['color-background', 'color-text', 'color-accent']
    .map((token) => tokens[token] ?? '?')
    .join(' ');
}

/** The guide of a built-in preset; a user or project preset of the same name has none. */
function guideOf(entry: PresetEntry): PresetGuide | undefined {
  return entry.origin === 'built-in' ? PRESET_GUIDE[entry.name] : undefined;
}

export interface PresetSummary {
  name: string;
  origin: PresetEntry['origin'];
  mood?: string;
  bestFor?: string;
  /** Only for a preset without a guide entry. */
  description?: string;
  fonts: string;
  /** Light background, text and accent. */
  colors: string;
  file?: string;
}

/** The one-line form of a preset in a listing. */
export function presetSummary(
  entries: Record<string, PresetEntry>,
  entry: PresetEntry,
): PresetSummary {
  const { light } = merged(entries, entry);
  const guide = guideOf(entry);
  return {
    name: entry.name,
    origin: entry.origin,
    ...(guide ?? { description: entry.description }),
    fonts: fonts(light),
    colors: swatch(light),
    ...(entry.file === undefined ? {} : { file: entry.file }),
  };
}

export interface PresetDetail {
  name: string;
  origin: PresetEntry['origin'];
  description: string;
  mood?: string;
  bestFor?: string;
  fonts: { heading: string; body: string; mono: string };
  /** Background, text and accent per colour scheme. */
  colors: { light: string; dark: string };
  isDefault?: true;
  file?: string;
}

/** Everything about one preset. */
export function presetDetail(
  entries: Record<string, PresetEntry>,
  entry: PresetEntry,
): PresetDetail {
  const { light, dark } = merged(entries, entry);
  return {
    name: entry.name,
    origin: entry.origin,
    description: entry.description,
    ...guideOf(entry),
    fonts: {
      heading: family(light['font-heading']),
      body: family(light['font-body']),
      mono: family(light['font-mono']),
    },
    colors: { light: swatch(light), dark: swatch({ ...light, ...dark }) },
    ...(entry.name === DEFAULT_PRESET ? { isDefault: true as const } : {}),
    ...(entry.file === undefined ? {} : { file: entry.file }),
  };
}
