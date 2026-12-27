/**
 * Arranging objects: groups, alignment, distribution, nudging and returning to
 * the layout. Everything is computed from resolved frames and written back as
 * `frame` overrides in stage units, so the source alone reproduces the result.
 * Wherever an operation takes object ids, a group id stands for its members,
 * and a group moves as one unit.
 */

import { derivedNodeId } from '../hash.js';
import { freshId } from '../spec/block-references.js';
import {
  type DeckEditResult,
  edit,
  findObject,
  findSlide,
  guard,
  keepingLockedFrames,
  keepingSlots,
  Refusal,
  setList,
  slotOf,
} from './edit-core.js';
import { fitsStage, normalizeDegrees, onStage, turnPoint, unionBox } from './freeform.js';
import { type DeckFonts, deckFonts, drawnFrames } from './geometry.js';
import { getLayout } from './layouts.js';
import { type Box, type Frame, rotatedBounds, round2, STAGE } from './stage.js';
import type { DeckDocument, DeckObject, Slide } from './types.js';

export const ALIGN_EDGES = ['left', 'center', 'right', 'top', 'middle', 'bottom'] as const;
export type AlignEdge = (typeof ALIGN_EDGES)[number];

/** Group objects of one slide. */
export function groupObjects(
  deck: DeckDocument,
  objectIds: readonly string[],
  options: { name?: string } = {},
): DeckEditResult {
  return edit(deck, (draft) => {
    const members = [...new Set(objectIds)];
    if (members.length < 2) {
      throw new Refusal('deck/group-size', 'a group needs at least two objects');
    }
    const { slide } = findObject(draft.deck, members[0] as string);
    for (const id of members) {
      if (findObject(draft.deck, id).slide !== slide) {
        throw new Refusal('deck/group-slides', 'a group holds objects of one slide only');
      }
    }
    const derived = derivedNodeId('group', `${slide.id}/${members.join(',')}`);
    const id = draft.taken.has(derived) ? freshId(derived, draft.taken) : derived;
    draft.taken.add(id);
    draft.created.push(id);
    const group = {
      id,
      members,
      ...(options.name === undefined ? {} : { name: options.name }),
    };
    setList(slide, 'groups', [...(slide.groups ?? []), group]);
  });
}

export function ungroupObjects(deck: DeckDocument, groupId: string): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    const slide = next.slides.find((entry) => entry.groups?.some((g) => g.id === groupId));
    if (slide === undefined) throw new Refusal('deck/unknown-group', `no group "${groupId}"`);
    setList(
      slide,
      'groups',
      (slide.groups ?? []).filter((group) => group.id !== groupId),
    );
  });
}

interface Unit {
  objects: DeckObject[];
  /** The visual box of the unit, rotation included. */
  box: Box;
}

interface Selection {
  slide: Slide;
  frames: Map<DeckObject, Frame>;
  /** Cards of a row, whose drawn box is not the slot's. */
  cards: Set<DeckObject>;
  fonts: DeckFonts;
  units: Unit[];
}

/** The movable units a list of object or group ids names, all on one slide. */
function select(deck: DeckDocument, ids: readonly string[]): Selection {
  let slide: Slide | undefined;
  const chosen: DeckObject[][] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const owner = deck.slides.find(
      (entry) => entry.objects?.some((o) => o.id === id) || entry.groups?.some((g) => g.id === id),
    );
    if (owner === undefined) throw new Refusal('deck/unknown-object', `no object "${id}"`);
    slide ??= owner;
    if (slide !== owner) {
      throw new Refusal('deck/selection-slides', 'select objects of one slide only');
    }
    const group = owner.groups?.find((g) => g.id === id || g.members.includes(id));
    const members = (group?.members ?? [id]).filter((member) => !seen.has(member));
    for (const member of members) seen.add(member);
    if (members.length > 0) {
      chosen.push(members.map((member) => findObject(deck, member).object));
    }
  }
  if (slide === undefined) throw new Refusal('deck/selection-size', 'select at least one object');
  const layout = getLayout(slide.layout, deck.layouts);
  const objects = slide.objects ?? [];
  const fonts = deckFonts(deck);
  const placed = layout === undefined ? [] : drawnFrames(layout, objects, fonts);
  const cards = new Set(objects.filter((_, i) => placed[i]?.card));
  const frames = new Map<DeckObject, Frame>();
  placed.forEach(({ frame }, i) => {
    if (frame !== undefined) frames.set(objects[i] as DeckObject, frame);
  });
  const units = chosen.map((members) => ({
    objects: members,
    box: unionBox(members.map((object) => rotatedBounds(frames.get(object) as Frame))),
  }));
  return { slide, frames, cards, fonts, units };
}

