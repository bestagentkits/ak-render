/**
 * Entry of the compiler bundle an editable deck carries. Save, Save As and both
 * exports rebuild the file with the same `compileDeck` as the command line, and
 * the editor changes the deck only through the same operations and lock rules.
 */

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
import * as operations from '../operations.js';
import { DECK_LIMITS } from '../schema.js';
import type { DeckDocument } from '../types.js';
import { validateDeck } from '../validate.js';

/**
 * A save must never be lost to a layout verdict, so an editable copy is written
 * with content that does not fit. The published copy keeps the refusal.
 */
function compile(spec: unknown, options: CompileDeckOptions = {}) {
  return compileDeck(
    spec,
    options.editable === true ? { ...options, allowOverflow: true } : options,
  );
}

/**
 * What the canvas draws: every slide, hidden ones included, as the audience
 * would see each. Hidden objects take no room there, so they stay out.
 */
function preview(deck: DeckDocument) {
  const { parts, diagnostics } = compileDeck(everySlide(deck), {
    allowOverflow: true,
    parts: true,
  });
  return { ...parts, diagnostics };
}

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
      ops: Object.freeze({
        ...operations,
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
