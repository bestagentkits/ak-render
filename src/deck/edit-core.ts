/**
 * What the deck operations share: the refuse-or-validate transaction, lookups,
 * lock guards and frame pinning. Internal to the deck module.
 */

import type { Diagnostic } from '../diagnostics.js';
import { freshId } from '../spec/block-references.js';
import { slideFrames } from './geometry.js';
import { deckIds, withDeckIds } from './identity.js';
import { getLayout } from './layouts.js';
import type { Frame } from './stage.js';
import type { DeckDocument, DeckObject, LockKind, Slide } from './types.js';
import { validateDeck } from './validate.js';

export interface DeckEditResult {
  ok: boolean;
  /** The edited deck; the input deck when refused. */
  deck: DeckDocument;
  diagnostics: Diagnostic[];
  /** Ids the edit created, outermost first. */
  created: string[];
}

export class Refusal extends Error {
  constructor(
    readonly rule: string,
    message: string,
    readonly path = '$',
  ) {
    super(message);
  }
}

export interface Draft {
  deck: DeckDocument;
  created: string[];
  taken: Set<string>;
}

export function edit(input: DeckDocument, change: (draft: Draft) => void): DeckEditResult {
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

export function findSlide(deck: DeckDocument, id: string): { slide: Slide; index: number } {
  const index = deck.slides.findIndex((slide) => slide.id === id);
  const slide = deck.slides[index];
  if (slide === undefined) throw new Refusal('deck/unknown-slide', `no slide "${id}"`);
  return { slide, index };
}

export function findObject(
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

export function guard(object: DeckObject, lock: LockKind, path: string): void {
  if (object.locks?.includes(lock) !== true) return;
  throw new Refusal(
    'deck/locked',
    `object "${object.id}" has a ${lock} lock; remove it from locks first`,
    path,
  );
}

export function clamp(index: number, length: number): number {
  if (Number.isNaN(index)) throw new Refusal('deck/index', 'the position must be a number');
  return Math.max(0, Math.min(Math.trunc(index), length));
}

/**
 * Run a change to one slide, then put every geometry-locked object back in its
 * frame and slot. A pinned object has a full frame, so it no longer depends on
 * its neighbours; pinning one can move another's share, hence the loop.
 */
export function keepingLockedFrames(slide: Slide, change: () => void): void {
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

export function detach(slide: Slide, object: DeckObject): void {
  slide.objects = (slide.objects ?? []).filter((entry) => entry !== object);
  if (slide.readingOrder !== undefined) {
    slide.readingOrder = slide.readingOrder.filter((id) => id !== object.id);
  }
  if (slide.groups === undefined) return;
  // A group of fewer than two members is no group.
  setList(
    slide,
    'groups',
    slide.groups
      .map((group) => ({ ...group, members: group.members.filter((id) => id !== object.id) }))
      .filter((group) => group.members.length > 1),
  );
}

/** Store a list field, omitting it when empty. */
export function setList<K extends 'groups'>(
  slide: Slide,
  key: K,
  value: NonNullable<Slide[K]>,
): void {
  if (value.length === 0) delete slide[key];
  else slide[key] = value;
}

export function takeFresh(draft: Draft, id: string): string {
  const next = freshId(id, draft.taken);
  draft.taken.add(next);
  draft.created.push(next);
  return next;
}
