/** `ak-render export <deck> --format pdf|png`: what is compiled and what is left out. */

import { readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { DeckDocument } from './deck/types.js';
import { validateDeck } from './deck/validate.js';
import { slideFile } from './export/deck-export.js';

/** Every option a deck PDF or PNG export reads; any other is refused. */
export const DECK_EXPORT_FLAGS = [
  'format',
  'out',
  'scheme',
  'chromium',
  'timeout',
  'theme',
  'json',
  'allowOverflow',
] as const;

export interface DeckOmissions {
  hiddenSlides: number;
  hiddenObjects: number;
  /** Slides whose speaker notes are not in the file. */
  notes: number;
  /** Slides whose reveal steps are shown all at once. */
  revealSteps: number;
  /** Slides with animations or a transition, drawn still; absent when none. */
  motion?: number;
}

export function deckOmissions(text: string): DeckOmissions {
  const deck = validateDeck(text).deck as DeckDocument;
  const shown = deck.slides.filter((slide) => slide.hidden !== true);
  const moving = shown.filter(
    (slide) =>
      (slide.transition?.kind ?? 'none') !== 'none' ||
      (slide.objects ?? []).some((o) => o.hidden !== true && (o.animation?.length ?? 0) > 0),
  ).length;
  return {
    ...(moving === 0 ? {} : { motion: moving }),
    hiddenSlides: deck.slides.length - shown.length,
    hiddenObjects: shown.reduce(
      (sum, slide) => sum + (slide.objects ?? []).filter((o) => o.hidden === true).length,
      0,
    ),
    notes: shown.filter((slide) => (slide.notes ?? '') !== '').length,
    revealSteps: shown.filter((slide) =>
      (slide.objects ?? []).some((o) => o.hidden !== true && (o.step ?? 0) > 0),
    ).length,
  };
}

/** One line per kind of content the file does not carry as the deck has it. */
export function omissionLines(omitted: DeckOmissions, stills: number): string[] {
  const lines: [number, string][] = [
    [omitted.hiddenSlides, 'hidden slide(s) left out'],
    [omitted.hiddenObjects, 'hidden object(s) left out'],
    [omitted.notes, 'slide(s) with speaker notes: the notes are left out'],
    [omitted.revealSteps, 'slide(s) with reveal steps: every step is shown at once'],
    [
      omitted.motion ?? 0,
      'slide(s) with animations or transitions: not played; every object is drawn at its frame',
    ],
    [stills, '3D figure(s) drawn as still pictures'],
  ];
  return lines.filter(([count]) => count > 0).map(([count, what]) => `${count} ${what}`);
}

/** Slide files of an earlier, longer export that sit beside this one; never removed. */
export function staleSlideFiles(out: string, slides: number): string[] {
  const first = basename(slideFile(out, 1));
  const stem = first.slice(0, -'001.png'.length);
  const dir = dirname(resolve(out));
  return readdirSync(dir)
    .filter((name) => {
      const number = name.startsWith(stem)
        ? /^(\d{3,})\.png$/u.exec(name.slice(stem.length))
        : null;
      return number !== null && Number(number[1]) > slides;
    })
    .sort()
    .map((name) => join(dirname(out), name));
}
