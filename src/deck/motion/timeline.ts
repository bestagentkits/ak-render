/**
 * One timeline for a slide's animation tracks, shared by the player and the
 * editor's preview. It is pure arithmetic over typed values, so the same deck
 * always plays the same way.
 *
 * Cues run in `order`, then `step`, then reading order. A `click` cue opens the
 * next build (click) after the cue before it, `with` starts together with that
 * cue and `after` starts when it ends. An entrance on an object with `step: N`
 * always belongs to build N. Build 0 plays on entering the slide. No other cue
 * runs on an object before it is revealed: it opens in the reveal's build at the
 * earliest, a click cue in the build after it, and one written ahead of the
 * entrance that reveals its object runs right after that entrance.
 */

import type { DeckObject } from '../types.js';
import type { Animation, Keyframe, PathPoint, Transition } from './motion-schema.js';
import { presetKeyframes } from './presets.js';

/** A Web Animations keyframe; only the properties a track changes are set. */
export interface MotionFrame {
  offset: number;
  translate?: string;
  scale?: string;
  rotate?: string;
  opacity?: number;
  clipPath?: string;
}

export interface TimelineObject {
  id: string;
  step: number;
  frame: { x: number; y: number; w: number; h: number; rotation: number };
  source: Pick<DeckObject, 'animation'>;
}

export interface Cue {
  object: string;
  track: string;
  kind: Animation['kind'];
  build: number;
  /** Milliseconds from the start of its build. */
  start: number;
  duration: number;
  easing: string;
  frames: MotionFrame[];
}

export interface Timeline {
  /** Clicks the slide takes, `step` reveals included. */
  builds: number;
  cues: Cue[];
}

export type Easings = Readonly<Record<string, string>>;

/** Curve samples per path segment. */
const SAMPLES = 16;

const round = (value: number): number => Math.round(value * 100) / 100;

/** The points of a path: straight segments, or Bézier where controls are given. */
export function samplePath(path: readonly PathPoint[]): { x: number; y: number }[] {
  const points = [{ x: (path[0] as PathPoint).x, y: (path[0] as PathPoint).y }];
  for (let i = 1; i < path.length; i += 1) {
    const from = path[i - 1] as PathPoint;
    const to = path[i] as PathPoint;
    const a = from.c2;
    const b = to.c1;
    if (a === undefined && b === undefined) {
      points.push({ x: to.x, y: to.y });
      continue;
    }
    for (let n = 1; n <= SAMPLES; n += 1) {
      const t = n / SAMPLES;
      const u = 1 - t;
      const at = (axis: 'x' | 'y') =>
        round(
          u * u * u * from[axis] +
            3 * u * u * t * (a ?? from)[axis] +
            3 * u * t * t * (b ?? to)[axis] +
            t * t * t * to[axis],
        );
      points.push({ x: at('x'), y: at('y') });
    }
  }
  return points;
}

/** Path points are stage positions of the object's top left corner. */
function pathFrames(path: readonly PathPoint[], origin: { x: number; y: number }): MotionFrame[] {
  const points = samplePath(path);
  const along = [0];
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1] as { x: number; y: number };
    const b = points[i] as { x: number; y: number };
    along.push((along[i - 1] as number) + Math.sqrt((b.x - a.x) ** 2 + (b.y - a.y) ** 2));
  }
  const length = along[along.length - 1] as number;
  return points.map((point, i) => ({
    offset:
      length === 0
        ? i / (points.length - 1)
        : Math.round(((along[i] as number) / length) * 10_000) / 10_000,
    translate: `${round(point.x - origin.x)}px ${round(point.y - origin.y)}px`,
  }));
}

function keyframeFrames(keyframes: readonly Keyframe[], rotation: number): MotionFrame[] {
  const used = (key: keyof Keyframe) => keyframes.some((frame) => frame[key] !== undefined);
  const [x, y, scale, turn, opacity, clip] = (['x', 'y', 'scale', 'rotation', 'opacity'] as const)
    .map(used)
    .concat(keyframes.some((frame) => 'clip' in frame));
  return keyframes.map((frame) => ({
    offset: frame.offset,
    ...(x || y ? { translate: `${frame.x ?? 0}px ${frame.y ?? 0}px` } : {}),
    ...(scale ? { scale: String(frame.scale ?? 1) } : {}),
    ...(turn ? { rotate: `${round(rotation + (frame.rotation ?? 0))}deg` } : {}),
    ...(opacity ? { opacity: frame.opacity ?? 1 } : {}),
    ...(clip ? { clipPath: `inset(0 ${(frame as { clip?: number }).clip ?? 0}% 0 0)` } : {}),
  }));
}

/** The keyframes of one track: its own, its path, or those of its preset. */
export function trackFrames(track: Animation, frame: TimelineObject['frame']): MotionFrame[][] {
  const lists: MotionFrame[][] = [];
  const keyframes =
    track.keyframes ??
    (track.path === undefined ? presetKeyframes(track.kind, track.preset) : undefined);
  if (keyframes !== undefined) lists.push(keyframeFrames(keyframes, frame.rotation));
  if (track.path !== undefined) lists.push(pathFrames(track.path, frame));
  return lists;
}

/** The tracks of a slide in the order they run. `objects` are in reading order. */
export function orderedTracks<T extends TimelineObject>(
  objects: readonly T[],
): { object: T; track: Animation }[] {
  return objects
    .flatMap((object, at) =>
      (object.source.animation ?? []).map((track, n) => ({ object, track, at, n })),
    )
    .sort(
      (a, b) =>
        (a.track.order ?? 0) - (b.track.order ?? 0) ||
        a.object.step - b.object.step ||
        a.at - b.at ||
        a.n - b.n,
    );
}

