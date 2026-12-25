/**
 * The audience copy of a deck: what may be shown, shared or embedded in a
 * published file. It is an allowlist: a field reaches the copy only when it is
 * marked public below, so a new field stays private until someone classifies
 * it (a test fails until they do). Hidden slides, hidden objects and any asset
 * only they used are removed, as is where a design frame came from. Narration
 * and soundtrack are private unless `narration` asks for them. Ids are written
 * out first, and a hidden object never took layout space, so everything left
 * keeps its id and position.
 */

import { isPlainObject } from '../json.js';
import {
  assetReferenceId,
  parseEmbeddedAssets,
  referencedAssetIds,
} from '../spec/embedded-assets.js';
import { normalizeSpec } from '../spec/normalize.js';
import { withDeckIds } from './identity.js';
import type { DeckDocument, Slide } from './types.js';
import { OBJECT_TYPES } from './types.js';

type Visibility = 'public' | 'private';

const COMMON = {
  type: 'public',
  id: 'public',
  slot: 'public',
  frame: 'public',
  step: 'public',
  // Hidden objects are dropped whole; the flag itself never travels.
  hidden: 'private',
  animation: 'public',
  locks: 'private',
} as const;
const POINT = { x: 'public', y: 'public' } as const;
const TEXT_STYLE = { fontSize: 'public', align: 'public', color: 'public' } as const;

/** Visibility of every field of the deck schema. */
export const DECK_FIELD_VISIBILITY: Readonly<Record<string, Readonly<Record<string, Visibility>>>> =
  {
    deck: {
      kind: 'public',
      version: 'public',
      meta: 'public',
      theme: 'public',
      assets: 'public',
      slides: 'public',
      brand: 'private',
      layouts: 'public',
      captions: 'private',
      audio: 'private',
    },
    meta: { title: 'public', description: 'public', lang: 'public', author: 'public' },
    slide: {
      id: 'public',
      layout: 'public',
      objects: 'public',
      notes: 'private',
      duration: 'private',
      hidden: 'private',
      background: 'public',
      readingOrder: 'public',
      groups: 'public',
      sources: 'private',
      section: 'private',
      transition: 'public',
      narration: 'private',
    },
    group: { id: 'public', members: 'public', name: 'private' },
    text: { ...COMMON, ...TEXT_STYLE, text: 'public', items: 'public' },
    image: { ...COMMON, src: 'public', alt: 'public', fit: 'public' },
    shape: {
      ...COMMON,
      ...TEXT_STYLE,
      shape: 'public',
      fill: 'public',
      stroke: 'public',
      strokeWidth: 'public',
      text: 'public',
      alt: 'public',
    },
    table: { ...COMMON, columns: 'public', rows: 'public', alt: 'public' },
    chart: {
      ...COMMON,
      chart: 'public',
      categories: 'public',
      series: 'public',
      title: 'public',
      alt: 'public',
    },
    block: { ...COMMON, block: 'public', alt: 'public' },
    frame: { ...POINT, w: 'public', h: 'public', rotation: 'public' },
    listItem: { text: 'public', level: 'public' },
    series: { name: 'public', values: 'public' },
    animation: {
      order: 'public',
      id: 'public',
      kind: 'public',
      preset: 'public',
      keyframes: 'public',
      path: 'public',
      trigger: 'public',
      delayMs: 'public',
      durationMs: 'public',
      easing: 'public',
      group: 'public',
    },
    keyframe: {
      ...POINT,
      offset: 'public',
      scale: 'public',
      rotation: 'public',
      opacity: 'public',
    },
    pathPoint: { ...POINT, c1: 'public', c2: 'public' },
    controlPoint: POINT,
    transition: { kind: 'public', durationMs: 'public', easing: 'public', map: 'public' },
    morphPair: { from: 'public', to: 'public' },
    layout: { name: 'public', summary: 'private', slots: 'public' },
    slot: { name: 'public', box: 'public', accepts: 'public', flow: 'public', textStyle: 'public' },
    box: { ...POINT, w: 'public', h: 'public' },
    slotTextStyle: {
      font: 'public',
      size: 'public',
      minSize: 'public',
      weight: 'public',
      lineHeight: 'public',
      align: 'public',
      valign: 'public',
      color: 'public',
    },
  };

