/**
 * Structural edits on a deck.
 *
 * Every operation is pure: it takes a valid deck and returns a new one, or a
 * refusal with diagnostics and the input unchanged. Derived ids are written out
 * before anything moves, so no unaffected id changes. Locks are honoured: a
 * locked object refuses the edits its lock covers, and a geometry-locked
 * object keeps its frame when its neighbours or layout change.
 */

import { derivedNodeId } from '../hash.js';
import { canonicalStringify, type JsonValue } from '../json.js';
import { blockIdsIn, copyBlockFresh, freshId } from '../spec/block-references.js';
import { assetReferenceId } from '../spec/embedded-assets.js';
import { type Layer, repaintMessage, repaints } from './agent/paint-order.js';
import type { Draft } from './edit-core.js';
import {
  clamp,
  type DeckEditResult,
  detach,
  edit,
  findObject,
  findSlide,
  guard,
  guardOnlyFrame,
  keepingLockedFrames,
  keepingSlots,
  Refusal,
  takeFresh,
} from './edit-core.js';
import { type DeckFonts, deckFonts, drawnFrames, hasFullFrame } from './geometry.js';
import { withDeckIds } from './identity.js';
import { getLayout } from './layouts.js';
import {
  DECK_VERSION,
  type DeckDocument,
  type DeckObject,
  LOCK_KINDS,
  type LockKind,
  type Slide,
} from './types.js';
import { validateDeck } from './validate.js';

export type { DeckEditResult } from './edit-core.js';

/** Move a slide to a new position. */
export function moveSlide(deck: DeckDocument, slideId: string, toIndex: number): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    const { slide, index } = findSlide(next, slideId);
    next.slides.splice(index, 1);
    next.slides.splice(clamp(toIndex, next.slides.length), 0, slide);
  });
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

/** Animation ids are unique within a slide; give a copied object new ones. */
function renameAnimations(slide: Slide, copy: DeckObject): void {
  if (copy.animation === undefined) return;
  const taken = new Set(
    (slide.objects ?? []).flatMap((object) => (object.animation ?? []).map((track) => track.id)),
  );
  for (const track of copy.animation) {
    track.id = freshId(track.id, taken);
    taken.add(track.id);
  }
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
    for (const group of copy.groups ?? []) {
      group.id = takeFresh(draft, group.id);
      group.members = group.members.map((id) => remap.get(id) ?? id);
    }
    // Morph pairs name objects of the slide before; the copy follows its original.
    delete copy.transition?.map;
    draft.deck.slides.splice(index + 1, 0, copy);
  });
}

export function removeSlide(deck: DeckDocument, slideId: string): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    const { slide, index } = findSlide(next, slideId);
    // Removing the slide would discard whatever any of the locks protects.
    for (const object of slide.objects ?? []) {
      for (const lock of LOCK_KINDS) guard(object, lock, `slides[${index}]`);
    }
    next.slides.splice(index, 1);
  });
}

/** A slide's objects back to front, with where each one is. */
function layersOf(fonts: DeckFonts, slide: Slide): Layer[] {
  const objects = slide.objects ?? [];
  const layout = getLayout(slide.layout, fonts.layouts);
  const frames = layout === undefined ? [] : drawnFrames(layout, objects, fonts);
  return objects.map((object, i) => ({
    id: object.id as string,
    locked: object.locks?.includes('geometry') === true,
    frame: frames[i]?.frame,
    object,
  }));
}

/** Change an object's paint order (and its place among objects sharing a slot). */
export function reorderObject(
  deck: DeckDocument,
  objectId: string,
  toIndex: number,
): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    const { slide, index, object, path } = findObject(next, objectId);
    const objects = slide.objects as DeckObject[];
    const fonts = deckFonts(next);
    const before = layersOf(fonts, slide);
    keepingLockedFrames(fonts, slide, () => {
      objects.splice(index, 1);
      objects.splice(clamp(toIndex, objects.length), 0, object);
    });
    const [repaint] = repaints(before, layersOf(fonts, slide));
    if (repaint !== undefined) {
      throw new Refusal('deck/locked', repaintMessage(objectId, repaint), path, {
        lock: 'geometry',
        object: repaint.locked,
      });
    }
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

