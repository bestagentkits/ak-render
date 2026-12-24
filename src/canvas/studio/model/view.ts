/** The one mapping between the canvas (world) and the screen: `screen = world * zoom + pan`. */
import type { Bounds } from '../../../design/geometry.js';

export interface View {
  zoom: number;
  panX: number;
  panY: number;
}

export interface Point {
  x: number;
  y: number;
}

export const ZOOM_MIN = 0.02;
export const ZOOM_MAX = 64;

export const clampZoom = (zoom: number): number => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));

export const toScreen = (view: View, p: Point): Point => ({
  x: p.x * view.zoom + view.panX,
  y: p.y * view.zoom + view.panY,
});

export const toWorld = (view: View, p: Point): Point => ({
  x: (p.x - view.panX) / view.zoom,
  y: (p.y - view.panY) / view.zoom,
});

/** Zoom so that the world point under `at` (screen) stays under it. */
export function zoomAt(view: View, at: Point, zoom: number): View {
  const next = clampZoom(zoom);
  const k = next / view.zoom;
  return { zoom: next, panX: at.x - (at.x - view.panX) * k, panY: at.y - (at.y - view.panY) * k };
}

/** Show `box` centred in a `width` by `height` screen, with a margin in screen pixels. */
export function fit(box: Bounds, width: number, height: number, margin = 48): View {
  const zoom = clampZoom(
    Math.min(
      Math.max(1, width - margin * 2) / Math.max(1, box.width),
      Math.max(1, height - margin * 2) / Math.max(1, box.height),
    ),
  );
  return {
    zoom,
    panX: width / 2 - (box.x + box.width / 2) * zoom,
    panY: height / 2 - (box.y + box.height / 2) * zoom,
  };
}

/** A ruler step of 1, 2 or 5 times a power of ten, at least `pixels` apart on screen. */
export function rulerStep(zoom: number, pixels = 56): number {
  const least = pixels / zoom;
  const power = 10 ** Math.floor(Math.log10(least));
  return [1, 2, 5, 10].map((n) => n * power).find((step) => step >= least - 1e-9) as number;
}
