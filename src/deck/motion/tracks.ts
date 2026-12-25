/**
 * Editing animation tracks: add, change, reorder, remove and choreograph from
 * story beats. Each is one deck transaction, so it is undone as one step, and
 * every object whose motion would change is checked for its motion lock first.
 */

import { freshId } from '../../spec/block-references.js';
import {
  type DeckEditResult,
  type Draft,
  edit,
  findObject,
  findSlide,
  guard,
  Refusal,
} from '../edit-core.js';
import { resolveDeck } from '../geometry.js';
import type { DeckDocument, DeckObject, Slide } from '../types.js';
import type { Animation } from './motion-schema.js';
import { presetNames } from './presets.js';
import { orderedTracks } from './timeline.js';

export type TrackInput = Partial<Omit<Animation, 'kind'>> & { kind: Animation['kind'] };

/** One click of a story: what it brings in, and how. */
export interface Beat {
  /** Object or group ids of the slide, in the order they appear. */
  objects: string[];
  /** An entrance preset, default `rise`. */
  preset?: string;
  /** `together` (default) or one after the other. */
  flow?: 'together' | 'sequence';
  durationMs?: number;
}

const DEFAULTS = { delayMs: 0, durationMs: 400, easing: 'standard' } as const;

/** Settings a track shares with the other tracks of its group. */
const SHARED = new Set(['preset', 'trigger', 'delayMs', 'durationMs', 'easing']);

const tracksOf = (slide: Slide): Animation[] =>
  (slide.objects ?? []).flatMap((object) => object.animation ?? []);

function trackIn(deck: DeckDocument, objectId: string, trackId: string) {
  const found = findObject(deck, objectId);
  const track = found.object.animation?.find((entry) => entry.id === trackId);
  if (track === undefined) throw new Refusal('deck/unknown-track', `no track "${trackId}"`);
  return { ...found, track };
}

function put(object: DeckObject, list: Animation[]): void {
  if (list.length === 0) delete object.animation;
  else object.animation = list;
}

function newTrack(slide: Slide, object: DeckObject, input: TrackInput): Animation {
  const taken = new Set(tracksOf(slide).map((track) => track.id));
  const order = Math.max(0, ...tracksOf(slide).map((track) => track.order ?? 0));
  return {
    ...DEFAULTS,
    trigger: 'click',
    preset: input.kind === 'emphasis' ? 'pulse' : 'fade',
    ...(order === 0 ? {} : { order: order + 1 }),
    ...structuredClone(input),
    id: freshId(input.id ?? `${object.id}-${input.kind}`.slice(0, 60), taken),
  };
}

export function addTrack(deck: DeckDocument, objectId: string, input: TrackInput): DeckEditResult {
  return edit(deck, (draft: Draft) => {
    const { slide, object, path } = findObject(draft.deck, objectId);
    guard(object, 'motion', `${path}.animation`);
    const track = newTrack(slide, object, input);
    put(object, [...(object.animation ?? []), track]);
    draft.created.push(track.id);
  });
}

/**
 * Change a track; `null` removes a field. Timing and preset also change the
 * other tracks of its `group`.
 */
export function updateTrack(
  deck: DeckDocument,
  objectId: string,
  trackId: string,
  changes: Record<string, unknown>,
): DeckEditResult {
  return edit(deck, (draft: Draft) => {
    const { slide, object, track } = trackIn(draft.deck, objectId, trackId);
    const names = Object.keys(changes).filter((key) => key !== 'id' && key !== 'kind');
    for (const entry of slide.objects ?? []) {
      for (const other of entry.animation ?? []) {
        const own = entry === object && other === track;
        const grouped = track.group !== undefined && other.group === track.group;
        const keys = names.filter((key) => own || (grouped && SHARED.has(key)));
        if (keys.length === 0) continue;
        guard(entry, 'motion', `object "${entry.id}".animation`);
        const record = other as unknown as Record<string, unknown>;
        for (const key of keys) {
          if (key === '__proto__') continue;
          if (changes[key] === null) delete record[key];
          else record[key] = structuredClone(changes[key]);
        }
      }
    }
  });
}

export function removeTrack(deck: DeckDocument, objectId: string, trackId: string): DeckEditResult {
  return edit(deck, (draft: Draft) => {
    const { object, path, track } = trackIn(draft.deck, objectId, trackId);
    guard(object, 'motion', `${path}.animation`);
    put(
      object,
      (object.animation as Animation[]).filter((entry) => entry !== track),
    );
  });
}