/** The drawn box of a card about to get a place or size of its own. */
function cardBox(
  fonts: DeckFonts,
  slide: Slide,
  object: DeckObject,
  frame: NonNullable<DeckObject['frame']>,
): DeckObject['frame'] {
  const layout = getLayout(slide.layout, fonts.layouts);
  const sets = ['x', 'y', 'w', 'h'].some((key) => key in frame);
  if (layout === undefined || !sets || hasFullFrame(object)) return undefined;
  const objects = slide.objects ?? [];
  const placed = drawnFrames(layout, objects, fonts)[objects.indexOf(object)];
  if (placed?.card !== true || placed.frame === undefined) return undefined;
  const { x, y, w, h } = placed.frame;
  return { x, y, w, h };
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
    const stays = to.slide === undefined || to.slide === slide.id;
    if (to.frame === null && to.slot === undefined && stays)
      guardOnlyFrame(slide, object, path, next.layouts);
    const target = to.slide === undefined ? slide : findSlide(next, to.slide).slide;
    const fonts = deckFonts(next);
    // The first frame written over a card holds the whole box it is drawn at.
    const box =
      to.frame && to.slot === undefined && target === slide
        ? cardBox(fonts, slide, object, to.frame)
        : undefined;
    if (target !== slide) {
      keepingLockedFrames(fonts, slide, () => detach(slide, object));
      if (to.slot === undefined && !hasFullFrame(object)) delete object.slot;
      keepingLockedFrames(fonts, target, () => {
        target.objects = [...(target.objects ?? []), object];
      });
    }
    keepingLockedFrames(fonts, target, () => {
      const place = () => {
        if (to.slot === null) delete object.slot;
        else if (to.slot !== undefined) object.slot = to.slot;
        if (to.frame === null) delete object.frame;
        else if (to.frame !== undefined) object.frame = { ...box, ...object.frame, ...to.frame };
      };
      // A slot the caller names or drops is theirs; otherwise a frame is an override.
      if (to.slot === undefined && target === slide) keepingSlots(target, place, next.layouts);
      else place();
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
    renameAnimations(slide, copy);
    keepingLockedFrames(deckFonts(draft.deck), slide, () => {
      (slide.objects as DeckObject[]).splice(index + 1, 0, copy);
    });
  });
}

export function removeObject(deck: DeckDocument, objectId: string): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    const { slide, object, path } = findObject(next, objectId);
    // Deleting discards whatever any of the locks protects.
    for (const lock of LOCK_KINDS) guard(object, lock, path);
    keepingLockedFrames(deckFonts(next), slide, () => detach(slide, object));
  });
}

const GEOMETRY_KEYS = new Set(['slot', 'frame']);
const MOTION_KEYS = new Set(['step', 'animation', 'transition']);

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
      if (key === 'locks') continue;
      // Hiding takes content out of the audience's view, so it is a change to it.
      if (key === 'hidden' && Boolean(changes[key]) === Boolean(object.hidden)) continue;
      const lock: LockKind = GEOMETRY_KEYS.has(key)
        ? 'geometry'
        : MOTION_KEYS.has(key)
          ? 'motion'
          : 'content';
      guard(object, lock, `${path}.${key}`);
    }
    if (changes.frame === null && !('slot' in changes))
      guardOnlyFrame(slide, object, path, next.layouts);
    keepingLockedFrames(deckFonts(next), slide, () => {
      const record = object as unknown as Record<string, unknown>;
      const set = () => {
        for (const [key, value] of Object.entries(changes)) {
          if (value === null) delete record[key];
          else record[key] = structuredClone(value);
        }
      };
      if ('frame' in changes && !('slot' in changes)) keepingSlots(slide, set, next.layouts);
      else set();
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
    const layout = getLayout(layoutName, next.layouts);
    if (layout === undefined) {
      throw new Refusal('deck/unknown-layout', `no layout "${layoutName}"`);
    }
    keepingLockedFrames(deckFonts(next), slide, () => {
      slide.layout = layoutName;
      for (const object of slide.objects ?? []) {
        const slot = layout.slots.find((entry) => entry.name === object.slot);
        if (slot === undefined || !slot.accepts.includes(object.type)) delete object.slot;
      }
    });
  });
}

