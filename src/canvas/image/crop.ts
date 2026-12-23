/**
 * Where an image layer's pixels go. Cropping only chooses a part of the source;
 * the stored bytes never change.
 */
import type { ImageNode } from '../../design/types.js';
import type { Size } from '../vector/types.js';

export type Crop = NonNullable<ImageNode['crop']>;
export type Fit = NonNullable<ImageNode['fit']>;
export const DEFAULT_FIT: Fit = 'cover';
export const FULL_CROP: Crop = { x: 0, y: 0, width: 1, height: 1 };

export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CropLayout {
  /** The part of the picture that is shown, in its pixels. */
  source: Region;
  /** Where that part is drawn, in the layer's box. */
  target: Region;
}

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, Number.isFinite(value) ? value : low));

/** A crop inside the picture with some width and height; `undefined` means all of it. */
export function normalizeCrop(crop: Crop | undefined, natural?: Size): Crop {
  if (!crop) return FULL_CROP;
  // At least one source pixel stays.
  const least = (side: number | undefined) => (side ? 1 / side : 1e-4);
  const x = clamp(crop.x, 0, 1 - least(natural?.width));
  const y = clamp(crop.y, 0, 1 - least(natural?.height));
  return {
    x,
    y,
    width: clamp(crop.width, least(natural?.width), 1 - x),
    height: clamp(crop.height, least(natural?.height), 1 - y),
  };
}

/**
 * `fill` stretches the cropped part over the box, `contain` shows all of it
 * centred, `cover` fills the box and trims the longer side evenly.
 */
export function cropLayout(
  natural: Size,
  box: Size,
  crop?: Crop,
  fit: Fit = DEFAULT_FIT,
): CropLayout {
  const c = normalizeCrop(crop, natural);
  const source = {
    x: c.x * natural.width,
    y: c.y * natural.height,
    width: c.width * natural.width,
    height: c.height * natural.height,
  };
  const target = { x: 0, y: 0, width: box.width, height: box.height };
  if (fit === 'fill' || box.width <= 0 || box.height <= 0) return { source, target };
  const kx = box.width / source.width;
  const ky = box.height / source.height;
  if (fit === 'contain') {
    const k = Math.min(kx, ky);
    const width = source.width * k;
    const height = source.height * k;
    return {
      source,
      target: { x: (box.width - width) / 2, y: (box.height - height) / 2, width, height },
    };
  }
  const k = Math.max(kx, ky);
  const width = box.width / k;
  const height = box.height / k;
  return {
    source: {
      x: source.x + (source.width - width) / 2,
      y: source.y + (source.height - height) / 2,
      width,
      height,
    },
    target,
  };
}
