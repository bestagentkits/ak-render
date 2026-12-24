/**
 * Canvas typography: fonts, line layout, caret geometry and the editing model.
 * Browser-safe; `node-fonts.ts` (decompressors for local fonts) is not exported
 * here and is imported directly by Node callers.
 */

export { boundaryIndex, graphemeBoundaries, snapOffset } from '../../graphemes.js';
export * from './caret.js';
export * from './clipboard.js';
export * from './document-state.js';
export * from './editing.js';
export { FONT_LIMITS, type FontDecompressors, FontError } from './font-container.js';
export * from './font-face.js';
export * from './fonts.js';
export { layoutText, MAX_LAYOUT_TEXT } from './layout-text.js';
export * from './measure.js';
export { embeddingRights } from './rights.js';
export * from './runs.js';
export { TEXT_DEFAULTS } from './style.js';
export * from './types.js';
export { wordBoundary, wordRangeAt } from './words.js';
