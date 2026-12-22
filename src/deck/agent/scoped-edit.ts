/**
 * Locks for edits that do not go through the deck operations: a patch or a
 * whole replacement is refused when it changes what a lock protects. Unlocking
 * is its own edit, so removing `locks` and changing the object in one step is
 * refused too. The rules match `operations.ts`.
 */

import type { Diagnostic } from '../../diagnostics.js';
import { canonicalStringify, type JsonValue } from '../../json.js';
import { slideFrames } from '../geometry.js';
import { deckIds } from '../identity.js';
import { getLayout } from '../layouts.js';
import type { DeckDocument, DeckObject, LockKind, Slide } from '../types.js';
import { validateDeck } from '../validate.js';

const GEOMETRY = ['slot', 'frame'];
const MOTION = ['step', 'animation'];
const NOT_CONTENT = new Set(['id', 'locks', 'hidden', ...GEOMETRY, ...MOTION]);

interface Placed {
  object: DeckObject;
  slide: Slide;
  slideId: string;
  path: string;
  frame?: unknown;
}

function place(deck: DeckDocument): Map<string, Placed> {
  const out = new Map<string, Placed>();
  const ids = deckIds(deck);
  deck.slides.forEach((slide, i) => {
    const objects = slide.objects ?? [];
    const layout = getLayout(slide.layout);
    const frames = layout === undefined ? [] : slideFrames(layout, objects);
    objects.forEach((object, j) => {
      out.set(ids.objects[i]?.[j] as string, {
        object,
        slide,
        slideId: ids.slides[i] as string,
        path: `slides[${i}].objects[${j}]`,
        frame: frames[j]?.frame,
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

function brokenLock(was: Placed, now: Placed | undefined): LockKind | undefined {
  const locks = was.object.locks ?? [];
  if (now === undefined) return locks[0];
  const content = [...Object.keys(was.object), ...Object.keys(now.object)].filter(
    (key) => !NOT_CONTENT.has(key),
  );
  return locks.find((lock) => {
    if (lock === 'content') return changed(was.object, now.object, content);
    if (lock === 'geometry') {
      return (
        was.slideId !== now.slideId ||
        changed(was.object, now.object, GEOMETRY) ||
        !same(was.frame, now.frame)
      );
    }
    return (
      changed(was.object, now.object, MOTION) || !same(was.slide.transition, now.slide.transition)
    );
  });
}

/** One error per locked object the change would break. */
export function lockViolations(before: unknown, after: unknown): Diagnostic[] {
  const from = validateDeck(before).deck;
  const to = validateDeck(after).deck;
  // An invalid side is refused by validation; there is nothing to compare.
  if (from === undefined || to === undefined) return [];
  const next = place(to);
  const out: Diagnostic[] = [];
  for (const [id, was] of place(from)) {
    const lock = brokenLock(was, next.get(id));
    if (lock === undefined) continue;
    out.push({
      code: 'SPEC_PATCH_ERROR',
      severity: 'error',
      path: was.path,
      nodeId: id,
      message: `object "${id}" has a ${lock} lock; remove it from locks first, in its own edit`,
      details: { rule: 'deck/locked', lock },
    });
  }
  return out.slice(0, 10);
}
