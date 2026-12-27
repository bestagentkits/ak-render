/**
 * Locks for edits that do not go through the deck operations: a patch or a
 * whole replacement is refused when it changes what a lock protects. Unlocking
 * is its own edit, so removing `locks` and changing the object in one step is
 * refused too. The rules match `operations.ts`.
 */

import type { Diagnostic } from '../../diagnostics.js';
import { canonicalStringify, isPlainObject, type JsonValue } from '../../json.js';
import { assetReferenceId } from '../../spec/embedded-assets.js';
import type { JsonPatchOperation } from '../../spec/patch.js';
import { deckFonts, drawnFrames, slideFrames } from '../geometry.js';
import { deckIds } from '../identity.js';
import { getLayout, type Layout } from '../layouts.js';
import type { Frame } from '../stage.js';
import type { DeckDocument, DeckObject, LockKind, Slide } from '../types.js';
import { validateDeck } from '../validate.js';
import { type Layer, repaintMessage, repaints } from './paint-order.js';
import { successors } from './slide-succession.js';

const GEOMETRY = ['slot', 'frame'];
const MOTION = ['step', 'animation'];
const NOT_CONTENT = new Set(['id', 'locks', ...GEOMETRY, ...MOTION]);

export interface LockOverride {
  object: string;
  locks: LockKind[];
}

interface Placed {
  object: DeckObject;
  slide: Slide;
  /** The slide's layout, built in or the deck's own. */
  layout?: Layout | undefined;
  slideId: string;
  path: string;
  /** Where it is drawn, and the slot it has. */
  frame?: unknown;
  slot?: string | undefined;
  /** Where its layout and its own frame put it, and whether it is drawn as a card. */
  home?: unknown;
  card?: boolean;
  /** The visible objects of its slot, itself included. */
  sharers?: string[];
}

function place(deck: DeckDocument): Map<string, Placed> {
  const out = new Map<string, Placed>();
  const ids = deckIds(deck);
  const fonts = deckFonts(deck);
  deck.slides.forEach((slide, i) => {
    const objects = slide.objects ?? [];
    const layout = getLayout(slide.layout, deck.layouts);
    const frames = layout === undefined ? [] : drawnFrames(layout, objects, fonts);
    const homes = layout === undefined ? [] : slideFrames(layout, objects);
    objects.forEach((object, j) => {
      out.set(ids.objects[i]?.[j] as string, {
        object,
        slide,
        layout,
        slideId: ids.slides[i] as string,
        path: `slides[${i}].objects[${j}]`,
        frame: frames[j]?.frame,
        slot: frames[j]?.slot?.name,
        home: homes[j]?.frame,
        card: frames[j]?.card === true,
        sharers: (ids.objects[i] ?? []).filter(
          (_, k) => !objects[k]?.hidden && frames[k]?.slot === frames[j]?.slot,
        ),
      });
    });
  });
  return out;
}

const same = (a: unknown, b: unknown): boolean =>
  a === undefined || b === undefined
    ? a === b
    : canonicalStringify(a as JsonValue) === canonicalStringify(b as JsonValue);

function changed(before: object, after: object, keys: Iterable<string>): boolean {
  const a = before as Record<string, unknown>;
  const b = after as Record<string, unknown>;
  return [...keys].some((key) => !same(a[key], b[key]));
}

/** A box with no turn written is a box turned by none. */
const unturned = (frame: unknown): unknown =>
  isPlainObject(frame) ? { rotation: 0, ...frame } : frame;

/**
 * Whether the object is still on its slide, in its slot and in the box it is
 * drawn in, however the deck writes that. A free object may also lose a slot
 * its new layout does not offer, which is how a change of layout pins it.
 */
function keptPlace(was: Placed, now: Placed): boolean {
  if (was.slideId !== now.slideId || !same(unturned(was.frame), unturned(now.frame))) return false;
  // Nothing is drawn to compare, so hold the deck to what it says.
  if (was.frame === undefined) return !changed(was.object, now.object, GEOMETRY);
  if (was.slot === now.slot) return true;
  const offered = now.layout?.slots.find((entry) => entry.name === was.slot);
  return now.slot === undefined && offered?.accepts.includes(now.object.type) !== true;
}

const assetsOf = (deck: unknown): Record<string, unknown> =>
  isPlainObject(deck) && isPlainObject(deck.assets) ? deck.assets : {};

/** The asset ids anything in `value` shows, a widget's included. */
function assetUses(value: unknown, into = new Set<string>()): Set<string> {
  if (typeof value === 'string') {
    const id = assetReferenceId(value);
    if (id !== undefined) into.add(id);
  } else if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) assetUses(item, into);
  }
  return into;
}

/**
 * The locks of `was` whose protection `now` does not honour. Where the decks do
 * not validate (`drawn` false), geometry is compared as it is written.
 */
