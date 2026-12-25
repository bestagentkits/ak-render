/**
 * The canvas-frame block's one way into the code that draws. The compiler an
 * editable page carries replaces this module, so that a page without a canvas
 * frame holds none of that code (`scripts/editor-compiler-bundle.mjs`).
 */

import { loadSnapshot, readSnapshotAsset } from '../../canvas/bridge/asset.js';
import { runtimeDecompressors } from '../../canvas/bridge/decompress.js';
import { type DrawnFrame, drawSnapshot } from '../../canvas/bridge/draw.js';
import type { Snapshot } from '../../canvas/bridge/snapshot.js';
import { type Box, round2 } from '../../deck/stage.js';
import { parseEmbeddedAssets } from '../../spec/embedded-assets.js';

export { mergeFontFaces } from '../../canvas/bridge/font-faces.js';
export type { DrawnFrame };
export { loadSnapshot, readSnapshotAsset };

export function drawFrame(
  document: Snapshot['document'],
  prefix: string,
  labels: ReadonlyMap<string, string>,
): DrawnFrame {
  return drawSnapshot(document, prefix, runtimeDecompressors, labels);
}

export interface PlacedFrame extends Omit<DrawnFrame, 'width' | 'height'> {
  /** Where the drawing covers the host, in the box's units. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Box units for each CSS pixel of the frame. */
  scale: number;
  /** The text alternative the author wrote. */
  alt: string;
}

/**
 * Fit the frame of a `canvas-frame` block inside `box`, centred and in
 * proportion. `ids` starts every id of the drawing and must differ between two
 * drawings on one page. Throws `BridgeError` when the pinned copy is missing or
 * damaged; validation of the host document reports that first.
 */
export function resolveCanvasFrame(
  block: Record<string, unknown>,
  assets: unknown,
  box: Box,
  ids: string,
): PlacedFrame {
  const asset = readSnapshotAsset(String(block.snapshot), parseEmbeddedAssets(assets).assets);
  const drawn = drawSnapshot(loadSnapshot(asset).document, ids, runtimeDecompressors);
  const scale = Math.min(box.w / drawn.width, box.h / drawn.height);
  const width = round2(drawn.width * scale);
  const height = round2(drawn.height * scale);
  return {
    ...drawn,
    x: round2(box.x + (box.w - width) / 2),
    y: round2(box.y + (box.h - height) / 2),
    width,
    height,
    scale,
    alt: String(block.alt ?? ''),
  };
}
