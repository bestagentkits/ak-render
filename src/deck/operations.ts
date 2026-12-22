/**
 * Structural edits on a deck.
 *
 * Every operation is pure: it takes a valid deck and returns a new one, or a
 * refusal with diagnostics and the input unchanged. Derived ids are written out
 * before anything moves, so no unaffected id changes. Locks are honoured: a
 * locked object refuses the edits its lock covers, and a geometry-locked
 * object keeps its frame when its neighbours or layout change.
 */

import type { Diagnostic } from '../diagnostics.js';
import type { JsonValue } from '../json.js';
import { blockIdsIn, copyBlockFresh, freshId } from '../spec/block-references.js';
import { hasFullFrame, slideFrames } from './geometry.js';
import { deckIds, withDeckIds } from './identity.js';
import { getLayout } from './layouts.js';
import type { Frame } from './stage.js';
import {
  DECK_VERSION,
  type DeckDocument,
  type DeckObject,
  type LockKind,
  type Slide,
} from './types.js';
import { validateDeck } from './validate.js';

export interface DeckEditResult {
  ok: boolean;
  /** The edited deck; the input deck when refused. */
  deck: DeckDocument;
  diagnostics: Diagnostic[];
  /** Ids the edit created, outermost first. */
  created: string[];
}

class Refusal extends Error {
  constructor(
    readonly rule: string,
    message: string,
    readonly path = '$',
  ) {
    super(message);
  }
}

interface Draft {
  deck: DeckDocument;
  created: string[];
  taken: Set<string>;
}

function edit(input: DeckDocument, change: (draft: Draft) => void): DeckEditResult {
  const refuse = (diagnostics: Diagnostic[]): DeckEditResult => ({
    ok: false,
    deck: input,
    diagnostics,
    created: [],
  });
  let draft: Draft;
  try {
    draft = { deck: withDeckIds(input), created: [], taken: deckIds(input).all };
    change(draft);
  } catch (caught) {
    // `structuredClone` refuses functions and other values that are not data.
    const error =
      caught instanceof DOMException
        ? new Refusal('deck/value', 'the change holds a value that is not plain data')
        : caught;
    if (!(error instanceof Refusal)) throw error;
    return refuse([
      {
        code: 'SPEC_PATCH_ERROR',
        severity: 'error',
        message: error.message,
        path: error.path,
        details: { rule: error.rule },
      },
    ]);
  }
  const result = validateDeck(draft.deck);
  if (!result.ok) return refuse(result.diagnostics);
  return { ok: true, deck: draft.deck, diagnostics: result.diagnostics, created: draft.created };
}

function findSlide(deck: DeckDocument, id: string): { slide: Slide; index: number } {
  const index = deck.slides.findIndex((slide) => slide.id === id);
  const slide = deck.slides[index];
  if (slide === undefined) throw new Refusal('deck/unknown-slide', `no slide "${id}"`);
  return { slide, index };
}

function findObject(
  deck: DeckDocument,
  id: string,
): { slide: Slide; object: DeckObject; index: number; path: string } {
  for (const [i, slide] of deck.slides.entries()) {
    const index = (slide.objects ?? []).findIndex((object) => object.id === id);
    const object = slide.objects?.[index];
    if (object !== undefined) {
      return { slide, object, index, path: `slides[${i}].objects[${index}]` };
    }
  }
  throw new Refusal('deck/unknown-object', `no object "${id}"`);
}

function guard(object: DeckObject, lock: LockKind, path: string): void {
  if (object.locks?.includes(lock) !== true) return;
  throw new Refusal(
    'deck/locked',
    `object "${object.id}" has a ${lock} lock; remove it from locks first`,
    path,
  );
}

function clamp(index: number, length: number): number {
  if (Number.isNaN(index)) throw new Refusal('deck/index', 'the position must be a number');
  return Math.max(0, Math.min(Math.trunc(index), length));
}

/**
 * Run a change to one slide, then put every geometry-locked object back in its
 * frame and slot. A pinned object has a full frame, so it no longer depends on
 * its neighbours; pinning one can move another's share, hence the loop.
 */
