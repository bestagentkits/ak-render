/**
 * Which value labels a slide chart writes, and the shares of a pie. The web
 * deck and the PowerPoint export both ask here.
 *
 * A series is labelled at every point only when every one fits; otherwise at
 * its highest, its lowest and its last. An area chart with several series
 * labels the top edge and the last point of each series.
 */

import type { LabelSpace } from './label-collisions.js';
import type { ChartSeries } from './types.js';

/** The points a series is labelled at: all when they all fit, else the key ones. */
export interface SeriesLabels {
  all: number[];
  key: number[];
}

/** The first index whose value beats every earlier one. */
const firstBest = (values: readonly number[], beats: (a: number, b: number) => boolean): number =>
  values.reduce((best, value, i) => (beats(value, values[best] as number) ? i : best), 0);

export function wantedLabels(kind: string, series: readonly (readonly number[])[]): SeriesLabels[] {
  return series.map((values, s) => {
    const every = values.map((_, i) => i);
    const last = values.length - 1;
    if (kind === 'area' && series.length > 1) {
      const top = every.filter((i) => {
        const column = series.map((other) => other[i] as number);
        return firstBest(column, (a, b) => a > b) === s;
      });
      const points = [...new Set([...top, last])].sort((a, b) => a - b);
      return { all: points, key: points };
    }
    const key = [firstBest(values, (a, b) => a > b), firstBest(values, (a, b) => a < b), last];
    return { all: every, key: [...new Set(key)] };
  });
}

/**
 * Place the labels in `space`, series by series. `place` returns what it wrote,
 * or `undefined` for a label with no room. Lines and areas share a single
 * label at an identical value in the same category. A null entry means the
 * figure is already present on another series, not an omitted value.
 */
export function placeLabels<T>(
  wanted: readonly SeriesLabels[],
  space: LabelSpace,
  place: (series: number, point: number) => T | undefined,
  pointed?: readonly ChartSeries[],
): (T | null | undefined)[][] {
  const out: (T | null | undefined)[][] = wanted.map(() => []);
  // Check committed labels only. An attempt to fit the rest of a series may
  // be rolled back, in which case another series can still label its point.
  const shared = (s: number, i: number) =>
    pointed?.some(
      (series, other) =>
        other !== s && series.values[i] === pointed[s]?.values[i] && out[other]?.[i] != null,
    );
  const write = (s: number, i: number) => (shared(s, i) ? null : place(s, i));
  // The key points of every series come first, so none is crowded out.
  wanted.forEach(({ key }, s) => {
    for (const i of key) (out[s] as (T | null | undefined)[])[i] = write(s, i);
  });
  wanted.forEach(({ all, key }, s) => {
    const placed = out[s] as (T | null | undefined)[];
    const rest = all.filter((i) => !key.includes(i));
    if (rest.length === 0 || key.some((i) => placed[i] === undefined)) return;
    const restore = space.checkpoint();
    const others: (T | null)[] = [];
    for (const i of rest) {
      const label = write(s, i);
      if (label === undefined) {
        restore();
        return;
      }
      others.push(label);
    }
    rest.forEach((i, at) => {
      placed[i] = others[at];
    });
  });
  pointed?.forEach((series, s) => {
    const placed = out[s] as (T | null | undefined)[];
    series.values.forEach((_, i) => {
      if (placed[i] === undefined && shared(s, i)) placed[i] = null;
    });
  });
  return out;
}

/** Each value's part of the whole, without the total overflowing; 0 for none. */
export function shares(values: readonly number[]): number[] {
  const most = values.reduce((max, v) => Math.max(max, v), 0);
  if (most === 0) return values.map(() => 0);
  const scaled = values.map((v) => Math.max(v, 0) / most);
  const total = scaled.reduce((sum, v) => sum + v, 0);
  return scaled.map((v) => v / total);
}
