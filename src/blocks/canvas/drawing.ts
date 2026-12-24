/**
 * The canvas-frame block's one way into the code that draws. The compiler an
 * editable page carries replaces this module, so that a page without a canvas
 * frame holds none of that code (`scripts/editor-compiler-bundle.mjs`).
 */

import { runtimeDecompressors } from '../../canvas/bridge/decompress.js';
import { type DrawnFrame, drawSnapshot } from '../../canvas/bridge/draw.js';
import type { Snapshot } from '../../canvas/bridge/snapshot.js';

export { loadSnapshot, readSnapshotAsset } from '../../canvas/bridge/asset.js';
export { mergeFontFaces } from '../../canvas/bridge/font-faces.js';
export { resolveCanvasFrame } from '../../canvas/bridge/resolve.js';
export type { DrawnFrame };

export function drawFrame(
  document: Snapshot['document'],
  prefix: string,
  labels: ReadonlyMap<string, string>,
): DrawnFrame {
  return drawSnapshot(document, prefix, runtimeDecompressors, labels);
}
