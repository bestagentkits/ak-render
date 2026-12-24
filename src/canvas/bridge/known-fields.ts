/**
 * A copy of a layer or asset made from the fields the format knows, at every
 * depth. A design keeps keys it does not know; a page must not carry them.
 * Browser-safe.
 */

import { isTokenRef } from '../../design/dependencies.js';
import { isPlainObject } from '../../json.js';

/**
 * `1` is a value: a scalar, a token reference or a list of them. `'*'` takes
 * every key of a map.
 */
type Shape = 1 | readonly [Shape] | { readonly [key: string]: Shape };

const fields = (names: string): Record<string, Shape> =>
  Object.fromEntries(names.split(' ').map((name) => [name, 1]));

const point = fields('x y');
const paint = {
  ...fields('kind color opacity'),
  stops: [fields('at color')],
  from: point,
  to: point,
} as const;
const stroke = { ...fields('width align dash cap join'), paint } as const;
const textStyle = fields(
  'fontFamily fontSize fontWeight italic lineHeight letterSpacing color decoration',
);
const run = { ...fields('start end href'), textStyle } as const;
const override = {
  ...fields('text asset alt opacity hidden'),
  textStyle,
  runs: [run],
  fills: [paint],
  strokes: [stroke],
} as const;

const common = {
  ...fields('id type x y width height rotation flipX flipY opacity hidden radius'),
  fills: [paint],
  strokes: [stroke],
  shadows: [fields('x y blur spread color inset')],
  constraints: fields('horizontal vertical'),
  layoutItem: fields('width height minWidth maxWidth minHeight maxHeight absolute'),
} as const;
const container = {
  ...fields('children clip'),
  layout: fields('mode gap padding align justify wrap'),
} as const;

const BY_TYPE: Record<string, Record<string, Shape>> = {
  artboard: container,
  frame: container,
  group: container,
  component: container,
  text: { ...fields('text align verticalAlign'), textStyle, runs: [run] },
  shape: fields('shape sides ratio'),
  path: {
    ...fields('fillRule'),
    subpaths: [{ ...fields('closed'), points: [{ ...fields('x y kind'), in: point, out: point }] }],
  },
  image: { ...fields('asset fit alt'), crop: fields('x y width height') },
  instance: {
    ...fields('component'),
    overrides: { '*': override },
    nested: [{ ...fields('at'), override }],
  },
  widget: { ref: fields('kind block document') },
};

const asset = fields('mime sha256 size data family weight fontStyle');

function plain(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(plain).filter((item) => item !== undefined);
  return isTokenRef(value) ? { token: value.token } : undefined;
}

function pick(value: unknown, shape: Shape): unknown {
  if (shape === 1) return plain(value);
  if (Array.isArray(shape))
    return Array.isArray(value)
      ? value.map((item) => pick(item, (shape as readonly [Shape])[0]))
      : undefined;
  if (!isPlainObject(value)) return undefined;
  const map = shape as { readonly [key: string]: Shape };
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const inner = Object.hasOwn(map, key) ? map[key] : map['*'];
    const kept = inner === undefined ? undefined : pick(item, inner);
    if (kept !== undefined) out[key] = kept;
  }
  return out;
}

export function knownNode(node: Record<string, unknown>): Record<string, unknown> {
  const byType = BY_TYPE[node.type as string] ?? {};
  return pick(node, { ...common, ...byType }) as Record<string, unknown>;
}

export const knownAsset = <T>(value: T): T => pick(value, asset) as T;
