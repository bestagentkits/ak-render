/**
 * The rule: a change under a grant may not make noticeably more paint land on a
 * layer outside it that is painted below. Paint has a strength, its alpha
 * through every ancestor, on steps of one twentieth. New paint is excused where
 * the same layer certainly painted before at no less strength, and letters,
 * which fill only part of their line, excuse only letters. Moving about on a
 * backdrop the layer lay on already, no stronger than it was, is not new either.
 * Nor is paint over a part that an opaque layer between the two hides.
 *
 * Layers that each pass may still add up, so all granted and new paint is also
 * compared as one, before and after: no more of an outside layer may lie under
 * paint of any strength than did before, or than half of it where paint that
 * strong lay on it already.
 *
 * A granted component or token also changes instances and layers that no grant
 * names. What those newly hide is not refused but reported, unless it is locked.
 *
 * The outermost half unit of an outside layer is its edge, since the boxes here
 * are estimates. It is measured on that layer, so small steps cannot add up.
 */
import { ownLocks } from '../../design/commands/locks.js';
import { parentIndex, subtreeIds } from '../../design/tree.js';
import type { DesignDocument } from '../../design/types.js';
import { overlap, type Rect, union } from '../render/painted.js';
import type { ResolvedScene, SceneItem } from '../render/resolved.js';
import { clip } from './answers.js';
import { type Grant, type Judged, type Rejection, scopeOf } from './grants.js';
import { CANVAS_AGENT_LIMITS } from './limits.js';
import { looks } from './net-effect.js';
import { paintOrder } from './paint-order.js';
import { NOISE, noMore, type Piece, repeats, shrunk, uncovered, visiblePieces } from './pieces.js';
import { type Coat, levelsOver, STEPS } from './stacked.js';

const EDGE = 0.5;
/** Rectangles that may be looked at to add up paint, for one comparison. */
const STACK_WORK = 2_000_000;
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
const strongest = (pieces: readonly Piece[]) =>
  Math.max(0, ...pieces.map((piece) => piece.strength));
const sizeOf = (rects: readonly Rect[]): number => {
  const all = rects.reduce<Rect | undefined>(union, undefined);
  return all ? all.width * all.height : 0;
};

