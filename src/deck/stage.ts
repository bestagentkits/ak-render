/**
 * The one coordinate system of a deck.
 *
 * Every layout, override and adapter uses the same 16:9 stage of 1280 x 720
 * units: x grows right, y grows down, rotation is clockwise in degrees about
 * the box centre. One unit is a CSS pixel at 1280 wide and exactly 9525 EMU,
 * so the stage is PowerPoint's default widescreen slide (13.333 x 7.5 in) and
 * no adapter has to round.
 */

export const STAGE = { width: 1280, height: 720 } as const;
/** English Metric Units (OOXML) per stage unit. */
export const EMU_PER_UNIT = 9525;
/** Typographic points per stage unit. */
export const POINTS_PER_UNIT = 0.75;

export interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Clockwise degrees about the centre, 0 to 359.99. */
  rotation: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Round to two decimals so split slots never emit long binary fractions. */
export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function toEmu(units: number): number {
  return Math.round(units * EMU_PER_UNIT);
}

/** The axis-aligned box a rotated frame covers. */
export function rotatedBounds(frame: Frame): Box {
  if (frame.rotation % 180 === 0) return { x: frame.x, y: frame.y, w: frame.w, h: frame.h };
  const radians = (frame.rotation * Math.PI) / 180;
  const cos = Math.abs(Math.cos(radians));
  const sin = Math.abs(Math.sin(radians));
  const w = round2(frame.w * cos + frame.h * sin);
  const h = round2(frame.w * sin + frame.h * cos);
  return { x: round2(frame.x + (frame.w - w) / 2), y: round2(frame.y + (frame.h - h) / 2), w, h };
}
