/**
 * Entry of the compiler bundle an editable deck carries. Save, Save As and both
 * exports rebuild the file with the same `compileDeck` as the command line, and
 * the editor changes the deck only through the same operations and lock rules.
 */

import { MOTION_EASINGS } from '../../motion/recipes.js';
import { lockOverrides } from '../agent/scoped-edit.js';
import {
  alignObjects,
  distributeObjects,
  groupObjects,
  nudgeObjects,
  resetObject,
  resetSlide,
  rotateObjects,
  ungroupObjects,
} from '../arrange.js';
import { diffDecks } from '../diff.js';
import { resolveDeck } from '../geometry.js';
import { type CompileDeckOptions, compileDeck, everySlide } from '../html/compile.js';
import { completeLayout, LAYOUTS } from '../layouts.js';
import { presetNames } from '../motion/presets.js';
import { orderedTracks, slideTimeline, slideTransition } from '../motion/timeline.js';
import * as tracks from '../motion/tracks.js';
import * as operations from '../operations.js';
import { DECK_LIMITS } from '../schema.js';
import type { DeckDocument } from '../types.js';
import { validateDeck } from '../validate.js';
import { type HostFiles, hostResolvers } from './host-files.js';

/**
 * A save must never be lost to a layout verdict, so an editable copy is written
 * with content that does not fit. The published copy keeps the refusal.
 */
function compile(spec: unknown, options: CompileDeckOptions = {}) {
  return compileDeck(
    spec,
    // A file written for the disk is refused when it needs files beside it.
    options.editable === true ? { ...options, allowOverflow: true } : { ...options, ...fromHost() },
  );
}

/** Resolvers over the files a host put in this page; none on a page from disk. */
function fromHost() {
  const text = globalThis.document?.getElementById('ak-deck-files')?.textContent;
  return text ? hostResolvers(JSON.parse(text) as HostFiles) : {};
}

/**
 * What the canvas draws: every slide, hidden ones included, as the audience
 * would see each. Hidden objects take no room there, so they stay out.
 */
function preview(deck: DeckDocument) {
  const { parts, diagnostics } = compileDeck(everySlide(deck), {
    allowOverflow: true,
    parts: true,
    ...fromHost(),
  });
  return { ...parts, diagnostics };
}

/** The running order and timeline of one slide, for the editor's preview. */
function motion(deck: DeckDocument, slideId: string) {
  const resolved = resolveDeck(everySlide(deck));
  const at = resolved.slides.findIndex((slide) => slide.id === slideId);
  const read = (index: number) => {
    const slide = resolved.slides[index];
    return (slide?.readingOrder ?? []).flatMap(
      (id) => slide?.objects.find((object) => object.id === id && !object.hidden) ?? [],
    );
  };
  const transition = deck.slides[at]?.transition;
  return {
    tracks: orderedTracks(read(at)).map((entry) => ({
      object: entry.object.id,
      track: entry.track,
    })),
    frames: Object.fromEntries(read(at).map((object) => [object.id, object.frame])),
    timeline: slideTimeline(read(at), PREVIEW_EASINGS),
    ...(transition === undefined
      ? {}
      : { transition: slideTransition(transition, read(at - 1), read(at), PREVIEW_EASINGS) }),
    presets: {
      entrance: presetNames('entrance'),
      emphasis: presetNames('emphasis'),
      exit: presetNames('exit'),
    },
  };
}

const PREVIEW_EASINGS = { ...MOTION_EASINGS, standard: 'ease' };

const problems = (deck: unknown) => validateDeck(deck).diagnostics;

Object.defineProperty(globalThis, 'akRenderCompiler', {
  value: Object.freeze({
    compile,
    deck: Object.freeze({
      preview,
      resolve: resolveDeck,
      problems,
      lockOverrides,
      diff: diffDecks,
      layoutsOf: (deck: DeckDocument) => [...LAYOUTS, ...(deck.layouts ?? []).map(completeLayout)],
      limits: DECK_LIMITS,
      motion,
      ops: Object.freeze({
        ...operations,
        ...tracks,
        alignObjects,
        distributeObjects,
        groupObjects,
        nudgeObjects,
        resetObject,
        resetSlide,
        rotateObjects,
        ungroupObjects,
      }),
    }),
  }),
  configurable: false,
});
