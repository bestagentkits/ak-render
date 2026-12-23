/**
 * The paint of a layer with token references replaced and defaults filled in.
 * Fills, strokes and shadows are listed back to front. Whatever cannot be
 * drawn is left out and named in `unresolved`.
 */
import { resolveToken } from '../../design/resolve.js';
import type {
  ColorValue,
  DesignDocument,
  DesignNode,
  NumberValue,
  Paint,
  Shadow,
  Stroke,
} from '../../design/types.js';
import type { Radii } from './primitives.js';
import type { Point } from './types.js';

export interface Color {
  /** `#rrggbb`. */
  color: string;
  alpha: number;
}

export interface ResolvedStop extends Color {
  at: number;
}

export type ResolvedPaint =
  | ({ kind: 'solid' } & Color)
  | {
      kind: 'linear' | 'radial';
      stops: ResolvedStop[];
      /**
       * Fractions of the layer's box. Linear: the line the colours run along.
       * Radial: `from` is the centre and `to` a point on the last stop's circle.
       */
      from: Point;
      to: Point;
      alpha: number;
    };

export interface ResolvedStroke {
  paint: ResolvedPaint;
  width: number;
  align: 'inside' | 'center' | 'outside';
  dash: number[];
  cap: 'butt' | 'round' | 'square';
  join: 'miter' | 'round' | 'bevel';
}

/**
 * The largest shadow spread that is drawn. A larger one is drawn at this size
 * and named by `unsupportedFeatures`.
 */
export const SHADOW_SPREAD_LIMIT = 2000;

export interface ResolvedShadow extends Color {
  x: number;
  y: number;
  blur: number;
  spread: number;
  inset: boolean;
}

export interface LayerPaint {
  fills: ResolvedPaint[];
  strokes: ResolvedStroke[];
  shadows: ResolvedShadow[];
  radii: Radii;
  /** Of the whole layer, its children included. */
  opacity: number;
  unresolved: string[];
}

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export function parseColor(value: string): Color | undefined {
  if (!HEX.test(value)) return undefined;
  let hex = value.slice(1).toLowerCase();
  if (hex.length < 6) hex = [...hex].map((c) => c + c).join('');
  return {
    color: `#${hex.slice(0, 6)}`,
    alpha: hex.length === 8 ? Number.parseInt(hex.slice(6), 16) / 255 : 1,
  };
}

/** Only a listed keyword reaches markup; the first one is the default. */
const oneOf = <T extends string>(value: T | undefined, allowed: readonly T[]): T =>
  allowed.includes(value as T) ? (value as T) : (allowed[0] as T);

const unit = (value: number | undefined) => Math.min(1, Math.max(0, value ?? 1));

export function layerPaint(doc: DesignDocument, node: DesignNode): LayerPaint {
  const unresolved: string[] = [];
  const literal = (value: unknown): unknown => {
    if (typeof value !== 'object' || value === null) return value;
    const name = (value as { token?: unknown }).token;
    if (typeof name !== 'string') return undefined;
    const found = resolveToken(doc, name);
    if (found === undefined) unresolved.push(`token "${name}" has no value`);
    return found;
  };
  const num = (value: NumberValue | undefined): number | undefined => {
    const found = literal(value);
    return typeof found === 'number' && Number.isFinite(found) ? found : undefined;
  };
  const color = (value: ColorValue): Color | undefined => {
    const found = literal(value);
    const parsed = typeof found === 'string' ? parseColor(found) : undefined;
    if (!parsed && found !== undefined) unresolved.push('a colour is not a hex colour');
    return parsed;
  };
  const paint = (value: Paint): ResolvedPaint | undefined => {
    const alpha = unit(value.opacity);
    if (value.kind === 'solid') {
      const found = color(value.color);
      return found && { kind: 'solid', color: found.color, alpha: found.alpha * alpha };
    }
    if (value.kind !== 'linear' && value.kind !== 'radial') {
      unresolved.push('a paint kind this version does not know');
      return undefined;
    }
    const stops: ResolvedStop[] = [];
    for (const stop of value.stops) {
      const found = color(stop.color);
      if (!found) return undefined;
      stops.push({ at: unit(stop.at), ...found });
    }
    const radial = value.kind === 'radial';
    return {
      kind: value.kind,
      stops,
      from: value.from ?? { x: radial ? 0.5 : 0, y: 0.5 },
      to: value.to ?? { x: 1, y: 0.5 },
      alpha,
    };
  };
  const present = <T>(value: T | undefined): value is T => value !== undefined;

  const stroke = (value: Stroke): ResolvedStroke | undefined => {
    const width = num(value.width);
    const found = paint(value.paint);
    if (!found || width === undefined || width <= 0) return undefined;
    const dash = (value.dash ?? []).map((d) => Math.max(0, d));
    return {
      paint: found,
      width,
      align: oneOf(value.align, ['center', 'inside', 'outside']),
      dash: dash.some((d) => d > 0) ? dash : [],
      cap: oneOf(value.cap, ['butt', 'round', 'square']),
      join: oneOf(value.join, ['miter', 'round', 'bevel']),
    };
  };
  const shadow = (value: Shadow): ResolvedShadow | undefined => {
    const found = color(value.color);
    return (
      found && {
        ...found,
        x: value.x,
        y: value.y,
        blur: Math.max(0, value.blur),
        spread: value.spread ?? 0,
        inset: value.inset === true,
      }
    );
  };
  const radius = node.radius;
  const corners = Array.isArray(radius)
    ? radius
    : Array<NumberValue | undefined>(4).fill(radius as NumberValue | undefined);
  return {
    fills: (node.fills ?? []).map(paint).filter(present),
    strokes: (node.strokes ?? []).map(stroke).filter(present),
    shadows: (node.shadows ?? []).map(shadow).filter(present),
    radii: corners.map((r) => Math.max(0, num(r) ?? 0)) as Radii,
    opacity: unit(node.opacity),
    unresolved: [...new Set(unresolved)],
  };
}
