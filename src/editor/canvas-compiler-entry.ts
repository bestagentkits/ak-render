/**
 * Entry of the drawing code for canvas frames, built apart from the compiler
 * (`scripts/editor-compiler-bundle.mjs`) and run after it.
 */

import * as drawing from '../blocks/canvas/drawing.js';

Object.defineProperty(globalThis, 'akRenderCanvas', {
  value: Object.freeze({ ...drawing }),
  configurable: false,
});
