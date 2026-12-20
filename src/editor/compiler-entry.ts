/**
 * Entry of the compiler bundle an editable page carries
 * (`scripts/generate-editor-compiler.mjs`). It exposes `compile` on
 * `globalThis.akRenderCompiler`, so Save and both exports rebuild the page
 * from the current spec offline, with the same code as the CLI.
 */

import { compile } from '../render/render.js';

Object.defineProperty(globalThis, 'akRenderCompiler', {
  value: Object.freeze({ compile }),
  configurable: false,
});
