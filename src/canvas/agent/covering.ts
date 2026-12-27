/**
 * The rule: a change under a grant may not make noticeably more paint land on a
 * layer outside it that is painted below. Two measures, both of one change.
 *
 * Each granted or new layer is judged where it paints: paint has a strength,
 * its alpha through every ancestor, on steps of one twentieth, and new paint is
 * excused where the same layer certainly painted before at no less strength.
 * Letters, which fill only part of their line, excuse only letters. Moving
 * about on a backdrop the layer lay on already, no stronger than it was, is not
 * new either, nor is paint over a part that an opaque layer between hides.
 *
 * Layers that each pass may still add up, so the paint of everything above an
 * outside layer is also taken together, over that layer's own painted area, as
 * it was and as it is. One change may cover at most half of what still showed
 * of the layer under paint of some strength, locked or not; where paint of that
 * strength was on none of it before, a locked layer refuses any. An unlocked
 * layer may gain a tenth of itself regardless; a locked one has no such
 * allowance.
 *
 * A granted component or token also changes instances and layers that no grant
 * names. What those newly hide is not refused but reported, unless it is locked.
 *
 * A lock protects a layer's own fields, so a locked layer inside the grant may
 * be covered. One listed by id is named when the same measures would have
 * refused that.
 *
 * The outermost half unit of an outside layer is its edge, since the boxes here
 * are estimates. It is measured on that layer, so small steps cannot add up.
 *
 * This catches the mistakes of an agent that means well. It judges one change,
 * so it does not stop a layer being hidden a little by each of many changes.
 */
import { ownLocks } from '../../design/commands/locks.js';
import { parentIndex, subtreeIds } from '../../design/tree.js';
import type { DesignDocument } from '../../design/types.js';
import { nearby } from '../render/nearby.js';
import { overlap, type Rect, union } from '../render/painted.js';
import type { ResolvedScene, SceneItem } from '../render/resolved.js';
import { clip } from './answers.js';
import { type Grant, type Judged, type Rejection, scopeOf } from './grants.js';
import { CANVAS_AGENT_LIMITS } from './limits.js';
import { looks } from './net-effect.js';
import { paintOrder } from './paint-order.js';
import { NOISE, noMore, type Piece, repeats, shrunk, uncovered, visiblePieces } from './pieces.js';
import { type Coat, type Levels, levelsOver, STEPS } from './stacked.js';

const EDGE = 0.5;
/** Rectangles that may be looked at to add up paint, for one comparison. */
const STACK_WORK = 2_000_000;
/** The part of an unlocked layer that a change may newly leave under paint. */
const SPARE = 0.1;
/** An area in square units that is only the rounding of another. */
const SLIVER = 0.01;
/** Opaque layers of one parent that are tried as hiding what lies below them. */
const BODIES = 16;
/** A layer less its edge; a very thin one keeps at least half of itself. */
const within = ({ x, y, width, height }: Rect): Rect => {
  const [across, down] = [Math.min(EDGE, width / 4), Math.min(EDGE, height / 4)];
  return { x: x + across, y: y + down, width: width - 2 * across, height: height - 2 * down };
};
const meets = (a: Rect, b: Rect) => {
  const { width, height } = overlap(a, b);
  return width > NOISE && height > NOISE;
};
const solid = (rect: Rect) => rect.width > 0 && rect.height > 0;
const strongest = (pieces: readonly Piece[]) =>
  Math.max(0, ...pieces.map((piece) => piece.strength));
const boundsOf = (rects: readonly Rect[]): Rect | undefined =>
  rects.reduce<Rect | undefined>(union, undefined);
const sizeOf = (rects: readonly Rect[]): number => {
  const all = rects.reduce<Rect | undefined>(union, undefined);
  return all ? all.width * all.height : 0;
};

/** Of `keys` in the order they were painted, those that changed places with another. */
function outOfOrder(keys: readonly string[], at: (key: string) => number): Set<string> {
  const out = new Set<string>();
  let highest = Number.NEGATIVE_INFINITY;
  for (const key of keys) {
    if (at(key) < highest) out.add(key);
    highest = Math.max(highest, at(key));
  }
  let lowest = Number.POSITIVE_INFINITY;
  for (const key of [...keys].reverse()) {
    if (at(key) > lowest) out.add(key);
    lowest = Math.min(lowest, at(key));
  }
  return out;
}

/**
 * Whether a layer may go about over `under` because it lies on it: `under` is
 * no text, it certainly lay under all the layer painted (`then`), it certainly
 * lies under all the layer may now paint (`surely`), and the layer has not
 * grown past half way from what it was to all `under` may paint (`now`).
 */
