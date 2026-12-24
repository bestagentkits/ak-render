/**
 * The rule: a change under a grant may not make noticeably more paint land on a
 * layer outside it that is painted below. Paint has a strength, its alpha
 * through every ancestor, on steps of one twentieth. New paint is excused where
 * the same layer certainly painted before at no less strength, and letters,
 * which fill only part of their line, excuse only letters. Moving about on a
 * backdrop the layer lay on already, no stronger than it was, is not new either.
 * Nor is paint over a part that an opaque layer between the two hides.
 *
 * The outermost half unit of an outside layer is its edge, since the boxes here
 * are estimates. It is measured on that layer, so small steps cannot add up.
 */
import type { DesignDocument } from '../../design/types.js';
import { overlap, type Rect, union } from '../render/painted.js';
import type { ResolvedScene, SceneItem } from '../render/resolved.js';
import { clip } from './answers.js';
import { type Grant, type Judged, type Rejection, scopeOf } from './grants.js';
import { CANVAS_AGENT_LIMITS } from './limits.js';
import { paintOrder } from './paint-order.js';
import { NOISE, noMore, type Piece, repeats, shrunk, uncovered, visiblePieces } from './pieces.js';

const EDGE = 0.5;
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
 * A granted or new layer that now paints over more of a layer outside the grant
 * below it, whether it grew, moved, gained paint, was shown, lost its clipping
 * or was restacked. What it covered already, itself or its source, is not new,
 * and neither is what a granted layer around it covered.
 */
export function checkCovers(
  before: DesignDocument,
  grant: Grant,
  judged: Pick<Judged, 'made' | 'sources'>,
  { was, now }: { was: ResolvedScene; now: ResolvedScene },
): Rejection[] {
  const scope = scopeOf(before, grant);
  const earlier = visiblePieces(was);
  const later = visiblePieces(now);
  const boxes = (pieces: readonly Piece[]) => pieces.map((piece) => piece.box);
  const sure = (pieces: readonly Piece[]) => pieces.flatMap((piece) => piece.certain);
  const outside = (key: string) => {
    const owner = key.split('/')[0] as string;
    return Object.hasOwn(before.nodes, owner) && !judged.made.has(owner) && !scope.covers(owner);
  };
  const order = new Map(paintOrder(was).map((item, at) => [item.key, at]));
  const lower = (under: string, over: string) => (order.get(under) ?? 0) < (order.get(over) ?? -1);
  const rejected: Rejection[] = [];
  // Only layers outside the grant can be covered. The latest of them in the old
  // order tells, without trying each, whether all of them were lower before.
  const below: string[] = [];
  let latest = -1;
  // What opaque layers hide, by the parent they are in, and each one's place.
  const bodies = new Map<string | null, Array<{ at: number; certain: Rect[] }>>();
  const place = new Map<string, number>();
  for (const item of paintOrder(now)) {
    const [owner = '', ...rest] = item.key.split('/');
    const edited = judged.made.has(owner) || scope.covers(owner);
    const area = edited ? (later.get(item.key) ?? []) : [];
    if (area.length > 0) {
      const chain: string[] = [];
      for (let at = item.shown.parent; at !== null; at = now.items.get(at)?.shown.parent ?? null)
        chain.push(at);
      const source = [judged.sources.get(owner) ?? owner, ...rest].join('/');
      const painted = earlier.get(source) ?? [];
      const lay = boxes(painted);
      const unchanged = area.filter((piece) => repeats(piece, painted));
      const changed = area.filter((piece) => !unchanged.includes(piece));
      // Nothing is new and nothing below has come from above: nothing to try.
      const settled = changed.length === 0 && latest < (order.get(source) ?? -1);
      const faint = noMore(strongest(area), strongest(painted));
      const covered = (settled ? [] : below).find((under) => {
        if (chain.includes(under)) return false;
        // What of the layer below paint could hide.
        const targets = (later.get(under) as Piece[]).map((piece) => piece.core ?? piece.box);
        const wasLower = lower(under, source);
        const inner = targets.map(within);
        const fresh = wasLower ? changed : area;
        const touching = fresh.filter((piece) => inner.some((target) => meets(piece.box, target)));
        if (touching.length === 0) return false;
        if (
          wasLower &&
          faint &&
          backdrop(
            was.items.get(under),
            sure(earlier.get(under) ?? []),
            targets,
            sure(later.get(under) as Piece[]),
            lay,
            boxes(area),
          )
        )
          return false;
        // A granted layer around it that already painted over this hid it then.
        const held = chain.flatMap((key) => {
          const box = was.items.get(key);
          if (!box || box.shown.parent === null || !scope.covers(key.split('/')[0] as string))
            return [];
          return lower(under, key) ? (earlier.get(key) ?? []) : [];
        });
        const before = wasLower ? [...painted, ...held] : held;
        const hidden = [...chain, null].flatMap((key) =>
          (bodies.get(key) ?? []).flatMap((body) =>
            body.at > (place.get(under) ?? 0) ? body.certain : [],
          ),
        );
        return touching.some((piece) => {
          if (before.some((old) => shrunk(piece, old))) return false;
          const holes = [
            ...hidden,
            ...sure(
              before.filter(
                (old) => (!old.glyph || piece.glyph) && noMore(piece.strength, old.sure),
              ),
            ),
          ];
          return inner.some(
            (target) =>
              meets(piece.box, target) && uncovered(overlap(piece.box, target), holes).length > 0,
          );
        });
      });
      if (covered !== undefined && rejected.length < CANVAS_AGENT_LIMITS.rejections)
        rejected.push({
          objectId: clip(item.key),
          reason: 'covers',
          message: `it would newly lie over ${clip(covered)}, which is outside the grant`,
        });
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
  return rejected;
}
