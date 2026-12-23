/**
 * Seeded cases for what the block fit promises, across every admitted type,
 * built-in theme, the widths slide slots really have, and the scripts decks are
 * written in. The same seed always gives the same cases.
 */

import { PRESETS } from '../../src/theme/presets.js';
import { type Case, CORPUS_TYPES, caseDeck, type Language, LENGTHS } from './deck-corpus.js';

export const THEMES: readonly string[] = Object.keys(PRESETS);
export const SWEEP_LANGUAGES: readonly Language[] = [
  'en',
  'vi',
  'de',
  'ja',
  'ar',
  'he',
  'th',
  'long',
];
/**
 * Every width the layouts give a block: five, four, three and two objects in a
 * row slot, a comparison column, the text side of an image story, its picture
 * side and the full content width. 300 stands for a frame set by hand.
 */
export const SWEEP_WIDTHS = [211, 268, 300, 363, 496, 544, 552, 640, 1120] as const;
/** Heights of the slots that take a block. */
export const SWEEP_HEIGHTS = [120, 160, 240, 336, 456, 456, 456, 464, 720] as const;

export interface SweepCase extends Case {
  theme: string;
}

export const SWEEP_TYPES = CORPUS_TYPES;

function source(seed: string): <T>(from: readonly T[]) => T {
  let state = 2166136261;
  for (const char of seed) state = Math.imul(state ^ (char.codePointAt(0) ?? 0), 16777619);
  return (from) => {
    state = Math.imul(state ^ (state >>> 15), 2246822507);
    state = Math.imul(state ^ (state >>> 13), 3266489909);
    state ^= state >>> 16;
    return from[Math.floor(((state >>> 0) / 4294967296) * from.length)] as (typeof from)[number];
  };
}

/** `count` cases of `type`, the themes and widths taken in turn so each is met. */
export function sweepOf(type: string, seed: number, count: number): SweepCase[] {
  const one = source(`${type}/${seed}`);
  const first = one(THEMES.map((_, i) => i));
  const across = one(SWEEP_WIDTHS.map((_, i) => i));
  return Array.from({ length: count }, (_, i) => ({
    type,
    theme: THEMES[(first + i) % THEMES.length] as string,
    frame: [SWEEP_WIDTHS[(across + i) % SWEEP_WIDTHS.length] as number, one(SWEEP_HEIGHTS)],
    language: one(SWEEP_LANGUAGES),
    length: one(LENGTHS),
  }));
}

export function sweepDeck(item: SweepCase): Record<string, unknown> {
  return { ...caseDeck(item), theme: item.theme };
}
