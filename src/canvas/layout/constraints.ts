/**
 * How one axis of a layer follows its parent when the parent's size differs
 * from the size the layer was authored against.
 */
import type { Constraints } from '../../design/types.js';

export type Anchor = 'start' | 'end' | 'stretch' | 'center' | 'scale';

export interface Span {
  position: number;
  size: number;
}

export function horizontalAnchor(constraints: Constraints | undefined): Anchor {
  switch (constraints?.horizontal) {
    case 'right':
      return 'end';
    case 'left-right':
      return 'stretch';
    case 'center':
    case 'scale':
      return constraints.horizontal;
    default:
      return 'start';
  }
}

export function verticalAnchor(constraints: Constraints | undefined): Anchor {
  switch (constraints?.vertical) {
    case 'bottom':
      return 'end';
    case 'top-bottom':
      return 'stretch';
    case 'center':
    case 'scale':
      return constraints.vertical;
    default:
      return 'start';
  }
}

/** The authored span inside a parent that went from `from` to `to`. */
export function constrain(anchor: Anchor, span: Span, from: number, to: number): Span {
  const { position, size } = span;
  const delta = to - from;
  switch (anchor) {
    case 'end':
      return { position: position + delta, size };
    case 'stretch':
      return { position, size: Math.max(0, size + delta) };
    case 'center':
      return { position: position + delta / 2, size };
    case 'scale': {
      // A parent authored with no size has no ratio to scale by.
      const k = from > 0 ? to / from : 1;
      return { position: position * k, size: size * k };
    }
    default:
      return { position, size };
  }
}

/**
 * The authored span that `constrain` turns into `target`, or `undefined` when
 * the anchor cannot produce it (stretching below zero, scaling from nothing).
 */
export function unconstrain(
  anchor: Anchor,
  target: Span,
  from: number,
  to: number,
): Span | undefined {
  const { position, size } = target;
  const delta = to - from;
  switch (anchor) {
    case 'end':
      return { position: position - delta, size };
    case 'stretch':
      return size - delta < 0 ? undefined : { position, size: size - delta };
    case 'center':
      return { position: position - delta / 2, size };
    case 'scale': {
      const k = from > 0 ? to / from : 1;
      return k > 0 ? { position: position / k, size: size / k } : undefined;
    }
    default:
      return { position, size };
  }
}

/** Keep the anchored edge or centre when hugging or a limit changes the size. */
export function reanchor(anchor: Anchor, span: Span, size: number): number {
  if (anchor === 'end') return span.position + span.size - size;
  if (anchor === 'center') return span.position + (span.size - size) / 2;
  return span.position;
}
