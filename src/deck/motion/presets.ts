/** The typed presets a track or a story beat may name. */

import type { Animation, Keyframe } from './motion-schema.js';

/** A preset keyframe may also clip from the right, as a chart or diagram wipes in. */
type PresetFrame = Keyframe & { clip?: number };

const ENTRANCES: Readonly<Record<string, readonly PresetFrame[]>> = {
  fade: [
    { offset: 0, opacity: 0 },
    { offset: 1, opacity: 1 },
  ],
  rise: [
    { offset: 0, y: 40, opacity: 0 },
    { offset: 1, y: 0, opacity: 1 },
  ],
  'slide-left': [
    { offset: 0, x: 80, opacity: 0 },
    { offset: 1, x: 0, opacity: 1 },
  ],
  'slide-right': [
    { offset: 0, x: -80, opacity: 0 },
    { offset: 1, x: 0, opacity: 1 },
  ],
  pop: [
    { offset: 0, scale: 0.8, opacity: 0 },
    { offset: 1, scale: 1, opacity: 1 },
  ],
  wipe: [
    { offset: 0, clip: 100 },
    { offset: 1, clip: 0 },
  ],
};

const EMPHASES: Readonly<Record<string, readonly PresetFrame[]>> = {
  pulse: [
    { offset: 0, scale: 1 },
    { offset: 0.5, scale: 1.08 },
    { offset: 1, scale: 1 },
  ],
  nudge: [
    { offset: 0, x: 0 },
    { offset: 0.5, x: 18 },
    { offset: 1, x: 0 },
  ],
  spin: [
    { offset: 0, rotation: 0 },
    { offset: 1, rotation: 360 },
  ],
  dim: [
    { offset: 0, opacity: 1 },
    { offset: 0.5, opacity: 0.35 },
    { offset: 1, opacity: 1 },
  ],
};

export const ENTRANCE_PRESETS = Object.keys(ENTRANCES);
export const EMPHASIS_PRESETS = Object.keys(EMPHASES);

/** An exit takes the names of the entrances and plays them backwards. */
export const presetNames = (kind: Animation['kind']): string[] =>
  kind === 'emphasis' ? EMPHASIS_PRESETS : ENTRANCE_PRESETS;

export function presetKeyframes(kind: Animation['kind'], name?: string): Keyframe[] {
  const table = kind === 'emphasis' ? EMPHASES : ENTRANCES;
  const fallback = kind === 'emphasis' ? 'pulse' : 'fade';
  const frames = (
    name !== undefined && Object.hasOwn(table, name) ? table[name] : table[fallback]
  ) as readonly PresetFrame[];
  const copy = frames.map((frame) => ({ ...frame }));
  if (kind !== 'exit') return copy;
  return copy.reverse().map((frame) => ({ ...frame, offset: 1 - frame.offset }));
}