/** Move a track to a position in the slide's running order. */
export function moveTrack(
  deck: DeckDocument,
  slideId: string,
  trackId: string,
  toIndex: number,
): DeckEditResult {
  return edit(deck, (draft: Draft) => {
    const { slide } = findSlide(draft.deck, slideId);
    const running = runningTracks(draft.deck, slideId);
    if (running.length === 0) throw new Refusal('deck/unknown-track', `no track "${trackId}"`);
    const from = running.findIndex((entry) => entry.track.id === trackId);
    if (from < 0) throw new Refusal('deck/unknown-track', `no track "${trackId}"`);
    if (!Number.isFinite(toIndex)) throw new Refusal('deck/index', 'the position must be a number');
    const to = Math.max(0, Math.min(Math.trunc(toIndex), running.length - 1));
    if (to === from) return;
    // A locked object keeps its place among the cues that run before and after it.
    const [moved] = running.splice(from, 1) as [(typeof running)[number]];
    const passed = running.slice(Math.min(from, to), Math.max(from, to));
    running.splice(to, 0, moved);
    for (const entry of [moved, ...passed]) {
      const object = slide.objects?.find((own) => own.id === entry.object.id) as DeckObject;
      guard(object, 'motion', `object "${object.id}".animation`);
    }
    running.forEach((entry, order) => {
      const object = slide.objects?.find((own) => own.id === entry.object.id) as DeckObject;
      const track = object.animation?.find((own) => own.id === entry.track.id) as Animation;
      if (track.order !== order) track.order = order;
    });
  });
}

/** The slide's tracks in the order they run. */
function runningTracks(deck: DeckDocument, slideId: string) {
  const resolved = resolveDeck(deck).slides.find((entry) => entry.id === slideId);
  if (resolved === undefined) return [];
  return orderedTracks(
    resolved.readingOrder.flatMap(
      (id) => resolved.objects.find((object) => object.id === id) ?? [],
    ),
  );
}

/**
 * Turn story beats into entrance builds, one click each. They run ahead of the
 * exits and emphases the slide keeps; a locked object keeps its place.
 */
export function choreographSlide(
  deck: DeckDocument,
  slideId: string,
  beats: readonly Beat[],
): DeckEditResult {
  return edit(deck, (draft: Draft) => {
    const { slide } = findSlide(draft.deck, slideId);
    const running = runningTracks(draft.deck, slideId);
    const beaten = new Set(
      beats.flatMap((beat) =>
        beat.objects.flatMap(
          (id) => slide.groups?.find((group) => group.id === id)?.members ?? [id],
        ),
      ),
    );
    // What stays ahead of the beats: a locked object's cues, and the entrances
    // of objects that no beat names.
    const locked = new Set(
      (slide.objects ?? []).filter((o) => o.locks?.includes('motion')).map((o) => o.id),
    );
    const ahead = running.filter(
      ({ object, track }) =>
        locked.has(object.id) || (track.kind === 'entrance' && !beaten.has(object.id)),
    );
    let order = Math.max(0, ...ahead.map(({ track }) => track.order ?? 0));
    const used = new Set<string>();
    for (const beat of beats) {
      const preset = beat.preset ?? 'rise';
      if (!presetNames('entrance').includes(preset)) {
        throw new Refusal(
          'deck/unknown-preset',
          `"${preset.slice(0, 40)}" is not an entrance preset; use ${presetNames('entrance').join(', ')}`,
        );
      }
      const ids = beat.objects.flatMap(
        (id) => slide.groups?.find((group) => group.id === id)?.members ?? [id],
      );
      ids.forEach((id, n) => {
        const object = slide.objects?.find((entry) => entry.id === id);
        if (object === undefined) {
          throw new Refusal('deck/unknown-object', `no object "${id}" on slide "${slideId}"`);
        }
        if (used.has(id)) throw new Refusal('deck/value', `"${id}" is in two beats`);
        used.add(id);
        guard(object, 'motion', `object "${id}"`);
        const kept = (object.animation ?? []).filter((track) => track.kind !== 'entrance');
        put(object, kept);
        delete object.step;
        order += 1;
        const track = newTrack(slide, object, {
          kind: 'entrance',
          preset,
          trigger: n === 0 ? 'click' : beat.flow === 'sequence' ? 'after' : 'with',
          durationMs: beat.durationMs ?? DEFAULTS.durationMs,
        });
        put(object, [{ ...track, order }, ...kept]);
        draft.created.push(track.id);
      });
    }
    for (const entry of running) {
      if (ahead.includes(entry) || (beaten.has(entry.object.id) && entry.track.kind === 'entrance'))
        continue;
      const object = slide.objects?.find((own) => own.id === entry.object.id) as DeckObject;
      const track = object.animation?.find((own) => own.id === entry.track.id) as Animation;
      order += 1;
      track.order = order;
    }
  });
}
