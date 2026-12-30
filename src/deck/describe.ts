/** Compact, progressive discovery of the deck contract. */

import { LAYOUTS } from './layouts.js';
import { DECK_JSON_SCHEMA, DECK_LIMITS, DECK_OBJECT_SCHEMAS, type Schema } from './schema.js';
import { STAGE } from './stage.js';
import { OBJECT_TYPES } from './types.js';

function kind(schema: Schema): string {
  if (schema.$ref !== undefined) return schema.$ref.slice('#/$defs/'.length);
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.enum !== undefined) return schema.enum.join('|');
  if (schema.anyOf !== undefined) return [...new Set(schema.anyOf.map(kind))].join('|');
  if (schema.type === 'array') return `[${schema.items === undefined ? '' : kind(schema.items)}]`;
  if (schema.type === 'object' && schema.properties !== undefined) {
    return `{${Object.entries(schema.properties)
      .map(([key, value]) => `${key}${schema.required?.includes(key) ? '' : '?'}: ${kind(value)}`)
      .join(', ')}}`;
  }
  return schema.type ?? 'any';
}

/** Named only, to keep discovery short; the JSON schema has their shapes. */
const ADVANCED = ['animation', 'transition', 'narration', 'brand', 'layouts', 'captions', 'audio'];

function fields(schema: Schema, skip: readonly string[] = []): string[] {
  return Object.entries(schema.properties ?? {})
    .filter(([key]) => !skip.includes(key) && !ADVANCED.includes(key))
    .map(([key, value]) => `${key}${schema.required?.includes(key) ? '' : '?'}: ${kind(value)}`);
}

const SHARED = ['type', 'id', 'slot', 'frame', 'step', 'hidden', 'locks'];

export interface DeckDescription {
  document: string[];
  slide: string[];
  object: string[];
  objects: Record<string, string[]>;
  layouts: Record<string, string>;
  /** What the slots take and how several objects share one. */
  slots: string[];
  stage: string;
  /** How `patch` addresses a slide and an object. */
  pointers: string;
  /** Optional fields whose shapes are only in `schema/deck.v1.json`. */
  advanced: readonly string[];
  /** What the output does not show. */
  support: string;
  limits: typeof DECK_LIMITS;
  example: string;
}

/** What one object of a side-by-side slot stands for. */
const ROW_SLOTS: Readonly<Record<string, string>> = {
  'kpi.metrics': 'one text object per figure; paragraph 1 is the figure, the next its caption',
  'process.steps': 'one text object per step, numbered; paragraph 1 names it',
  'roadmap.phases':
    'one text object per phase; paragraph 1 names it, the next lines say what it brings',
};

function slotRules(): string[] {
  const takes = new Map<string, string[]>();
  for (const layout of LAYOUTS) {
    for (const slot of layout.slots) {
      if (slot.accepts.join() === 'text') continue;
      const types =
        slot.accepts.length === OBJECT_TYPES.length ? 'any type' : slot.accepts.join('|');
      takes.set(types, [...(takes.get(types) ?? []), `${layout.name}.${slot.name}`]);
    }
  }
  return [
    'A slot takes text unless listed here. An object without "slot" takes the first empty one for its type.',
    ...[...takes].map(([types, slots]) => `${types}: ${slots.join(', ')}`),
    'agenda.body: one text object with items, one item per topic',
    'Objects sharing a slot stack top to bottom, but sit side by side in:',
    ...Object.entries(ROW_SLOTS).map(([slot, meaning]) => `${slot}: ${meaning}`),
  ];
}

export function describeDeck(): DeckDescription {
  const slide = DECK_JSON_SCHEMA.properties?.slides?.items as Schema;
  const anyObject = DECK_OBJECT_SCHEMAS.text;
  return {
    document: fields(DECK_JSON_SCHEMA),
    slide: fields(slide, ['objects', 'layout']).concat(
      'layout: a name below, or one of the deck layouts',
      'objects?: [object] (back to front)',
    ),
    object: fields(anyObject).filter((line) => SHARED.includes(line.split(/[?:]/u)[0] as string)),
    objects: Object.fromEntries(
      OBJECT_TYPES.map((type) => [type, fields(DECK_OBJECT_SCHEMAS[type], SHARED)]),
    ),
    layouts: Object.fromEntries(
      LAYOUTS.map((layout) => [layout.name, layout.slots.map((slot) => slot.name).join(', ')]),
    ),
    slots: slotRules(),
    stage: `${STAGE.width} x ${STAGE.height} units, origin top left`,
    pointers: DECK_POINTERS,
    advanced: ADVANCED,
    support: UNPLAYED,
    limits: DECK_LIMITS,
    example: EXAMPLE_DECK,
  };
}

const UNPLAYED =
  'The web deck and the PowerPoint, PDF and PNG exports draw the `brand` palette, fonts and first logo and the deck-local `layouts` a slide names. Brand `references` are never compiled. The web deck plays `animation` tracks and slide `transition`. Reduced motion, phones, print and those exports show every object at its frame, and the export says so. The MP4 and WebM exports (`export --format mp4|webm`) play `narration`, `captions` and `audio`. The web deck and the other exports do not, and nothing says so. A slide in a video needs narration, `duration` or a rehearsal file, and each click of a narrated slide a cue {cueId: "step:1" or an animation id, atMs}.';

const DECK_POINTERS =
  '/slides/@<slide id> and /slides/@<slide id>/objects/@<object id>, then the field, e.g. /slides/@revenue/objects/@revenue-chart/series';

export const EXAMPLE_DECK = `kind: deck
version: 1
meta: { title: Quarterly review, lang: en }
theme: editorial
slides:
  - layout: cover
    objects:
      - { type: text, slot: title, text: Quarterly review }
  - layout: chart
    notes: Pause on the second quarter.
    objects:
      - { type: text, text: Revenue grew }
      - { type: chart, chart: column, categories: [Q1, Q2], series: [{ name: Revenue, values: [12, 18] }] }
`;

export function formatDeckDescription(described: DeckDescription): string {
  const lines = [
    'deck (kind: deck, version: 1)',
    ...described.document.map((l) => `  ${l}`),
    'slide',
    ...described.slide.map((l) => `  ${l}`),
    'every object',
    ...described.object.map((l) => `  ${l}`),
  ];
  for (const [type, list] of Object.entries(described.objects)) {
    lines.push(`object ${type}`, ...list.map((l) => `  ${l}`));
  }
  lines.push('layouts (slots in reading order)');
  for (const [name, slots] of Object.entries(described.layouts)) {
    lines.push(`  ${name}: ${slots || '(free frames only)'}`);
  }
  lines.push('slot rules', ...described.slots.map((l) => `  ${l}`));
  lines.push(`advanced (shapes in schema/deck.v1.json): ${described.advanced.join(', ')}`);
  lines.push(described.support);
  lines.push(`patch paths: ${described.pointers}`);
  lines.push(`stage: ${described.stage}`, 'example', described.example);
  return lines.join('\n');
}