const OBJECT_CHILDREN = { frame: 'frame', animation: 'animation' };
/** The kind of the records nested under a field, filtered the same way. */
const CHILDREN: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  deck: { layouts: 'layout' },
  slide: { transition: 'transition' },
  text: { ...OBJECT_CHILDREN, items: 'listItem' },
  image: OBJECT_CHILDREN,
  shape: OBJECT_CHILDREN,
  table: OBJECT_CHILDREN,
  chart: { ...OBJECT_CHILDREN, series: 'series' },
  block: OBJECT_CHILDREN,
  animation: { keyframes: 'keyframe', path: 'pathPoint' },
  pathPoint: { c1: 'controlPoint', c2: 'controlPoint' },
  transition: { map: 'morphPair' },
  layout: { slots: 'slot' },
  slot: { box: 'box', textStyle: 'slotTextStyle' },
};

export interface AudienceOptions {
  /** Keep recorded narration, its captions and the soundtrack. */
  narration?: boolean;
}

const NARRATION_FIELDS = new Set(['narration', 'captions', 'audio']);

/** The public fields of a record, in their original order. */
function publicFields<T extends object>(kind: string, record: T, keep = new Set<string>()): T {
  const fields = DECK_FIELD_VISIBILITY[kind] ?? {};
  const entries = Object.entries(record)
    .filter(([key]) => fields[key] === 'public' || keep.has(key))
    .map(([key, value]) => {
      const child = CHILDREN[kind]?.[key];
      return [key, child === undefined ? value : publicRecords(child, value)];
    });
  return Object.fromEntries(entries) as T;
}

/** A record or a list of records; text and span lists pass through. */
function publicRecords(kind: string, value: unknown): unknown {
  const one = (entry: unknown) => (isPlainObject(entry) ? publicFields(kind, entry) : entry);
  return Array.isArray(value) ? value.map(one) : one(value);
}

/** Morph pairs may only name objects that are still there. */
function pruneMorphs(slides: Slide[]): void {
  const ids = new Set(slides.flatMap((slide) => (slide.objects ?? []).map((o) => o.id as string)));
  for (const { transition } of slides) {
    if (transition?.map === undefined) continue;
    transition.map = transition.map
      .map((pair) => ({ from: pair.from, to: pair.to.filter((id) => ids.has(id)) }))
      .filter((pair) => ids.has(pair.from) && pair.to.length > 0);
    if (transition.map.length === 0) delete transition.map;
  }
}

/**
 * The assets the slides use, read from asset fields only: visible text that
 * happens to spell `asset:<id>` must not carry a private file into the copy.
 */
function usedAssetIds(deck: DeckDocument): Set<string> {
  const used = new Set<string>();
  const sounds = [deck.audio?.src, ...deck.slides.map((slide) => slide.narration?.audio)];
  for (const reference of sounds) {
    const id = assetReferenceId(reference);
    if (id !== undefined) used.add(id);
  }
  // Parsed on the first widget that names a file, then shared by the rest.
  let embedded: ReturnType<typeof parseEmbeddedAssets> | undefined;
  for (const object of deck.slides.flatMap((slide) => slide.objects ?? [])) {
    if (object.type === 'image') {
      const id = assetReferenceId(object.src);
      if (id !== undefined) used.add(id);
    } else if (object.type === 'block' && referencedAssetIds(object.block).size > 0) {
      // The page compiler knows which props of a widget take a file.
      embedded ??= parseEmbeddedAssets(deck.assets);
      const page = normalizeSpec(
        { version: 1, meta: { title: deck.meta.title }, blocks: [object.block] },
        { embedded },
      );
      for (const id of page.usedAssets) used.add(id);
    }
  }
  return used;
}

/**
 * A design frame's pinned copy is what a slide shows. Where it came from (a
 * path on the author's disk) and what a refresh may change are not.
 */
function withoutFrameSources(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutFrameSources);
  if (typeof value !== 'object' || value === null) return value;
  const record = value as Record<string, unknown>;
  const frame = record.type === 'canvas-frame';
  return Object.fromEntries(
    Object.entries(record)
      .filter(([key]) => !frame || (key !== 'source' && key !== 'locks'))
      .map(([key, child]) => [key, withoutFrameSources(child)]),
  );
}