/**
 * Whether a layer may go about over `under` because it lies on it: `under` is
 * no text, it certainly lay under all the layer painted (`then`), it certainly
 * lies under all the layer may now paint (`surely`), and the layer has not
 * grown past what it was and half of all `under` may paint (`now`).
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
    sizeOf(area) <= Math.max(sizeOf(lay), sizeOf(now) / 2) + NOISE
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
): { rejected: Rejection[]; hidden: string[] } {
  const scope = scopeOf(before, grant);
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
   * Each layer of `painters` that newly lies over one of `targets`, given to
   * `found` with what it covers: the first such layer, or with `all` every one.
   */
  function newlyOver(shared: boolean, found: (key: string, under: string) => void): void {
    const painter = shared ? (key: string) => moved.has(key) : edited;
    // Only layers outside the grant can be covered. The latest of them in the
    // old order tells, without trying each, whether all of them were lower.
    const below: string[] = [];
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
          const targets = (later.get(under) as Piece[]).map((piece) => piece.core ?? piece.box);
          const wasLower = lower(under, source);
          const inner = targets.map(within);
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
              targets,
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
          if (shared) {
            for (const under of below) if (covers(under)) found(item.key, under);
          } else {
            const under = below.find(covers);
            if (under !== undefined) found(item.key, under);
          }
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
      if (outside(item.key)) {
        below.push(item.key);
        latest = Math.max(latest, order.get(item.key) ?? 0);
      }
    }
  }

  /**
   * Each layer that now lies under more paint than it did, or under stronger
   * paint, when the layers of `painter` are laid over one another. `found` gets
   * the topmost of them. A single layer is judged by `newlyOver` alone.
   */
  function stacked(
    painter: (key: string) => boolean,
    found: (key: string, under: string) => void,
  ): void {
    const signature = (pieces: readonly Piece[] | undefined) =>
      JSON.stringify((pieces ?? []).map((p) => [p.box, p.strength, p.sure]));
    const side = (scene: ResolvedScene, pieces: Map<string, Piece[]>, at: Map<string, number>) =>
      [...pieces]
        .filter(([key, own]) => own.length > 0 && painter(key))
        .map(([key, own]) => ({
          key,
          own,
          at: at.get(key) ?? 0,
          chain: new Set(around(scene, key)),
          all: own.map((piece) => piece.box).reduce<Rect | undefined>(union, undefined) as Rect,
        }));
    const old = side(was, earlier, order);
    const next = side(now, later, after);
    const changed = new Set(
      [...old, ...next]
        .map(({ key }) => key)
        .filter((key) => signature(earlier.get(key)) !== signature(later.get(key))),
    );
    if (changed.size === 0) return;
    const bodies = painted.flatMap((item, at) => {
      const solid = (later.get(item.key) ?? []).filter((p) => !p.glyph && p.sure >= 1 - NOISE);
      return solid.length > 0 && outside(item.key) && !moved.has(item.key)
        ? [{ at, certain: sure(solid) }]
        : [];
    });
    // What a variant brings: its copy, no larger than what it was copied from.
    const brought = [...variants].flatMap((root) => {
      const source = judged.sources.get(root);
      const parent = now.items.get(root)?.shown.parent;
      if (source === undefined || (parent != null && variants.has(parent))) return [];
      const extent = (document: DesignDocument, id: string, pieces: Map<string, Piece[]>) =>
        subtreeIds(document, id)
          .flatMap((at) => boxes(pieces.get(at) ?? []))
          .reduce<Rect | undefined>(union, undefined);
      const from = extent(before, source, earlier);
      const to = extent(now.document, root, later);
      if (!from || !to) return [];
      return [{ box: to, area: Math.min(from.width * from.height, to.width * to.height) }];
    });
    const budget = { left: STACK_WORK };
    for (const item of painted) {
      const under = item.key;
      if (!outside(under) || moved.has(under)) continue;
      const pieces = later.get(under) ?? [];
      const targets = pieces.map((piece) => within(piece.core ?? piece.box));
      if (targets.length === 0) continue;
      const bounds = targets.reduce<Rect | undefined>(union, undefined) as Rect;
      const over = (list: typeof old, places: Map<string, number>) =>
        list.filter(
          (one) =>
            one.at > (places.get(under) ?? Number.POSITIVE_INFINITY) &&
            !one.chain.has(under) &&
            meets(one.all, bounds),
        );
      const is = over(next, after);
      if (is.length < 2) continue;
      const had = over(old, order);
      if (![...is, ...had].some((one) => changed.has(one.key))) continue;
      const coats = (list: typeof old): Coat[] =>
        list.flatMap(({ key, own }) =>
          own
            .filter((piece) => meets(piece.box, bounds))
            .map((piece) => ({
              rect: piece.box,
              layer: key,
              strength: piece.strength,
              mid: (piece.strength + Math.min(piece.sure, piece.strength)) / 2,
            })),
        );
      const behind = bodies
        .filter((body) => body.at > (after.get(under) ?? 0))
        .flatMap((body) => body.certain.filter((rect) => meets(rect, bounds)));
      const a = levelsOver(coats(had), targets, behind, budget);
      const b = a && levelsOver(coats(is), targets, behind, budget);
      const top = is.reduce((best, one) => (one.at > best.at ? one : best));
      // Too much paint to add up: refused rather than guessed.
      if (!a || !b) {
        found(top.key, under);
        return;
      }
      const room =
        (bounds.width * bounds.height) / 2 +
        brought.reduce((sum, one) => sum + (meets(one.box, bounds) ? one.area : 0), 0);
      const more = (['strength', 'mid'] as const).some((kind) => {
        for (let step = 1; step <= STEPS; step += 1) {
          const then = a[kind][step] as number;
          if ((b[kind][step] as number) > Math.max(then, then > SLIVER ? room : 0) + SLIVER)
            return true;
        }
        return false;
      });
      if (more) found(top.key, under);
    }
  }

  const reject = (key: string, message: string) => {
    if (rejected.length < CANVAS_AGENT_LIMITS.rejections)
      rejected.push({ objectId: clip(key), reason: 'covers', message });
  };
  newlyOver(false, (key, under) =>
    reject(key, `it would newly lie over ${clip(under)}, which is outside the grant`),
  );
  if (rejected.length === 0)
    stacked(edited, (key, under) =>
      reject(
        key,
        `together with other layers it would newly lie over ${clip(under)}, which is outside the grant`,
      ),
    );
  if (moved.size > 0 && rejected.length === 0) {
    const note = (_: string, under: string) => hidden.add(under);
    newlyOver(true, note);
    stacked((key) => edited(key) || moved.has(key), note);
  }
  return { rejected, hidden: [...hidden] };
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