/**
 * The frame to write when `changes` move an object: the first frame over a card
 * holds its whole drawn box, so later edits of its row leave it where it was put.
 */
function moved(
  { frames, cards }: Selection,
  object: DeckObject,
  changes: Partial<Frame>,
): NonNullable<DeckObject['frame']> {
  const held = { ...object.frame };
  if (cards.has(object) && ('x' in changes || 'y' in changes)) {
    const { x, y, w, h } = frames.get(object) as Frame;
    Object.assign(held, { x, y, w, h, ...held });
  }
  return Object.assign(held, changes);
}

/** Shift units by the given deltas, writing only the coordinates that change. */
function shift(selection: Selection, deltas: { dx: number; dy: number }[]): void {
  const { slide, frames, fonts, units } = selection;
  override(fonts, slide, () => {
    units.forEach((unit, i) => {
      const { dx, dy } = deltas[i] as { dx: number; dy: number };
      for (const object of unit.objects) {
        const frame = frames.get(object) as Frame;
        const x = round2(frame.x + dx);
        const y = round2(frame.y + dy);
        if (x === frame.x && y === frame.y) continue;
        guard(object, 'geometry', `objects.${object.id}`);
        object.frame = moved(selection, object, {
          ...(x === frame.x ? {} : { x }),
          ...(y === frame.y ? {} : { y }),
        });
      }
    });
  });
}

/** Write frame overrides without moving locked objects or anyone's slot. */
function override(fonts: DeckFonts, slide: Slide, change: () => void): void {
  keepingLockedFrames(fonts, slide, () => keepingSlots(slide, change, fonts.layouts));
}

/** Move by a step in stage units, stopping at the stage edge. */
export function nudgeObjects(
  deck: DeckDocument,
  ids: readonly string[],
  dx: number,
  dy: number,
): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
      throw new Refusal('deck/delta', 'give finite dx and dy in stage units');
    }
    const selection = select(next, ids);
    // One delta for the whole selection, so relative positions never drift.
    // The unturned boxes too: the source cannot hold a frame outside the stage.
    const boxes = selection.units.flatMap((unit) =>
      unit.objects.flatMap((object) => {
        const frame = selection.frames.get(object) as Frame;
        return [frame, rotatedBounds(frame)];
      }),
    );
    const delta = onStage(unionBox(boxes), dx, dy);
    shift(
      selection,
      selection.units.map(() => delta),
    );
  });
}

/** Align units to an edge of their common box; a single unit aligns to the stage. */
export function alignObjects(
  deck: DeckDocument,
  ids: readonly string[],
  edge: AlignEdge,
): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    if (!ALIGN_EDGES.includes(edge)) {
      throw new Refusal('deck/align-edge', `align to one of: ${ALIGN_EDGES.join(', ')}`);
    }
    const selection = select(next, ids);
    const target =
      selection.units.length === 1
        ? { x: 0, y: 0, w: STAGE.width, h: STAGE.height }
        : unionBox(selection.units.map((u) => u.box));
    shift(
      selection,
      selection.units.map(({ box }) => ({
        dx:
          edge === 'left'
            ? target.x - box.x
            : edge === 'center'
              ? target.x + (target.w - box.w) / 2 - box.x
              : edge === 'right'
                ? target.x + target.w - box.w - box.x
                : 0,
        dy:
          edge === 'top'
            ? target.y - box.y
            : edge === 'middle'
              ? target.y + (target.h - box.h) / 2 - box.y
              : edge === 'bottom'
                ? target.y + target.h - box.h - box.y
                : 0,
      })),
    );
  });
}