/**
 * Bring the files pasted objects show into the deck. A name the deck already
 * uses for other bytes gets a new one, so nothing the deck holds is replaced.
 */
function adoptAssets(
  deck: DeckDocument,
  objects: DeckObject[],
  assets: Record<string, unknown>,
): void {
  const held: Record<string, unknown> = { ...deck.assets };
  const renamed = new Map<string, string>();
  const taken = new Set(Object.keys(held));
  const visit = (value: unknown): unknown => {
    if (typeof value === 'string') {
      const id = assetReferenceId(value);
      if (id === undefined || !Object.hasOwn(assets, id)) return value;
      let name = renamed.get(id);
      if (name === undefined) {
        const entry = assets[id] as JsonValue;
        const clash =
          Object.hasOwn(held, id) &&
          canonicalStringify(held[id] as JsonValue) !== canonicalStringify(entry);
        name = clash ? freshId(id, taken) : id;
        taken.add(name);
        held[name] = structuredClone(entry);
        renamed.set(id, name);
      }
      return `asset:${name}`;
    }
    if (Array.isArray(value)) return value.map(visit);
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, visit(child)]));
  };
  for (const object of objects) {
    if (object.type === 'image' && object.src !== undefined) {
      object.src = visit(object.src) as string;
    } else if (object.type === 'block') {
      object.block = visit(object.block) as Record<string, unknown>;
    }
  }
  if (renamed.size > 0) deck.assets = held;
}

/** How far a pasted object with its own frame moves off the one it copies. */
const PASTE_OFFSET = 24;

/**
 * Put copies of objects, from this deck or another, in front of a slide. They
 * take fresh ids and keep their locks; `assets` are the files they show.
 */
export function pasteObjects(
  deck: DeckDocument,
  slideId: string,
  objects: readonly DeckObject[],
  assets: Record<string, unknown> = {},
): DeckEditResult {
  return edit(deck, (draft) => {
    const { slide, index } = findSlide(draft.deck, slideId);
    const copies = objects.map((object) => structuredClone(object));
    adoptAssets(draft.deck, copies, assets);
    keepingLockedFrames(deckFonts(draft.deck), slide, () => {
      for (const copy of copies) {
        const list = [...(slide.objects ?? [])];
        const path = `slides[${index}].objects[${list.length}]`;
        // A frame that would hide the original exactly moves clear of it.
        const { x, y } = copy.frame ?? {};
        if (
          x !== undefined &&
          y !== undefined &&
          list.some((o) => o.frame?.x === x && o.frame.y === y)
        ) {
          copy.frame = { ...copy.frame, x: x + PASTE_OFFSET, y: y + PASTE_OFFSET };
        }
        const slot = getLayout(slide.layout, draft.deck.layouts)?.slots.find(
          (entry) => entry.name === copy.slot,
        );
        if (slot === undefined || !slot.accepts.includes(copy.type)) delete copy.slot;
        if (copy.id !== undefined && draft.taken.has(copy.id)) {
          copy.id = takeFresh(draft, copy.id);
        } else copy.id = newId(draft, copy.id, copy.type, path);
        renameBlocks(draft, copy);
        renameAnimations(slide, copy);
        list.push(copy);
        slide.objects = list;
      }
    });
  });
}

