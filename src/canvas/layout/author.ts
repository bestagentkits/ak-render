/**
 * The inverse of placement: which `x`, `y`, `width` and `height` to store so
 * that a layer outside auto layout is shown at a wanted box. Resize, move,
 * detach, attach and reset all write through `authorBox`, so shown and stored
 * boxes are converted in one place.
 */
import type { Constraints } from '../../design/types.js';
import {
  type Anchor,
  constrain,
  horizontalAnchor,
  type Span,
  unconstrain,
  verticalAnchor,
} from './constraints.js';
import type { Axis } from './types.js';

export interface BoxSize {
  width: number;
  height: number;
}
export interface Rect extends BoxSize {
  x: number;
  y: number;
}

export interface Placement {
  /** Size of the parent as stored, which the stored box is relative to. */
  from: BoxSize;
  /** Size the parent is shown at. */
  to: BoxSize;
  constraints: Constraints | undefined;
  /** The stored box now. */
  stored: Rect;
  /**
   * Axes whose shown size does not come from the stored one, because content or
   * a limit decides it: the stored size stays and only the position is solved.
   */
  keep: Partial<Record<Axis, boolean>>;
}

export interface Authored {
  box: Partial<Rect>;
  /** Axes where no stored value gives the box under the constraint, which has to go. */
  dropped: Axis[];
}

function authorAxis(
  anchor: Anchor,
  want: Span,
  size: number,
  keep: boolean,
  from: number,
  to: number,
): Span | undefined {
  if (!keep) return unconstrain(anchor, want, from, to);
  // Undo `reanchor`, which keeps the anchored edge when the size is not the stored one.
  const spanSize = constrain(anchor, { position: 0, size }, from, to).size;
  const slack = spanSize - want.size;
  const position = want.position - (anchor === 'end' ? slack : anchor === 'center' ? slack / 2 : 0);
  const solved = unconstrain(
    anchor === 'stretch' ? 'start' : anchor,
    { position, size: 0 },
    from,
    to,
  );
  return solved && { position: solved.position, size };
}

/** Stored values for the `axes` of `want`, both in the parent's space. */
export function authorBox(want: Rect, at: Placement, axes: readonly Axis[]): Authored {
  const out: Authored = { box: {}, dropped: [] };
  for (const axis of axes) {
    const wide = axis === 'width';
    const position = wide ? 'x' : 'y';
    const anchor = wide ? horizontalAnchor(at.constraints) : verticalAnchor(at.constraints);
    const span = { position: want[position], size: want[axis] };
    let solved = authorAxis(
      anchor,
      span,
      at.stored[axis],
      at.keep[axis] === true,
      at.from[axis],
      at.to[axis],
    );
    if (!solved) {
      out.dropped.push(axis);
      solved = { position: span.position, size: at.keep[axis] ? at.stored[axis] : span.size };
    }
    out.box[position] = solved.position;
    out.box[axis] = solved.size;
  }
  return out;
}
