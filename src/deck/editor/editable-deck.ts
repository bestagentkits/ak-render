/**
 * `ak-render <deck> --editable`: the deck with its source, an editor and the
 * compiler that saves it, as one offline file. The compiler bundle is read from
 * `dist/` (written by `pnpm build`) only when this runs.
 */

import { readFileSync } from 'node:fs';
import { RenderError } from '../../errors.js';
import { DECK_EDITOR_RUNTIME } from './deck-runtime.generated.js';

const CANDIDATES = [
  // Next to this module in the published package (dist/deck/editor/).
  './deck-compiler.bundle.js',
  // From the source tree, after `pnpm build`.
  '../../../dist/deck/editor/deck-compiler.bundle.js',
];

let cached: string | undefined;

/** The options that make `compileDeck` write an editable deck. */
export function deckEditorOptions() {
  for (const candidate of cached === undefined ? CANDIDATES : []) {
    try {
      cached = readFileSync(new URL(candidate, import.meta.url), 'utf8');
      break;
    } catch {
      // Try the next location.
    }
  }
  if (cached === undefined) {
    throw new RenderError(
      'INTERNAL_ERROR',
      'the deck editor compiler bundle is missing; run pnpm build (it writes dist/deck/editor/deck-compiler.bundle.js)',
    );
  }
  return { editable: true, editorRuntime: DECK_EDITOR_RUNTIME, editorCompiler: cached };
}