/** Insert copies of whole slides, from this deck or another, at a position. */
export function pasteSlides(
  deck: DeckDocument,
  slides: readonly Slide[],
  toIndex: number,
  assets: Record<string, unknown> = {},
): DeckEditResult {
  return edit(deck, (draft) => {
    let at = clamp(toIndex, draft.deck.slides.length);
    for (const slide of slides) {
      const copy = structuredClone(slide);
      adoptAssets(draft.deck, copy.objects ?? [], assets);
      const rename = (id: string | undefined, type: string, path: string): string =>
        id !== undefined && draft.taken.has(id)
          ? takeFresh(draft, id)
          : newId(draft, id, type, path);
      copy.id = rename(copy.id, 'slide', `slides[${at}]`);
      const remap = new Map<string, string>();
      copy.objects?.forEach((object, j) => {
        const next = rename(object.id, object.type, `slides[${at}].objects[${j}]`);
        remap.set(object.id as string, next);
        object.id = next;
        renameBlocks(draft, object);
      });
      if (copy.readingOrder !== undefined) {
        copy.readingOrder = copy.readingOrder.map((id) => remap.get(id) ?? id);
      }
      for (const group of copy.groups ?? []) {
        group.id = rename(group.id, 'group', `slides[${at}].groups`);
        group.members = group.members.map((id) => remap.get(id) ?? id);
      }
      delete copy.transition?.map;
      draft.deck.slides.splice(at, 0, copy);
      at += 1;
    }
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

/** A free id for something new at `path`, by the derived-id rule. */
function newId(draft: Draft, authored: string | undefined, type: string, path: string): string {
  let id = authored;
  if (id === undefined) {
    const derived = derivedNodeId(type, path);
    id = draft.taken.has(derived) ? freshId(derived, draft.taken) : derived;
  }
  // An authored duplicate is left in place for validation to name.
  draft.taken.add(id);
  draft.created.push(id);
  return id;
}

/** Insert a slide, at the end unless an index is given. Missing ids are assigned. */
export function addSlide(deck: DeckDocument, slide: Slide, toIndex?: number): DeckEditResult {
  return edit(deck, (draft) => {
    const added = structuredClone(slide);
    const at = clamp(toIndex ?? draft.deck.slides.length, draft.deck.slides.length);
    added.id = newId(draft, added.id, 'slide', `slides[${at}]`);
    added.objects?.forEach((object, j) => {
      object.id = newId(draft, object.id, object.type, `slides[${at}].objects[${j}]`);
    });
    draft.deck.slides.splice(at, 0, added);
  });
}

/** Insert an object into a slide, in front unless an index is given. */
export function addObject(
  deck: DeckDocument,
  slideId: string,
  object: DeckObject,
  toIndex?: number,
): DeckEditResult {
  return edit(deck, (draft) => {
    const { slide, index } = findSlide(draft.deck, slideId);
    const added = structuredClone(object);
    const objects = [...(slide.objects ?? [])];
    const at = clamp(toIndex ?? objects.length, objects.length);
    added.id = newId(draft, added.id, added.type, `slides[${index}].objects[${at}]`);
    keepingLockedFrames(deckFonts(draft.deck), slide, () => {
      objects.splice(at, 0, added);
      slide.objects = objects;
    });
  });
}

const SLIDE_FIELDS = [
  'notes',
  'duration',
  'hidden',
  'background',
  'readingOrder',
  'section',
  'sources',
  'transition',
  'narration',
];

/**
 * Set slide fields; a `null` value removes the field. Objects, groups and the
 * layout have their own operations.
 */
export function updateSlide(
  deck: DeckDocument,
  slideId: string,
  changes: Record<string, unknown>,
): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    const { slide, index } = findSlide(next, slideId);
    const record = slide as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(changes)) {
      if (!SLIDE_FIELDS.includes(key)) {
        throw new Refusal(
          'deck/fixed-field',
          `"${key.slice(0, 40)}" is not set here; fields: ${SLIDE_FIELDS.join(', ')}`,
          `slides[${index}]`,
        );
      }
      // A transition moves the slide's objects, so their motion locks apply.
      if (MOTION_KEYS.has(key)) {
        for (const object of slide.objects ?? []) {
          guard(object, 'motion', `slides[${index}].${key}`);
        }
      }
      // Hiding the slide takes its content out of view, as removing it would.
      if (key === 'hidden' && value === true && slide.hidden !== true) {
        for (const object of slide.objects ?? []) {
          guard(object, 'content', `slides[${index}].${key}`);
        }
      }
      if (value === null) delete record[key];
      else record[key] = structuredClone(value);
    }
  });
}
