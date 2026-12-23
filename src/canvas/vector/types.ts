/** What the vector engine takes and returns. Pure data; nothing here writes a document. */
import type { Command } from '../../design/commands/types.js';
import type { Point, Subpath } from '../../design/types.js';

export type { Command, Point, Subpath };

export interface Size {
  width: number;
  height: number;
}

/** A cubic segment. A straight one has its controls on its ends. */
export interface Segment {
  from: Point;
  c1: Point;
  c2: Point;
  to: Point;
  straight: boolean;
}

export interface PointRef {
  subpath: number;
  point: number;
}

/** `segment` i runs from point i to the next one, wrapping on a closed subpath. */
export interface SegmentRef {
  subpath: number;
  segment: number;
}

/** What a drawn layer is made of: subpaths in the layer's own space. */
export interface Outline {
  subpaths: Subpath[];
  fillRule: 'nonzero' | 'evenodd';
}

export interface VectorProblem {
  code: 'VECTOR_TARGET' | 'VECTOR_LOCKED' | 'VECTOR_BOUNDS' | 'VECTOR_INPUT' | 'VECTOR_UNSUPPORTED';
  nodeId: string;
  message: string;
}

/** An edit: the commands to apply as one batch (one undo step), or why there are none. */
export type VectorEditResult =
  | { ok: true; commands: Command[]; notes: string[]; id?: string }
  | ({ ok: false } & VectorProblem);