/** Equal gaps between three or more units; the outermost two stay. */
export function distributeObjects(
  deck: DeckDocument,
  ids: readonly string[],
  axis: 'horizontal' | 'vertical',
): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    const selection = select(next, ids);
    if (selection.units.length < 3) {
      throw new Refusal('deck/selection-size', 'distribution needs at least three objects');
    }
    const [at, size] = axis === 'horizontal' ? (['x', 'w'] as const) : (['y', 'h'] as const);
    const ordered = [...selection.units].sort((a, b) => a.box[at] - b.box[at]);
    const span = unionBox(ordered.map((u) => u.box));
    const gap =
      (span[size] - ordered.reduce((sum, u) => sum + u.box[size], 0)) / (ordered.length - 1);
    const starts = new Map<Unit, number>();
    let cursor = span[at];
    for (const unit of ordered) {
      starts.set(unit, cursor);
      cursor += unit.box[size] + gap;
    }
    shift(
      selection,
      selection.units.map((unit) => {
        const delta = (starts.get(unit) as number) - unit.box[at];
        return axis === 'horizontal' ? { dx: delta, dy: 0 } : { dx: 0, dy: delta };
      }),
    );
  });
}

/**
 * Turn a selection clockwise about the middle of its objects' centres, which
 * the turn itself does not move, so turning back returns to where it was.
 */
export function rotateObjects(
  deck: DeckDocument,
  ids: readonly string[],
  degrees: number,
): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    if (!Number.isFinite(degrees))
      throw new Refusal('deck/delta', 'give a finite number of degrees');
    const selection = select(next, ids);
    const { slide, frames, fonts, units } = selection;
    const objects = units.flatMap((unit) => unit.objects);
    const centres = objects.map((object) => {
      const frame = frames.get(object) as Frame;
      return { x: frame.x + frame.w / 2, y: frame.y + frame.h / 2 };
    });
    const mean = (axis: 'x' | 'y') =>
      centres.reduce((sum, centre) => sum + centre[axis], 0) / centres.length;
    const pivot = { x: mean('x'), y: mean('y') };
    override(fonts, slide, () => {
      objects.forEach((object, i) => {
        const frame = frames.get(object) as Frame;
        const centre = centres[i] as { x: number; y: number };
        const turned = turnPoint(centre.x - pivot.x, centre.y - pivot.y, degrees);
        const x = round2(pivot.x + turned.x - frame.w / 2);
        const y = round2(pivot.y + turned.y - frame.h / 2);
        const rotation = normalizeDegrees(frame.rotation + degrees);
        if (x === frame.x && y === frame.y && rotation === frame.rotation) return;
        guard(object, 'geometry', `objects.${object.id}`);
        if ((x !== frame.x || y !== frame.y) && !fitsStage({ x, y, w: frame.w, h: frame.h })) {
          throw new Refusal(
            'deck/turn-off-stage',
            'the turn does not fit on the stage; move the selection away from the edge, then turn it',
          );
        }
        const held = moved(selection, object, {
          ...(x === frame.x ? {} : { x }),
          ...(y === frame.y ? {} : { y }),
          rotation,
        });
        // Upright is what a slot gives, so it is not an override to keep.
        if (rotation === 0) delete held.rotation;
        if (Object.keys(held).length === 0) delete object.frame;
        else object.frame = held;
      });
    });
  });
}

/**
 * Return one object to the box its layout gives it: position, size and turn.
 * A free object has no such box and is refused, never pushed into a slot that
 * would move its neighbours.
 */
export function resetObject(deck: DeckDocument, objectId: string): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    const { slide, object, path } = findObject(next, objectId);
    if (object.frame === undefined) return;
    guard(object, 'geometry', path);
    if (slotOf(slide, object, next.layouts) === undefined) {
      throw new Refusal(
        'deck/no-layout-position',
        `object "${object.id}" has no slot to return to; its frame is its only position`,
        path,
      );
    }
    override(deckFonts(next), slide, () => {
      delete object.frame;
    });
  });
}

/**
 * Return every object of a slide to the layout. Geometry-locked objects and
 * free objects, which the layout never placed, keep their frames.
 */
export function resetSlide(deck: DeckDocument, slideId: string): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    const { slide } = findSlide(next, slideId);
    const placed = (slide.objects ?? []).filter(
      (object) =>
        object.locks?.includes('geometry') !== true &&
        slotOf(slide, object, next.layouts) !== undefined,
    );
    override(deckFonts(next), slide, () => {
      for (const object of placed) delete object.frame;
    });
  });
}
