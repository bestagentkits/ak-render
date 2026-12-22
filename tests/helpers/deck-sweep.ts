/**
 * Seeded cases for the property the block fit promises, across every admitted
 * type, built-in theme and slide width: a silent block is drawn whole with no
 * word or number broken, and a refused one really does not fit.
 */

import { PRESETS } from '../../src/theme/presets.js';
import { type Case, CORPUS_TYPES, caseDeck, LENGTHS } from './deck-corpus.js';

export const THEMES: readonly string[] = Object.keys(PRESETS);
const LANGUAGES = ['en', 'vi', 'ja'] as const;
export const SWEEP_FRAMES = [
  [1120, 456],
  [544, 456],
] as const;

export interface SweepCase extends Case {
  theme: string;
}

/** Every type in every theme, width and language; the length is picked by position. */
export function sweepOf(type: string, typeIndex: number): SweepCase[] {
  return THEMES.flatMap((theme, t) =>
    SWEEP_FRAMES.flatMap((frame, f) =>
      LANGUAGES.map((language, l) => ({
        type,
        theme,
        frame,
        language,
        length: LENGTHS[(typeIndex + t + f * 2 + l) % LENGTHS.length] as Case['length'],
      })),
    ),
  );
}

export const SWEEP_TYPES = CORPUS_TYPES;

export function sweepDeck(item: SweepCase): Record<string, unknown> {
  return { ...caseDeck(item), theme: item.theme };
}