function keepingLockedFrames(slide: Slide, change: () => void): void {
  const before = lockedPlaces(slide);
  change();
  const layout = getLayout(slide.layout);
  for (let pinned = true; pinned; ) {
    pinned = false;
    const after = lockedPlaces(slide);
    for (const [object, was] of before) {
      const now = after.get(object);
      if (now === undefined) continue;
      // A slot the layout no longer offers this type cannot be kept.
      const slot = layout?.slots.find(
        (entry) => entry.name === was.slot && entry.accepts.includes(object.type),
      )?.name;
      if (now.slot === slot && JSON.stringify(now.frame) === JSON.stringify(was.frame)) continue;
      object.frame = { ...was.frame };
      if (slot === undefined) delete object.slot;
      else object.slot = slot;
      pinned = true;
    }
  }
}

function lockedPlaces(slide: Slide) {
  const layout = getLayout(slide.layout);
  const objects = slide.objects ?? [];
  const places = new Map<DeckObject, { frame: Frame; slot: string | undefined }>();
  if (layout === undefined) return places;
  slideFrames(layout, objects).forEach(({ frame, slot }, i) => {
    const object = objects[i] as DeckObject;
    if (object.locks?.includes('geometry') !== true || frame === undefined) return;
    places.set(object, { frame, slot: slot?.name });
  });
  return places;
}

function detach(slide: Slide, object: DeckObject): void {
  slide.objects = (slide.objects ?? []).filter((entry) => entry !== object);
  if (slide.readingOrder !== undefined) {
    slide.readingOrder = slide.readingOrder.filter((id) => id !== object.id);
  }
}

/** Move a slide to a new position. */
export function moveSlide(deck: DeckDocument, slideId: string, toIndex: number): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    const { slide, index } = findSlide(next, slideId);
    next.slides.splice(index, 1);
    next.slides.splice(clamp(toIndex, next.slides.length), 0, slide);
  });
}

function takeFresh(draft: Draft, id: string): string {
  const next = freshId(id, draft.taken);
  draft.taken.add(next);
  draft.created.push(next);
  return next;
}

/** Give the blocks inside a copied widget ids no other block of the deck uses. */
function renameBlocks(draft: Draft, copy: DeckObject): void {
  if (copy.type !== 'block') return;
  const taken = blockIdsIn(draft.deck.slides as unknown as JsonValue);
  const id = copy.block.id;
  const root = typeof id === 'string' ? freshId(id, taken) : '';
  copy.block = copyBlockFresh(copy.block as JsonValue, root, taken).block as Record<
    string,
    unknown
  >;
}

/** Insert a copy of a slide after it, with fresh ids for it and its objects. */
export function duplicateSlide(deck: DeckDocument, slideId: string): DeckEditResult {
  return edit(deck, (draft) => {
    const { slide, index } = findSlide(draft.deck, slideId);
    const copy = structuredClone(slide);
    copy.id = takeFresh(draft, slide.id as string);
    const remap = new Map<string, string>();
    for (const object of copy.objects ?? []) {
      const next = takeFresh(draft, object.id as string);
      remap.set(object.id as string, next);
      object.id = next;
      renameBlocks(draft, object);
    }
    if (copy.readingOrder !== undefined) {
      copy.readingOrder = copy.readingOrder.map((id) => remap.get(id) ?? id);
    }
    draft.deck.slides.splice(index + 1, 0, copy);
  });
}

export function removeSlide(deck: DeckDocument, slideId: string): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    const { slide, index } = findSlide(next, slideId);
    for (const object of slide.objects ?? []) guard(object, 'content', `slides[${index}]`);
    next.slides.splice(index, 1);
  });
}

/** Change an object's paint order (and its place among objects sharing a slot). */
export function reorderObject(
  deck: DeckDocument,
  objectId: string,
  toIndex: number,
): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    const { slide, object, index, path } = findObject(next, objectId);
    guard(object, 'geometry', path);
    const objects = slide.objects as DeckObject[];
    keepingLockedFrames(slide, () => {
      objects.splice(index, 1);
      objects.splice(clamp(toIndex, objects.length), 0, object);
    });
  });
}

export interface ObjectPlacement {
  /** Another slide to move to. */
  slide?: string;
  /** A slot of the target layout; `null` frees the object from its slot. */
  slot?: string | null;
  /** Fields to override; `null` drops the override and returns to the layout. */
  frame?: DeckObject['frame'] | null;
}

