/**
 * A change under a grant may not hide more of a layer outside it. Each side of
 * the comparison reads the pieces each layer visibly paints: before the change,
 * only what was certainly painted is exempt; after it, all that may be painted
 * counts. A piece that is as it was, or smaller, is not new, and neither is
 * moving about on a backdrop the layer lay on already.
 */
import type { DesignDocument } from '../../design/types.js';
import { overlap, type Rect, union } from '../render/painted.js';
import type { ResolvedScene, SceneItem } from '../render/resolved.js';
import { clip } from './answers.js';
import { type Grant, type Judged, type Rejection, scopeOf } from './grants.js';
import { CANVAS_AGENT_LIMITS } from './limits.js';
import { paintOrder } from './paint-order.js';
import { type Piece, repeats, visiblePieces } from './pieces.js';

/** Overlap this thin, in design units, is rounding and not covering. */
export const SLACK = 0.5;

const solid = (r: Rect) => r.width > 0 && r.height > 0;

const wide = (r: Rect) => r.width > SLACK && r.height > SLACK;

/** What of `rect` none of `holes` lies over, apart from slivers. */
export function uncovered(rect: Rect, holes: readonly Rect[]): Rect[] {
  let left = [rect];
  for (const hole of holes) {
    if (left.length === 0) break;
    left = left.flatMap((part) => {
      const cut = overlap(part, hole);
      if (!solid(cut)) return [part];
      const right = cut.x + cut.width;
      const bottom = cut.y + cut.height;
      return [
        { x: part.x, y: part.y, width: part.width, height: cut.y - part.y },
        { x: part.x, y: bottom, width: part.width, height: part.y + part.height - bottom },
        { x: part.x, y: cut.y, width: cut.x - part.x, height: cut.height },
        { x: right, y: cut.y, width: part.x + part.width - right, height: cut.height },
      ].filter(wide);
    });
  }
  return left;
}

const meets = (a: Rect, b: Rect) => wide(overlap(a, b));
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
    sizeOf(area) <= Math.max(sizeOf(lay), sizeOf(now) / 2) + SLACK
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
  const below: string[] = [];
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
      const exemptions = sure(painted);
      // Worked out once, whatever number of layers lie below.
      let changed: Piece[] | undefined;
      const covered = below.find((under) => {
        if (chain.includes(under) || !outside(under)) return false;
        const targets = boxes(later.get(under) as Piece[]);
        const wasLower = lower(under, source);
        if (wasLower) changed ??= area.filter((piece) => !repeats(piece, painted));
        const fresh = wasLower && changed ? changed : area;
        const over = boxes(fresh).flatMap((rect) =>
          targets.filter((target) => meets(rect, target)).map((target) => overlap(rect, target)),
        );
        if (over.length === 0) return false;
        if (
          wasLower &&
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
          return lower(under, key) ? sure(earlier.get(key) ?? []) : [];
        });
        const exempt = wasLower ? [...exemptions, ...held] : held;
        return over.some((part) => uncovered(part, exempt).length > 0);
      });
      if (covered !== undefined && rejected.length < CANVAS_AGENT_LIMITS.rejections)
        rejected.push({
          objectId: clip(item.key),
          reason: 'covers',
          message: `it would newly lie over ${clip(covered)}, which is outside the grant`,
        });
    }
    if ((later.get(item.key)?.length ?? 0) > 0) below.push(item.key);
  }
  return rejected;
}