/** Running order, with no cue ahead of the entrance that reveals its object. */
function playingOrder(objects: readonly TimelineObject[]) {
  const ordered = orderedTracks(objects);
  const held = new Map<TimelineObject, typeof ordered>();
  for (const object of new Set(ordered.map((entry) => entry.object))) {
    const own = ordered.filter((entry) => entry.object === object);
    const first = own.find((entry) => object.step > 0 || entry.track.kind !== 'emphasis');
    // An object that leaves before it enters is on the slide from the start.
    const reveals =
      object.step > 0 ? own.some((entry) => entry.track.kind === 'entrance') : first !== undefined;
    if (reveals && (object.step > 0 || first?.track.kind === 'entrance')) held.set(object, []);
  }
  return ordered.flatMap((entry) => {
    const waiting = held.get(entry.object);
    if (waiting === undefined) return [entry];
    if (entry.track.kind !== 'entrance') {
      waiting.push(entry);
      return [];
    }
    held.delete(entry.object);
    return [entry, ...waiting];
  });
}

/** Where a set of frames leaves an object, as offsets from its own frame. */
function restingPlace(frames: readonly MotionFrame[]): [number, number] | undefined {
  const last = frames[frames.length - 1]?.translate;
  if (last === undefined) return undefined;
  const [x = 0, y = 0] = last.split(' ').map((part) => Number.parseFloat(part));
  return [x, y];
}

export function slideTimeline(objects: readonly TimelineObject[], easings: Easings): Timeline {
  const cues: Cue[] = [];
  const rest = new Map<string, [number, number]>();
  const revealedAt = new Map<string, { build: number; start: number }>();
  let build = 0;
  let start = 0;
  let end = 0;
  let last = 0;
  for (const { object, track } of playingOrder(objects)) {
    const click = track.trigger === 'click';
    let next = click ? build + 1 : build;
    const reveal = revealedAt.get(object.id);
    if (track.kind === 'entrance') {
      if (object.step > 0) next = object.step;
    } else {
      const first = reveal?.build ?? object.step;
      next = Math.max(next, click ? first + 1 : first);
    }
    if (next !== build) [start, end] = [0, 0];
    const requested = (click ? 0 : track.trigger === 'with' ? start : end) + track.delayMs;
    // Another entrance on this click may start earlier than this object's.
    const at =
      track.kind !== 'entrance' && reveal?.build === next
        ? Math.max(requested, reveal.start)
        : requested;
    build = next;
    start = at;
    end = Math.max(end, at + track.durationMs);
    last = Math.max(last, build);
    if (track.kind === 'entrance' && reveal === undefined) {
      revealedAt.set(object.id, { build, start });
    }
    // A preset moves about the place the object is in, which a path may have changed.
    const preset = track.keyframes === undefined && track.path === undefined;
    const [x, y] = rest.get(object.id) ?? [0, 0];
    for (const own of trackFrames(track, object.frame)) {
      const frames =
        preset && (x !== 0 || y !== 0)
          ? own.map((frame) => {
              const offset = restingPlace([frame]);
              return offset === undefined
                ? frame
                : { ...frame, translate: `${round(x + offset[0])}px ${round(y + offset[1])}px` };
            })
          : own;
      // An exit's way out is not where the object is when it comes back.
      const left = track.kind === 'exit' ? undefined : restingPlace(frames);
      if (left !== undefined) rest.set(object.id, left);
      cues.push({
        object: object.id,
        track: track.id,
        kind: track.kind,
        build,
        start: at,
        duration: track.durationMs,
        easing: easings[track.easing] ?? 'ease',
        frames,
      });
    }
  }
  return { builds: Math.max(last, ...objects.map((object) => object.step)), cues };
}

/** Where an object's entrance puts it in the builds; 0 means on entering. */
export function entranceBuild(timeline: Timeline, object: TimelineObject): number {
  if (object.step > 0) return object.step;
  const first = timeline.cues.find((cue) => cue.object === object.id && cue.kind !== 'emphasis');
  return first?.kind === 'entrance' ? first.build : 0;
}

export interface MorphTarget {
  id: string;
  /** Offset and size ratio of the object it grows out of. */
  translate: string;
  scale: string;
  from: number;
  to: number;
}

export interface SlideTransition {
  kind: Transition['kind'];
  duration: number;
  easing: string;
  /** Matched pairs; one source may split into several objects. */
  pairs: { from: string; to: MorphTarget[] }[];
}

/** A slide's transition. Pairs naming a missing object are left out and fade. */
export function slideTransition(
  transition: Transition,
  previous: readonly TimelineObject[],
  objects: readonly TimelineObject[],
  easings: Easings,
): SlideTransition {
  const pairs = (transition.kind === 'morph' ? (transition.map ?? []) : []).flatMap((pair) => {
    const source = previous.find((object) => object.id === pair.from);
    if (source === undefined) return [];
    const a = source.frame;
    const to = pair.to.flatMap((id) => {
      const b = objects.find((object) => object.id === id)?.frame;
      if (b === undefined || b.w === 0 || b.h === 0) return [];
      return [
        {
          id,
          translate: `${round(a.x + a.w / 2 - b.x - b.w / 2)}px ${round(a.y + a.h / 2 - b.y - b.h / 2)}px`,
          scale: `${round(a.w / b.w)} ${round(a.h / b.h)}`,
          from: a.rotation,
          to: b.rotation,
        },
      ];
    });
    return to.length === 0 ? [] : [{ from: source.id, to }];
  });
  return {
    kind: transition.kind,
    duration: transition.durationMs,
    easing: easings[transition.easing] ?? 'ease',
    pairs,
  };
}