/** The words for each private field; a field with none is named by itself. */
const PRIVATE_WORDS: Readonly<Record<string, string>> = {
  'slide.notes': 'speaker notes',
  'slide.sources': 'sources',
  'slide.duration': 'timing and sections',
  'slide.section': 'timing and sections',
  'slide.narration': 'narration',
  'deck.brand': 'the brand kit',
  'deck.captions': 'caption settings',
  'deck.audio': 'the soundtrack',
  'group.name': 'group names',
  'layout.summary': 'layout summaries',
  ...Object.fromEntries(['text', ...OBJECT_TYPES].map((kind) => [`${kind}.locks`, 'locks'])),
};
const PRIVATE_ORDER = ['speaker notes', 'sources', 'hidden slides', 'hidden objects'];
const PRIVATE_LAST = ['timing and sections', 'narration', 'the brand kit'];

/**
 * What the audience copy of a deck drops, in words, for telling whoever holds
 * the full spec. It follows the rules `audienceDeck` follows.
 */
export function privateParts(deck: DeckDocument): string[] {
  const found = new Set<string>();
  const walk = (kind: string, value: unknown): void => {
    if (Array.isArray(value)) {
      for (const entry of value) walk(kind, entry);
      return;
    }
    if (!isPlainObject(value)) return;
    // The full spec also holds whatever a hidden slide or object carries.
    if (value.hidden === true) found.add(kind === 'slide' ? 'hidden slides' : 'hidden objects');
    for (const [key, child] of Object.entries(value)) {
      if (child === undefined || key === 'hidden') continue;
      if (DECK_FIELD_VISIBILITY[kind]?.[key] !== 'public') {
        found.add(PRIVATE_WORDS[`${kind}.${key}`] ?? key);
      } else if (kind === 'deck' && key === 'slides') {
        walk('slide', child);
      } else if (kind === 'slide' && key === 'objects') {
        for (const object of child as Array<{ type: string }>) walk(object.type, object);
      } else if (kind === 'slide' && key === 'groups') {
        walk('group', child);
      } else if (key === 'block' && kind === 'block') {
        if (JSON.stringify(withoutFrameSources(child)) !== JSON.stringify(child)) {
          found.add('design frame sources');
        }
      } else {
        const nested = CHILDREN[kind]?.[key];
        if (nested !== undefined) walk(nested, child);
      }
    }
  };
  walk('deck', deck);
  const assets = Object.keys(deck.assets ?? {});
  if (assets.length > 0) {
    const kept = audienceDeck(deck).assets ?? {};
    if (assets.some((id) => !Object.hasOwn(kept, id))) found.add('unused assets');
  }
  const rank = (part: string) =>
    PRIVATE_ORDER.includes(part)
      ? PRIVATE_ORDER.indexOf(part)
      : PRIVATE_ORDER.length +
        (PRIVATE_LAST.includes(part) ? PRIVATE_LAST.indexOf(part) : PRIVATE_LAST.length);
  return [...found].sort((a, b) => rank(a) - rank(b));
}

export function audienceDeck(deck: DeckDocument, options: AudienceOptions = {}): DeckDocument {
  const source = withDeckIds(deck);
  const keep = options.narration === true ? NARRATION_FIELDS : new Set<string>();
  const slides = source.slides
    .filter((slide) => slide.hidden !== true)
    .map((slide) => {
      const copy = publicFields('slide', slide, keep);
      if (copy.objects === undefined) return copy;
      copy.objects = copy.objects
        .filter((object) => object.hidden !== true)
        .map((object) => {
          const shown = publicFields(OBJECT_TYPES.includes(object.type) ? object.type : '', object);
          if (shown.type === 'block') {
            shown.block = withoutFrameSources(shown.block) as Record<string, unknown>;
          }
          return shown;
        });
      const kept = new Set(copy.objects.map((object) => object.id as string));
      if (copy.readingOrder !== undefined) {
        copy.readingOrder = copy.readingOrder.filter((id) => kept.has(id));
      }
      if (copy.groups !== undefined) {
        copy.groups = copy.groups
          .map((group) =>
            publicFields('group', { ...group, members: group.members.filter((m) => kept.has(m)) }),
          )
          .filter((group) => group.members.length > 1);
        if (copy.groups.length === 0) delete copy.groups;
      }
      return copy;
    });
  pruneMorphs(slides);
  const result = publicFields('deck', { ...source, slides }, keep);
  result.meta = publicFields('meta', result.meta);
  if (result.assets !== undefined) {
    const used = usedAssetIds(result);
    const assets = Object.entries(result.assets).filter(([id]) => used.has(id));
    if (assets.length === 0) delete result.assets;
    else result.assets = Object.fromEntries(assets);
  }
  return result;
}
