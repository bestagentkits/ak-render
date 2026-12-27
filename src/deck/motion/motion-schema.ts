/**
 * Motion of a deck: per-object animation tracks and the transition into a
 * slide. Values are numbers and enums only; a deck never carries CSS, easing
 * strings or SVG path data.
 */

import { MOTION_EASINGS, type MotionEasing } from '../../motion/recipes.js';
import type { Schema } from '../schema.js';
import type { DeckDocument } from '../types.js';
import { presetNames } from './presets.js';

export const ANIMATION_KINDS = ['entrance', 'emphasis', 'exit'] as const;
export const ANIMATION_TRIGGERS = ['click', 'with', 'after'] as const;
export const TRANSITION_KINDS = ['none', 'fade', 'morph'] as const;

/** Offsets from the object's frame, in stage units, at a point of the track. */
export interface Keyframe {
  /** 0 to 1, ascending within a track. */
  offset: number;
  x?: number;
  y?: number;
  scale?: number;
  rotation?: number;
  opacity?: number;
}

/** A point of a motion path in stage units, with optional Bézier controls. */
export interface PathPoint {
  x: number;
  y: number;
  c1?: { x: number; y: number };
  c2?: { x: number; y: number };
}

export interface Animation {
  /** Unique within the slide. */
  id: string;
  kind: (typeof ANIMATION_KINDS)[number];
  preset?: string;
  keyframes?: Keyframe[];
  path?: PathPoint[];
  trigger: (typeof ANIMATION_TRIGGERS)[number];
  delayMs: number;
  durationMs: number;
  easing: MotionEasing;
  /** Tracks sharing a group are edited together. */
  group?: string;
  /** Running order among the slide's tracks, lowest first; 0 when omitted. */
  order?: number;
}

/** How a slide is entered. */
export interface Transition {
  kind: (typeof TRANSITION_KINDS)[number];
  durationMs: number;
  easing: MotionEasing;
  /** Morph pairs: an object of the previous slide to objects of this one. */
  map?: { from: string; to: string[] }[];
}

const MAX_MS = 60_000;
const ID: Schema = { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,63}$' };
const ms: Schema = { type: 'integer', minimum: 0, maximum: MAX_MS };
const number = (minimum: number, maximum: number): Schema => ({
  type: 'number',
  minimum,
  maximum,
});
const easing: Schema = { type: 'string', enum: Object.keys(MOTION_EASINGS) };

export const CONTROL_POINT_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['x', 'y'],
  properties: { x: number(-1280, 2560), y: number(-720, 1440) },
};

export const KEYFRAME_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['offset'],
  properties: {
    offset: number(0, 1),
    x: number(-1280, 1280),
    y: number(-720, 720),
    scale: number(0, 10),
    rotation: number(-3600, 3600),
    opacity: number(0, 1),
  },
};

export const PATH_POINT_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['x', 'y'],
  properties: {
    x: number(-1280, 2560),
    y: number(-720, 1440),
    c1: CONTROL_POINT_SCHEMA,
    c2: CONTROL_POINT_SCHEMA,
  },
};

export const ANIMATION_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'kind', 'trigger', 'delayMs', 'durationMs', 'easing'],
  properties: {
    id: ID,
    kind: { type: 'string', enum: ANIMATION_KINDS },
    preset: ID,
    keyframes: { type: 'array', minItems: 2, maxItems: 32, items: KEYFRAME_SCHEMA },
    path: { type: 'array', minItems: 2, maxItems: 64, items: PATH_POINT_SCHEMA },
    trigger: { type: 'string', enum: ANIMATION_TRIGGERS },
    delayMs: ms,
    durationMs: ms,
    easing,
    group: ID,
    order: { type: 'integer', minimum: 0, maximum: 1000 },
  },
};

export const MORPH_PAIR_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['from', 'to'],
  properties: {
    from: ID,
    to: { type: 'array', minItems: 1, maxItems: 40, uniqueItems: true, items: ID },
  },
};

export const TRANSITION_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'durationMs', 'easing'],
  properties: {
    kind: { type: 'string', enum: TRANSITION_KINDS },
    durationMs: ms,
    easing,
    map: { type: 'array', maxItems: 40, items: MORPH_PAIR_SCHEMA },
  },
};

export const MAX_ANIMATIONS = 20;

export function checkMotion(
  deck: DeckDocument,
  report: (path: string, message: string, rule: string, severity?: 'warning') => void,
): void {
  deck.slides.forEach((slide, i) => {
    const seen = new Set<string>();
    (slide.objects ?? []).forEach((object, j) => {
      (object.animation ?? []).forEach((track, k) => {
        const at = `slides[${i}].objects[${j}].animation[${k}]`;
        if (seen.has(track.id)) {
          report(`${at}.id`, `id "${track.id}" is already used on this slide`, 'deck/duplicate-id');
        }
        seen.add(track.id);
        if (track.preset !== undefined && !presetNames(track.kind).includes(track.preset)) {
          report(
            `${at}.preset`,
            `"${track.preset}" is not a preset for ${track.kind}; it plays as the default. Use ${presetNames(track.kind).join(', ')}`,
            'deck/unknown-preset',
            'warning',
          );
        }
        const offsets = (track.keyframes ?? []).map((frame) => frame.offset);
        if (offsets.some((offset, n) => n > 0 && offset <= (offsets[n - 1] as number))) {
          report(`${at}.keyframes`, 'offsets must ascend', 'deck/keyframe-order');
        }
      });
    });
    // Only a warning: moving a slide must not make the deck invalid, and an
    // unmatched object simply fades.
    const previous = new Set((deck.slides[i - 1]?.objects ?? []).map((o) => o.id));
    const current = new Set((slide.objects ?? []).map((o) => o.id));
    (slide.transition?.map ?? []).forEach((pair, k) => {
      if (previous.has(pair.from) && pair.to.every((id) => current.has(id))) return;
      report(
        `slides[${i}].transition.map[${k}]`,
        'names an object that is not on the previous or this slide; it will fade instead',
        'deck/unmatched-morph',
        'warning',
      );
    });
  });
}