/** Move or resize an object, within its slide or to another. Ids never change. */
export function moveObject(
  deck: DeckDocument,
  objectId: string,
  to: ObjectPlacement,
): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    const { slide, object, path } = findObject(next, objectId);
    guard(object, 'geometry', path);
    const target = to.slide === undefined ? slide : findSlide(next, to.slide).slide;
    if (target !== slide) {
      keepingLockedFrames(slide, () => detach(slide, object));
      if (to.slot === undefined && !hasFullFrame(object)) delete object.slot;
      keepingLockedFrames(target, () => {
        target.objects = [...(target.objects ?? []), object];
      });
    }
    keepingLockedFrames(target, () => {
      if (to.slot === null) delete object.slot;
      else if (to.slot !== undefined) object.slot = to.slot;
      if (to.frame === null) delete object.frame;
      else if (to.frame !== undefined) object.frame = { ...object.frame, ...to.frame };
    });
  });
}

/** Insert a copy of an object in front of it, with a fresh id. */
export function duplicateObject(deck: DeckDocument, objectId: string): DeckEditResult {
  return edit(deck, (draft) => {
    const { slide, object, index } = findObject(draft.deck, objectId);
    const copy = structuredClone(object);
    copy.id = takeFresh(draft, object.id as string);
    renameBlocks(draft, copy);
    keepingLockedFrames(slide, () => {
      (slide.objects as DeckObject[]).splice(index + 1, 0, copy);
    });
  });
}

export function removeObject(deck: DeckDocument, objectId: string): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    const { slide, object, path } = findObject(next, objectId);
    guard(object, 'content', path);
    keepingLockedFrames(slide, () => detach(slide, object));
  });
}

const GEOMETRY_KEYS = new Set(['slot', 'frame']);
const MOTION_KEYS = new Set(['step']);

/**
 * Set fields of an object; a `null` value removes the field. `id` and `type`
 * are fixed. `locks` itself is always writable: unlocking is an explicit edit.
 */
export function updateObject(
  deck: DeckDocument,
  objectId: string,
  changes: Record<string, unknown>,
): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    const { slide, object, path } = findObject(next, objectId);
    for (const key of Object.keys(changes)) {
      // Assigning these would rewrite a prototype instead of naming a field.
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        throw new Refusal('deck/fixed-field', `"${key}" is not a field`, `${path}.${key}`);
      }
      if (key === 'id' || key === 'type') {
        throw new Refusal('deck/fixed-field', `"${key}" cannot be changed`, `${path}.${key}`);
      }
      if (key === 'locks' || key === 'hidden') continue;
      const lock: LockKind = GEOMETRY_KEYS.has(key)
        ? 'geometry'
        : MOTION_KEYS.has(key)
          ? 'motion'
          : 'content';
      guard(object, lock, `${path}.${key}`);
    }
    keepingLockedFrames(slide, () => {
      const record = object as unknown as Record<string, unknown>;
      for (const [key, value] of Object.entries(changes)) {
        if (value === null) delete record[key];
        else record[key] = structuredClone(value);
      }
    });
  });
}

/**
 * Change a slide's layout. Slot names the new layout lacks are dropped so the
 * layout assigns them again; geometry-locked objects stay where they are.
 */
export function setSlideLayout(
  deck: DeckDocument,
  slideId: string,
  layoutName: string,
): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    const { slide } = findSlide(next, slideId);
    const layout = getLayout(layoutName);
    if (layout === undefined) {
      throw new Refusal('deck/unknown-layout', `no layout "${layoutName}"`);
    }
    keepingLockedFrames(slide, () => {
      slide.layout = layoutName;
      for (const object of slide.objects ?? []) {
        const slot = layout.slots.find((entry) => entry.name === object.slot);
        if (slot === undefined || !slot.accepts.includes(object.type)) delete object.slot;
      }
    });
  });
}

/**
 * Bring a deck to the current version with every id written out, ready for
 * editing. There is one version today, so this only pins identity; a later
 * version adds its step here.
 */
export function migrateDeck(input: unknown): DeckEditResult {
  const result = validateDeck(input);
  if (result.deck === undefined) {
    return {
      ok: false,
      deck: { kind: 'deck', version: DECK_VERSION, meta: { title: '' }, slides: [] },
      diagnostics: result.diagnostics,
      created: [],
    };
  }
  return {
    ok: true,
    deck: withDeckIds(result.deck),
    diagnostics: result.diagnostics,
    created: [],
  };
}