function brokenLocks(
  was: Placed,
  now: Placed | undefined,
  newAsset: (id: string) => boolean,
  drawn: boolean,
) {
  const locks = locksOf(was.object);
  if (now === undefined) return locks;
  const content = [...Object.keys(was.object), ...Object.keys(now.object)].filter(
    (key) => key !== 'hidden' && !NOT_CONTENT.has(key),
  );
  // Absent and false are the same visibility; a hidden slide hides what it holds.
  const hidden = (at: Placed) => Boolean(at.object.hidden);
  const concealed = hidden(was) !== hidden(now) || (!was.slide.hidden && now.slide.hidden);
  return locks.filter((lock) => {
    if (lock === 'content') {
      return (
        concealed ||
        changed(was.object, now.object, content) ||
        [...assetUses(was.object)].some(newAsset)
      );
    }
    if (lock === 'geometry') {
      if (drawn) return !keptPlace(was, now);
      return (
        was.slideId !== now.slideId ||
        !same(was.frame, now.frame) ||
        changed(was.object, now.object, GEOMETRY)
      );
    }
    return (
      changed(was.object, now.object, MOTION) || !same(was.slide.transition, now.slide.transition)
    );
  });
}

/**
 * Where the objects of a deck that does not validate sit, as written: by their
 * id, else their place. The layout name stands in for the resolved frame.
 */
function placeRaw(deck: unknown): Map<string, Placed> {
  const out = new Map<string, Placed>();
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  list(isPlainObject(deck) ? deck.slides : undefined).forEach((slide, i) => {
    if (!isPlainObject(slide)) return;
    list(slide.objects).forEach((object, j) => {
      if (!isPlainObject(object)) return;
      const path = `slides[${i}].objects[${j}]`;
      out.set(typeof object.id === 'string' ? object.id : path, {
        object: object as unknown as DeckObject,
        slide: slide as unknown as Slide,
        slideId: typeof slide.id === 'string' ? slide.id : `slides[${i}]`,
        path,
        frame: slide.layout,
      });
    });
  });
  return out;
}

const locksOf = (object: DeckObject): LockKind[] =>
  Array.isArray(object.locks) ? object.locks : [];

/** The objects of a deck, valid or not, that carry a lock. */
export function lockedIds(deck: unknown): string[] {
  return [...placeRaw(deck)].flatMap(([id, { object }]) =>
    locksOf(object).length > 0 ? [id] : [],
  );
}

const layers = (placed: Map<string, Placed>, slide: string): Layer[] =>
  [...placed]
    .filter(([, at]) => at.slideId === slide)
    .map(([id, at]) => ({
      id,
      locked: locksOf(at.object).includes('geometry'),
      // A deck that does not validate has a layout name here, not a frame.
      frame: typeof at.frame === 'object' ? (at.frame as Frame) : undefined,
      object: at.object,
    }));

/** An object on the slide that took another's place counts as staying there. */
function standIn(from: DeckDocument, to: DeckDocument, next: Map<string, Placed>): void {
  const [then, now] = [deckIds(from).slides, deckIds(to).slides];
  const replaced = new Map(
    [...successors(then, now)].map(([i, j]) => [now[j] as string, then[i] as string]),
  );
  for (const placed of next.values()) {
    placed.slideId = replaced.get(placed.slideId) ?? placed.slideId;
  }
}

/** Whether objects only left the slot of this one, on the same layout. */
const thinned = (was: Placed, now: Placed): boolean => {
  const [before, after] = [was.sharers ?? [], now.sharers ?? []];
  const slot = (at: Placed) => at.layout?.slots.find((s) => s.name === at.slot);
  return (
    was.slide.layout === now.slide.layout &&
    was.slot !== undefined &&
    after.length < before.length &&
    slot(was)?.flow === slot(now)?.flow &&
    same(slot(was)?.box, slot(now)?.box) &&
    same(
      before.filter((other) => after.includes(other)),
      after,
    )
  );
};

/**
 * A card is as tall as the words and fonts of its row need, so an edit to
 * either would move a geometry-locked one. Objects of any kind can also lose
 * neighbours in a shared slot. Writes their drawn boxes and slots into
 * `after`, as the deck operations do, and returns the operations that did it.
 * Every writer of a whole deck or of operations on one calls this before it
 * checks locks. An edit to the locked object's own place is left to be refused.
 */
