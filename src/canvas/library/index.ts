/** Shared libraries, variants and token import for Canvas designs. */
export { canvasInstances } from './affected.js';
export { embeddedId, embedLibrary } from './embed.js';
export * from './free-ids.js';
export { type LibraryResult, parseLibrary, readLibrary } from './load.js';
export { type PackOptions, type PackResult, packLibrary } from './pack.js';
export { dropOrphaned, type OverrideRef } from './reconcile.js';
export * from './token-apply.js';
export * from './token-scan.js';
export * from './types.js';
export * from './variants.js';
export * from './versions.js';
