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
  Refusal,
  setList,
} from './edit-core.js';
import { slideFrames } from './geometry.js';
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
  units: Unit[];
}

function union(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  };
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
  const layout = getLayout(slide.layout);
  const objects = slide.objects ?? [];
  const placed = layout === undefined ? [] : slideFrames(layout, objects);
  const frames = new Map<DeckObject, Frame>();
  placed.forEach(({ frame }, i) => {
    if (frame !== undefined) frames.set(objects[i] as DeckObject, frame);
  });
  const units = chosen.map((members) => ({
    objects: members,
    box: union(members.map((object) => rotatedBounds(frames.get(object) as Frame))),
  }));
  return { slide, frames, units };
}

/** Shift units by the given deltas, writing only the coordinates that change. */
function shift(selection: Selection, deltas: { dx: number; dy: number }[]): void {
  const { slide, frames, units } = selection;
  keepingLockedFrames(slide, () => {
    units.forEach((unit, i) => {
      const { dx, dy } = deltas[i] as { dx: number; dy: number };
      for (const object of unit.objects) {
        const frame = frames.get(object) as Frame;
        const x = round2(frame.x + dx);
        const y = round2(frame.y + dy);
        if (x === frame.x && y === frame.y) continue;
        guard(object, 'geometry', `objects.${object.id}`);
        object.frame = {
          ...object.frame,
          ...(x === frame.x ? {} : { x }),
          ...(y === frame.y ? {} : { y }),
        };
      }
    });
  });
}

/** The delta that keeps a unit on the stage. */
function onStage(box: Box, dx: number, dy: number): { dx: number; dy: number } {
  const limit = (delta: number, start: number, size: number, stage: number): number =>
    Math.max(Math.min(0, -start), Math.min(delta, Math.max(0, stage - start - size)));
  return { dx: limit(dx, box.x, box.w, STAGE.width), dy: limit(dy, box.y, box.h, STAGE.height) };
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
    const delta = onStage(union(selection.units.map((u) => u.box)), dx, dy);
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
        : union(selection.units.map((u) => u.box));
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
    const span = union(ordered.map((u) => u.box));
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

/** True when the layout can still place the object without its override. */
function dropFrame(slide: Slide, object: DeckObject): boolean {
  const frame = object.frame;
  if (frame === undefined) return true;
  delete object.frame;
  const layout = getLayout(slide.layout);
  const objects = slide.objects ?? [];
  const placed = layout && slideFrames(layout, objects)[objects.indexOf(object)];
  if (placed?.frame !== undefined) return true;
  object.frame = frame;
  return false;
}

/** Return one object to the box its layout gives it. */
export function resetObject(deck: DeckDocument, objectId: string): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    const { slide, object, path } = findObject(next, objectId);
    if (object.frame === undefined) return;
    guard(object, 'geometry', path);
    keepingLockedFrames(slide, () => {
      if (!dropFrame(slide, object)) {
        throw new Refusal(
          'deck/no-layout-position',
          `object "${object.id}" has no slot to return to; its frame is its only position`,
          path,
        );
      }
    });
  });
}

/**
 * Return every object of a slide to the layout. Geometry-locked objects and
 * objects the layout cannot place keep their frames.
 */
export function resetSlide(deck: DeckDocument, slideId: string): DeckEditResult {
  return edit(deck, ({ deck: next }) => {
    const { slide } = findSlide(next, slideId);
    keepingLockedFrames(slide, () => {
      for (const object of slide.objects ?? []) {
        if (object.locks?.includes('geometry') !== true) dropFrame(slide, object);
      }
    });
  });
}
