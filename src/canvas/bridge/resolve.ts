/**
 * A pinned frame placed in a box, for a renderer that lays out its own objects,
 * such as a slide deck. It says where the drawing goes and what it reads as,
 * and writes no element of the host, so the host keeps rotation, links, the
 * image role and its fonts to itself. Browser-safe.
 */

import type { Box } from '../../deck/stage.js';
import { round2 } from '../../deck/stage.js';
import { parseEmbeddedAssets } from '../../spec/embedded-assets.js';
import { loadSnapshot, readSnapshotAsset } from './asset.js';
import { runtimeDecompressors } from './decompress.js';
import { type DrawnFrame, drawSnapshot } from './draw.js';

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