function backdrop(
  under: SceneItem | undefined,
  then: readonly Rect[],
  now: readonly Rect[],
  surely: readonly Rect[],
  lay: readonly Rect[],
  area: readonly Rect[],
): boolean {
  if (!under || under.node.type === 'text' || lay.length === 0) return false;
  return (
    lay.every((rect) => uncovered(rect, then).length === 0) &&
    area.every((rect) => uncovered(rect, surely).length === 0) &&
    sizeOf(area) <= Math.max(sizeOf(lay), (sizeOf(lay) + sizeOf(now)) / 2) + NOISE
  );
}

/**
 * What granted and new layers newly cover (`rejected`), and what layers changed
 * only through a granted component or token newly hide (`hidden`, by key). A
 * granted or new layer covers more when it grew, moved, gained paint, was
 * shown, lost its clipping or was restacked. What it covered already, itself or
 * its source, is not new, and neither is what a granted layer around it
 * covered. `variants` are the layers the service copied into free places.
 */
export function checkCovers(
  before: DesignDocument,
  grant: Grant,
  judged: Pick<Judged, 'made' | 'sources'>,
  { was, now }: { was: ResolvedScene; now: ResolvedScene },
  variants: ReadonlySet<string> = new Set(),
): {
  rejected: Rejection[];
  hidden: string[];
  named?: string[];
  /** The outside layers that `rejected` is about, as ids a grant can name. */
  covered?: string[];
  unchecked?: string;
} {
  const scope = scopeOf(before, grant);
  const locked = lockedIn(before);
  // Paint too faint to see is judged only together with other paint.
  const earlier = visiblePieces(was);
  const later = visiblePieces(now);
  const boxes = (pieces: readonly Piece[]) => pieces.map((piece) => piece.box);
  const sure = (pieces: readonly Piece[]) => pieces.flatMap((piece) => piece.certain);
  const ownerOf = (key: string) => key.split('/')[0] as string;
  const edited = (key: string) => judged.made.has(ownerOf(key)) || scope.covers(ownerOf(key));
  const outside = (key: string) => Object.hasOwn(before.nodes, ownerOf(key)) && !edited(key);
  const order = new Map(paintOrder(was).map((item, at) => [item.key, at]));
  const painted = paintOrder(now);
  const after = new Map(painted.map((item, at) => [item.key, at]));
  const lower = (under: string, over: string) => (order.get(under) ?? 0) < (order.get(over) ?? -1);
  const around = (scene: ResolvedScene, key: string): string[] => {
    const chain: string[] = [];
    for (
      let at = scene.items.get(key)?.shown.parent ?? null;
      at !== null;
      at = scene.items.get(at)?.shown.parent ?? null
    )
      chain.push(at);
    return chain;
  };
  // Layers no grant names that a granted component or token changed.
  const moved = new Set(
    grant.sharedDefinitions.length === 0
      ? []
      : painted
          .map((item) => item.key)
          .filter((key) => !edited(key) && looks(was, key) !== looks(now, key)),
  );
  const rejected: Rejection[] = [];
  const hidden = new Set<string>();

  /**
   * Each layer that newly lies over one or more targets, given to `found` once
   * for every target it covers. The painters are the granted and new layers, or
   * with `shared` those that only a shared change reaches.
   */
  function newlyOver(
    shared: boolean,
    found: (key: string, under: string) => void,
    target = outside,
  ): void {
    const painter = shared ? (key: string) => moved.has(key) : edited;
    // Only layers that are a target can be covered. The latest of them in the
    // old order tells, without trying each, whether all of them were lower.
    const targets = new Map<string, Rect[]>();
    for (const { key } of painted) {
      const pieces = later.get(key);
      if (pieces?.length && target(key))
        targets.set(
          key,
          pieces.map((piece) => piece.core ?? piece.box),
        );
    }
    const near = nearby([...targets.keys()], (key) => boundsOf(targets.get(key) as Rect[]));
    let latest = -1;
    // What opaque layers hide, by the parent they are in, and each one's place.
    const bodies = new Map<string | null, Array<{ at: number; certain: Rect[] }>>();
    const place = new Map<string, number>();
    // A layer that only a shared change reaches lies on a backdrop as a whole
    // instance does, not each of its parts alone.
    const whole = (pieces: Map<string, Piece[]>) => {
      const units = new Map<string, Piece[]>();
      for (const [key, own] of pieces) {
        const unit = units.get(ownerOf(key)) ?? [];
        unit.push(...own);
        units.set(ownerOf(key), unit);
      }
      return units;
    };
    const units = shared ? { was: whole(earlier), now: whole(later) } : undefined;
    for (const item of painted) {
      const [owner = '', ...rest] = item.key.split('/');
      const area = painter(item.key) ? (later.get(item.key) ?? []) : [];
      if (area.length > 0) {
        const chain = around(now, item.key);
        const source = [judged.sources.get(owner) ?? owner, ...rest].join('/');
        const had = earlier.get(source) ?? [];
        const lay = units ? (units.was.get(owner) ?? []) : had;
        const spread = units ? (units.now.get(owner) ?? []) : area;
        const unchanged = area.filter((piece) => repeats(piece, had));
        const changed = area.filter((piece) => !unchanged.includes(piece));
        // Nothing is new and nothing below has come from above: nothing to try.
        const settled = changed.length === 0 && latest < (order.get(source) ?? -1);
        const faint = noMore(strongest(spread), strongest(lay));
        const covers = (under: string): boolean => {
          if (chain.includes(under) || (shared && ownerOf(under) === owner)) return false;
          // What of the layer below paint could hide.
          const targetBoxes = targets.get(under) as Rect[];
          const wasLower = lower(under, source);
          const inner = targetBoxes.map(within);
          const fresh = wasLower ? changed : area;
          const touching = fresh.filter((piece) =>
            inner.some((target) => meets(piece.box, target)),
          );
          if (touching.length === 0) return false;
          if (
            wasLower &&
            faint &&
            backdrop(
              was.items.get(under),
              sure(earlier.get(under) ?? []),
              targetBoxes,
              sure(later.get(under) as Piece[]),
              boxes(lay),
              boxes(spread),
            )
          )
            return false;
          // A granted layer around it that already painted over this hid it then.
          const held = chain.flatMap((key) => {
            const box = was.items.get(key);
            if (!box || box.shown.parent === null) return [];
            if (!scope.covers(ownerOf(key)) && !(shared && ownerOf(key) === owner)) return [];
            return lower(under, key) ? (earlier.get(key) ?? []) : [];
          });
          const old = wasLower ? [...had, ...held] : held;
          const behind = [...chain, null].flatMap((key) =>
            (bodies.get(key) ?? []).flatMap((body) =>
              body.at > (place.get(under) ?? 0) ? body.certain : [],
            ),
          );
          return touching.some((piece) => {
            if (old.some((one) => shrunk(piece, one))) return false;
            const holes = [
              ...behind,
              ...sure(
                old.filter(
                  (one) => (!one.glyph || piece.glyph) && noMore(piece.strength, one.sure),
                ),
              ),
            ];
            return inner.some(
              (target) =>
                meets(piece.box, target) && uncovered(overlap(piece.box, target), holes).length > 0,
            );
          });
        };
        if (!settled) {
          for (const under of near(boundsOf(boxes(area)) as Rect))
            if (place.has(under) && covers(under)) found(item.key, under);
        }
      }
      const pieces = later.get(item.key);
      if (!pieces?.length) continue;
      const at = place.size;
      place.set(item.key, at);
      const opaque = sure(pieces.filter((piece) => !piece.glyph && piece.sure >= 1 - NOISE));
      if (opaque.length > 0) {
        const beside = bodies.get(item.shown.parent) ?? [];
        if (beside.length < BODIES) beside.push({ at, certain: opaque });
        bodies.set(item.shown.parent, beside);
      }
      if (targets.has(item.key)) {
        latest = Math.max(latest, order.get(item.key) ?? 0);
      }
    }
  }

  /**
   * The outside layers that now lie under noticeably more paint than they did,
   * all paint above each taken together, faint paint too. With `shared`, what a
   * granted component or token changed in layers no grant names is counted.
   * `found` gets a layer of the change that is over it, and the layer. Returns
   * a layer that was left unjudged once the work allowed had been done.
   * Locked layers come first.
   */
  function combined(
    shared: boolean,
    found: (key: string, under: string) => void,
    target = outside,
  ): { key: string; rest: string[] } | undefined {
    const side = (scene: ResolvedScene, at: Map<string, number>) => {
      const list = [...visiblePieces(scene, 0)].flatMap(([key, own]) => {
        if (own.length === 0 || (!shared && moved.has(key))) return [];
        return [
          {
            key,
            own,
            at: at.get(key) ?? 0,
            chain: new Set(around(scene, key)),
            all: boundsOf(boxes(own)) as Rect,
            signature: '',
          },
        ];
      });
      return { list, by: new Map(list.map((one) => [one.key, one])) };
    };
    const old = side(was, order);
    const next = side(now, after);
    const keys = [...new Set([...old.by.keys(), ...next.by.keys()])];
    // Only a layer that paints otherwise, or changed places, can change what
    // lies over another.
    const restacked = outOfOrder(
      old.list
        .filter(({ key }) => next.by.has(key))
        .sort((a, b) => a.at - b.at)
        .map(({ key }) => key),
      (key) => next.by.get(key)?.at as number,
    );
    const signature = ({ own, chain }: (typeof old.list)[number]) =>
      JSON.stringify([[...chain], own.map((p) => [p.box, p.strength, p.sure])]);
    const changing = keys.filter((key) => {
      const [then, here] = [old.by.get(key), next.by.get(key)];
      if (!then || !here || restacked.has(key)) return true;
      then.signature = signature(then);
      here.signature = signature(here);
      return then.signature !== here.signature;
    });
    // Both extents matter: a layer leaving the target can offset a new coat.
    const extentOf = (key: string) => {
      const then = old.by.get(key)?.all;
      const here = next.by.get(key)?.all;
      return here ? union(then, here) : then;
    };
    const near = nearby(keys, extentOf);
    // A small distant edit cannot change a dense pile of unchanged layers.
    const changesNear = changing.length === keys.length ? near : nearby(changing, extentOf);
    const bodies = painted.flatMap((item, at) => {
      const solid = (later.get(item.key) ?? []).filter((p) => !p.glyph && p.sure >= 1 - NOISE);
      return solid.length > 0 && outside(item.key) && !moved.has(item.key)
        ? [{ at, certain: sure(solid) }]
        : [];
    });
    const opaqueNear = nearby(bodies, (body) => boundsOf(body.certain));
    // What a variant brings: its copy, no larger than what it was copied from.
    const brought = [...variants].flatMap((root) => {
      const source = judged.sources.get(root);
      const parent = now.items.get(root)?.shown.parent;
      if (source === undefined || (parent != null && variants.has(parent))) return [];
      const extent = (document: DesignDocument, id: string, pieces: Map<string, Piece[]>) =>
        boundsOf(subtreeIds(document, id).flatMap((at) => boxes(pieces.get(at) ?? [])));
      const from = extent(before, source, earlier);
      const to = extent(now.document, root, later);
      if (!from || !to) return [];
      return [{ box: to, area: Math.min(from.width * from.height, to.width * to.height) }];
    });
    const unders = painted
      .map((item) => item.key)
      // A layer that only now paints had nothing to hide.
      .filter(
        (key) =>
          target(key) && (later.get(key)?.length ?? 0) > 0 && (earlier.get(key)?.length ?? 0) > 0,
      )
      .sort((a, b) => Number(locked(b)) - Number(locked(a)));
    const budget = { left: STACK_WORK };
    for (const [index, under] of unders.entries()) {
      const targets = (later.get(under) as Piece[]).map((p) => within(p.core ?? p.box));
      const bounds = boundsOf(targets) as Rect;
      // The content of an instance does not cover the instance's own layers.
      const own = (key: string) => key !== under && ownerOf(key) === ownerOf(under);
      const above = (all: typeof old, places: Map<string, number>, key: string) => {
        const one = all.by.get(key);
        const at = places.get(under) ?? Number.POSITIVE_INFINITY;
        return one && one.at > at && !one.chain.has(under) && !own(key) && meets(one.all, bounds)
          ? one
          : undefined;
      };
      const differs: Rect[] = [];
      let top: string | undefined;
      const neighbors = restacked.has(under) ? near(bounds) : undefined;
      for (const key of neighbors ?? changesNear(bounds)) {
        const then = above(old, order, key);
        const here = above(next, after, key);
        if (then?.signature === here?.signature && !restacked.has(under)) continue;
        differs.push(...[then, here].flatMap((one) => (one ? [one.all] : [])));
        if (here) top = key;
      }
      if (top === undefined) continue;
      const all = neighbors ?? near(bounds);
      const had = all.flatMap((key) => above(old, order, key) ?? []);
      const is = all.flatMap((key) => above(next, after, key) ?? []);
      // A single layer is judged where it paints.
      if (is.length < 2) continue;
      // Only where paint differs can the levels differ.
      const changed = overlap(boundsOf(differs) as Rect, bounds);
      const behind = opaqueNear(bounds)
        .filter((body) => body.at > (after.get(under) ?? 0))
        .flatMap((body) => body.certain.filter((rect) => meets(rect, bounds)));
      const coats = (list: typeof old.list, over: Rect): Coat[] =>
        list.flatMap(({ key, own: pieces }) =>
          pieces
            .filter((piece) => meets(piece.box, over))
            .map((piece) => ({
              rect: piece.box,
              layer: key,
              strength: piece.strength,
              mid: (piece.strength + Math.min(piece.sure, piece.strength)) / 2,
            })),
        );
      const levels = (list: typeof old.list, over: Rect, on: readonly Rect[]) =>
        levelsOver(coats(list, over), on, behind, budget);
      const clipped = targets.map((target) => overlap(target, changed)).filter(solid);
      if (clipped.length === 0) continue;
      const unjudged = () => ({ key: under, rest: unders.slice(index) });
      const a = levels(had, changed, clipped);
      const b = a && levels(is, changed, clipped);
      if (!a || !b) return unjudged();
      const gained = (kind: keyof Levels, step: number) =>
        (b[kind][step] as number) - (a[kind][step] as number);
      const over = (spare: number) =>
        (['strength', 'mid'] as const).some((kind) => {
          for (let step = 1; step <= STEPS; step += 1)
            if (gained(kind, step) > spare + SLIVER) return true;
          return false;
        });
      if (!over(0)) continue;
      const bare = levels([], bounds, targets);
      if (!bare) return unjudged();
      const area = bare.strength[0] as number;
      const free = locked(under) ? 0 : area * SPARE;
      if (!over(free)) continue;
      const total = levels(had, bounds, targets);
      if (!total) return unjudged();
      const room =
        area / 2 +
        (locked(under)
          ? 0
          : brought.reduce((sum, one) => sum + (meets(one.box, bounds) ? one.area : 0), 0));
      const more = (['strength', 'mid'] as const).some((kind) => {
        for (let step = 1; step <= STEPS; step += 1) {
          const then = total[kind][step] as number;
          const gain = gained(kind, step);
          if (
            gain > free + SLIVER &&
            then + gain > (then > SLIVER ? Math.max(room, (area + then) / 2) : 0) + SLIVER
          )
            return true;
        }
        return false;
      });
      if (more) found(top, under);
    }
    return undefined;
  }

  // Every covered layer, though each painter is refused only once.
  const covered = new Set<string>();
  const reject = (key: string, under: string, message: string) => {
    covered.add(ownerOf(under));
    if (rejected.length < CANVAS_AGENT_LIMITS.rejections)
      rejected.push({ objectId: clip(key), reason: 'covers', message });
  };
  const refused = new Set<string>();
  newlyOver(false, (key, under) => {
    if (refused.has(key)) covered.add(ownerOf(under));
    else reject(key, under, `it would newly lie over ${clip(under)}, which is outside the grant`);
    refused.add(key);
  });
  if (rejected.length === 0) {
    const left = combined(false, (key, under) =>
      reject(
        key,
        under,
        `together with other layers it would newly lie over ${clip(under)}, which is outside the grant`,
      ),
    );
    if (left && rejected.length === 0) return { rejected, hidden: [], unchecked: left.key };
  }
  if (moved.size > 0 && rejected.length === 0) {
    const note = (_: string, under: string) => hidden.add(under);
    newlyOver(true, note);
    const left = combined(true, note);
    if (left) {
      if (locked(left.key)) return { rejected, hidden: [], unchecked: left.key };
      // Only unlocked layers are left, which are named and not refused.
      for (const key of left.rest) hidden.add(key);
    }
  }
  const named = new Set<string>();
  // Not through a shared grant: a component's own background lies under its content.
  const listed = scopeOf(before, { ...grant, sharedDefinitions: [] });
  const held = (key: string) =>
    listed.covers(ownerOf(key)) && locked(key) && looks(was, key) === looks(now, key);
  if (rejected.length === 0 && painted.some((item) => held(item.key))) {
    const note = (_: string, under: string) => named.add(under);
    newlyOver(false, note, held);
    // Only a name is at stake, so what is left unjudged is left unnamed.
    combined(false, note, held);
  }
  return { rejected, hidden: [...hidden], named: [...named], covered: [...covered] };
}

/** Whether a lock holds a layer of a scene, its own or one from around it. */
export function lockedIn(document: DesignDocument): (key: string) => boolean {
  const parents = parentIndex(document);
  return (key) =>
    key.split('/').some((part) => {
      for (let id: string | null = part; id !== null; id = parents.get(id) ?? null) {
        const node = Object.hasOwn(document.nodes, id) ? document.nodes[id] : undefined;
        if (node && ownLocks(node).length > 0) return true;
      }
      return false;
    });
}