export function pinLockedCards(before: unknown, after: JsonValue): JsonPatchOperation[] {
  const from = validateDeck(before).deck;
  const to = validateDeck(after).deck;
  if (from === undefined || to === undefined) return [];
  const next = place(to);
  standIn(from, to, next);
  const ops: JsonPatchOperation[] = [];
  for (const [id, was] of place(from)) {
    const now = next.get(id);
    if (now === undefined || now.slideId !== was.slideId) continue;
    if (![was, now].every((at) => locksOf(at.object).includes('geometry'))) continue;
    if (!same(unturned(was.object.frame), unturned(now.object.frame))) continue;
    if (was.slot !== now.slot || same(was.frame, now.frame)) continue;
    // Reflowing card text leaves its layout box intact. In every other
    // case pin only when neighbours left the slot, in the same layout.
    if (!(was.card && same(was.home, now.home)) && !thinned(was, now)) continue;
    const [, i, j] = /^slides\[(\d+)\]\.objects\[(\d+)\]$/u.exec(now.path) as RegExpExecArray;
    const slide = (after as unknown as DeckDocument).slides[Number(i)] as Slide;
    const object = slide.objects?.[Number(j)] as DeckObject;
    const path = `/slides/${i}/objects/${j}`;
    const slotted = object.slot !== was.slot;
    object.frame = { ...(was.frame as Frame) };
    if (slotted) object.slot = was.slot as string;
    ops.push({ op: 'add', path: `${path}/frame`, value: { ...(was.frame as Frame) } });
    if (slotted) ops.push({ op: 'add', path: `${path}/slot`, value: was.slot as string });
  }
  return ops;
}

/** Both decks placed, and what of the second breaks the locks of the first. */
function compare(before: unknown, after: unknown) {
  const from = validateDeck(before).deck;
  const to = validateDeck(after).deck;
  // A deck with errors can still be locked: compare it as it is written.
  const valid = from !== undefined && to !== undefined;
  const [was, next] = valid ? [place(from), place(to)] : [placeRaw(before), placeRaw(after)];
  if (valid) standIn(from, to, next);
  const [old, young] = [assetsOf(before), assetsOf(after)];
  const newAsset = (id: string) => !same(old[id], young[id]);
  const locked = [...was].filter(([, placed]) => locksOf(placed.object).length > 0);
  const repainted = [...new Set(locked.map(([, placed]) => placed.slideId))].flatMap((slide) =>
    repaints(layers(was, slide), layers(next, slide)),
  );
  const found = locked.map(([id, placed]) => {
    const now = next.get(id);
    const broken = new Set(brokenLocks(placed, now, newAsset, valid));
    const repaint = repainted.find((pair) => pair.locked === id);
    // Kept as it was by the change itself, not only by what it protects.
    const kept = now === undefined ? [] : locksOf(now.object);
    const dropped = locksOf(placed.object).filter((lock) => !kept.includes(lock));
    return { id, placed, now, broken, repaint, dropped };
  });
  return { next, found };
}

/**
 * One error per locked object the change would break. `unlocked` holds the
 * paths, in `after`, of the objects whose `locks` an operation of their own
 * edited; dropping a lock any other way, as a replacement without `locks`
 * would, is refused.
 */
export function lockViolations(
  before: unknown,
  after: unknown,
  unlocked: ReadonlySet<string> = new Set(),
): Diagnostic[] {
  const { next, found } = compare(before, after);
  const out: Diagnostic[] = [];
  for (const { id, placed, now, broken, repaint, dropped } of found) {
    const lock = locksOf(placed.object).find((kind) => broken.has(kind));
    const lost = now !== undefined && unlocked.has(now.path) ? undefined : dropped[0];
    const refuse = (kind: LockKind, message: string, at = placed.path, nodeId = id) =>
      out.push({
        code: 'SPEC_PATCH_ERROR',
        severity: 'error',
        path: at,
        nodeId,
        message,
        details: { rule: 'deck/locked', lock: kind },
      });
    if (lock !== undefined && (now === undefined || now.slideId !== placed.slideId)) {
      // Gone, or only its id is: an unlock is never the way round that.
      refuse(
        lock,
        `object "${id}" has a ${lock} lock and this change does not keep it on its slide. To keep it, send the slide and object ids as read from get; removing the lock is the user's choice`,
      );
    } else if (lock !== undefined) {
      refuse(
        lock,
        `object "${id}" has a ${lock} lock; keep what it protects. Removing the lock is the user's choice, in its own edit`,
      );
    } else if (repaint !== undefined) {
      const moved = next.get(repaint.other);
      refuse('geometry', repaintMessage(repaint.other, repaint), moved?.path, repaint.other);
    } else if (lost !== undefined) {
      refuse(
        lost,
        `this edit drops the ${lost} lock of object "${id}"; keep its "locks", or unlock with an operation on them in its own edit`,
      );
    }
  }
  return out.slice(0, 10);
}

/** Every lock of `before` that going to `after` would override or remove. */
export function lockOverrides(before: unknown, after: unknown): LockOverride[] {
  return compare(before, after).found.flatMap(({ id, placed, broken, repaint, dropped }) => {
    const locks = locksOf(placed.object).filter(
      (lock) =>
        broken.has(lock) ||
        dropped.includes(lock) ||
        (lock === 'geometry' && repaint !== undefined),
    );
    return locks.length === 0 ? [] : [{ object: id, locks }];
  });
}
