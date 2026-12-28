/**
 * Structural, reference and safety validation of a design document that is
 * already JSON. `parseDesign` bounds the text first; commands run this on their
 * result so no path can write an invalid document.
 */
import { DiagnosticBag } from '../diagnostics.js';
import { isPlainObject } from '../json.js';
import { base64Bytes, decodeBase64, signatureMatches } from '../spec/embedded-assets.js';
import { scanForbiddenKeys } from '../spec/forbidden.js';
import { sha256Bytes } from '../spec/sha256.js';
import { dependencyGraph, findCycles, isTokenRef } from './dependencies.js';
import { createReport, type DesignDiagnostic, type Report, show } from './diagnostics.js';
import {
  duplicateFaces,
  faceFieldProblems,
  hasFontSignature,
  isFontWeight,
} from './font-assets.js';
import { createPathResolver } from './instance-paths.js';
import { DESIGN_LIMITS } from './limits.js';
import { measureDocument } from './measure.js';
import { isSafeHref } from './run-links.js';
import { childIds } from './tree.js';
import {
  DESIGN_FORMAT,
  DESIGN_VERSION,
  type DesignDocument,
  type DesignNode,
  LOCK_ASPECTS,
  type OVERRIDE_FIELDS,
  type Override,
  type PathOverride,
} from './types.js';

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
export const isNodeId = (value: unknown): value is string =>
  typeof value === 'string' && ID.test(value) && !RESERVED.has(value);

const COLOR = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const FONT_FAMILY = /^[\p{L}\p{N} _-]{1,80}$/u;
const ASSET_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'font/woff2',
  'font/woff',
  'font/ttf',
  'font/otf',
]);

/** Checks one value and reports under `path`. */
type Check = (value: unknown, path: string, at: Context) => void;
interface Context {
  report: Report;
  tokens: Record<string, unknown>;
  nodeId?: string | undefined;
  /** The definition layer whose instance override is being checked. */
  overrideKey?: string | undefined;
  /** Fields this version does not know (see `UnknownField`), when the caller asks. */
  unknown?: Set<string> | undefined;
  /** Literal each number token stands for, filled as it is needed. */
  numbers?: Map<string, unknown>;
  /** Token modes named anywhere, each of which a number token may be read in. */
  modes?: string[];
}

const fail = (at: Context, path: string, message: string) =>
  at.report.error('DESIGN_INVALID', path, message, at.nodeId);

const num =
  (min: number = -DESIGN_LIMITS.coordinate, max: number = DESIGN_LIMITS.coordinate): Check =>
  (value, path, at) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
      fail(at, path, `expected a number from ${min} to ${max}`);
  };
const bool: Check = (value, path, at) => {
  if (typeof value !== 'boolean') fail(at, path, 'expected true or false');
};
const text =
  (max: number = DESIGN_LIMITS.stringLength): Check =>
  (value, path, at) => {
    if (typeof value !== 'string' || value.length > max)
      fail(at, path, `expected a string of at most ${max} characters`);
  };
const oneOf =
  (...allowed: string[]): Check =>
  (value, path, at) => {
    if (typeof value !== 'string' || !allowed.includes(value))
      fail(at, path, `expected one of ${allowed.join(', ')}`);
  };
const list =
  (item: Check, max = 1000): Check =>
  (value, path, at) => {
    if (!Array.isArray(value) || value.length > max)
      return fail(at, path, `expected a list of at most ${max} items`);
    for (let i = 0; i < value.length; i += 1) item(value[i], `${path}[${i}]`, at);
  };
/** A field from a newer minor revision: kept, reported and never written by a command. */
function keep(at: Context, path: string, value: unknown): void {
  at.report.warn('DESIGN_UNKNOWN', path, 'unknown field is preserved', at.nodeId);
  if (!at.unknown) return;
  // Node ids may contain dots, so the owner is kept apart from the path inside it.
  let inside = path;
  let prefix = at.nodeId === undefined ? '' : `$.nodes.${at.nodeId}`;
  if (at.overrideKey !== undefined) prefix += `.overrides.${at.overrideKey}`;
  if (inside.startsWith(prefix)) inside = inside.slice(prefix.length);
  const field: UnknownField = [
    at.nodeId ?? null,
    at.overrideKey ?? null,
    inside.replace(/\[\d+\]/g, '[]'),
    JSON.stringify(value),
  ];
  at.unknown.add(JSON.stringify(field));
}

/** Owning node, override key, path inside them and value of a preserved field. */
export type UnknownField = [string | null, string | null, string, string];

/** The literal behind a number token in `mode`; undefined when the chain is broken or loops. */
function numberOf(at: Context, name: string, mode: string | undefined): unknown {
  at.numbers ??= new Map();
  const key = (token: string) => `${mode ?? ''}/${token}`;
  const chain = new Set<string>();
  let current = name;
  let found: unknown;
  while (true) {
    if (at.numbers.has(key(current))) {
      found = at.numbers.get(key(current));
      break;
    }
    const token = Object.hasOwn(at.tokens, current) ? at.tokens[current] : undefined;
    if (!isPlainObject(token) || chain.has(current)) break;
    chain.add(current);
    const value =
      mode !== undefined && isPlainObject(token.modes) && Object.hasOwn(token.modes, mode)
        ? token.modes[mode]
        : token.value;
    if (!isTokenRef(value)) {
      found = value;
      break;
    }
    current = value.token;
  }
  for (const link of chain) at.numbers.set(key(link), found);
  return found;
}

/** An object with these fields; names ending in `?` are optional. */
const object = (shape: Record<string, Check>): Check => {
  const fields = Object.entries(shape).map(([key, check]) => ({
    key: key.replace('?', ''),
    optional: key.endsWith('?'),
    check,
  }));
  const known = new Set(fields.map((f) => f.key));
  return (value, path, at) => {
    if (!isPlainObject(value)) return fail(at, path, 'expected an object');
    for (const { key, optional, check } of fields) {
      if (Object.hasOwn(value, key)) check(value[key], `${path}.${key}`, at);
      else if (!optional) fail(at, `${path}.${key}`, 'is required');
    }
    for (const key of Object.keys(value))
      if (!known.has(key)) keep(at, `${path}.${key}`, value[key]);
  };
};
/** A literal that passes `literal`, or a `{ token }` naming a token of `type`. */
const tokenOr =
  (type: string, literal: Check): Check =>
  (value, path, at) => {
    if (!isTokenRef(value)) return literal(value, path, at);
    if (Object.keys(value).length !== 1) return fail(at, path, 'a token reference is {token} only');
    const token = Object.hasOwn(at.tokens, value.token) ? at.tokens[value.token] : undefined;
    if (!isPlainObject(token))
      at.report.error(
        'DESIGN_MISSING_REF',
        path,
        `no token named "${show(value.token)}"`,
        at.nodeId,
      );
    else if (token.type !== type) fail(at, path, `token "${show(value.token)}" is not a ${type}`);
    else if (type === 'number') {
      // The range of this use applies to what the token stands for, in every mode.
      for (const mode of [undefined, ...(at.modes ?? [])]) {
        const resolved = numberOf(at, value.token, mode);
        if (resolved !== undefined) literal(resolved, path, at);
      }
    }
  };

const colorLiteral: Check = (value, path, at) => {
  if (typeof value !== 'string' || !COLOR.test(value)) fail(at, path, 'expected a hex colour');
};
const fontLiteral: Check = (value, path, at) => {
  if (typeof value !== 'string' || !FONT_FAMILY.test(value))
    fail(at, path, 'expected a font family name');
};
const color = tokenOr('color', colorLiteral);
const nonNegative = tokenOr('number', num(0));
const unit = num(0, 1);
const point = object({ x: num(), y: num() });

const stops = list(object({ at: unit, color }), DESIGN_LIMITS.gradientStops);
const paint: Check = (value, path, at) => {
  const kind = isPlainObject(value) ? value.kind : undefined;
  if (kind === 'solid') object({ kind: text(), color, 'opacity?': unit })(value, path, at);
  else if (kind === 'linear' || kind === 'radial')
    object({ kind: text(), stops, 'from?': point, 'to?': point, 'opacity?': unit })(
      value,
      path,
      at,
    );
  else fail(at, `${path}.kind`, 'expected solid, linear or radial');
};
const stroke = object({
  paint,
  width: nonNegative,
  'align?': oneOf('inside', 'center', 'outside'),
  'dash?': list(num(0), DESIGN_LIMITS.dashes),
  'cap?': oneOf('butt', 'round', 'square'),
  'join?': oneOf('miter', 'round', 'bevel'),
});
const shadow = object({
  x: num(),
  y: num(),
  blur: num(0),
  'spread?': num(),
  color,
  'inset?': bool,
});
const textStyle = object({
  'fontFamily?': tokenOr('font', fontLiteral),
  'fontSize?': tokenOr('number', num(1, 10_000)),
  'fontWeight?': tokenOr('number', num(1, 1000)),
  'italic?': bool,
  'lineHeight?': tokenOr('number', num(0.1, 20)),
  'letterSpacing?': tokenOr('number', num(-1000, 1000)),
  'color?': color,
  'decoration?': oneOf('none', 'underline', 'strikethrough'),
});
/** A UTF-16 offset. */
const offset: Check = (value, path, at) => {
  if (!Number.isSafeInteger(value) || (value as number) < 0) fail(at, path, 'expected an offset');
};
const linkTarget: Check = (value, path, at) => {
  if (!isSafeHref(value))
    at.report.error(
      'DESIGN_UNSAFE',
      path,
      'a link is a relative path, #anchor, or an http, https or mailto URL',
      at.nodeId,
    );
};
const runs = list(
  object({ start: offset, end: offset, textStyle, 'href?': linkTarget }),
  DESIGN_LIMITS.runs,
);
const quad: Check = (value, path, at) => {
  if (Array.isArray(value)) {
    if (value.length !== 4) return fail(at, path, 'expected four numbers');
    list(num(0), 4)(value, path, at);
  } else nonNegative(value, path, at);
};
const locks: Check = (value, path, at) => {
  if (!isPlainObject(value)) return fail(at, path, 'expected an object');
  for (const [key, flag] of Object.entries(value))
    if (!(LOCK_ASPECTS as readonly string[]).includes(key) || flag !== true)
      fail(at, `${path}.${key}`, 'locks are content, style, geometry or motion set to true');
};
const idValue: Check = (value, path, at) => {
  if (!isNodeId(value)) fail(at, path, 'expected a node or asset id');
};
const childList = list(idValue, DESIGN_LIMITS.nodes);
const linkList = list(
  object({
    on: oneOf('click', 'hover'),
    to: idValue,
    'action?': oneOf('navigate', 'overlay', 'back', 'close'),
    'transition?': oneOf('instant', 'dissolve', 'slide-left', 'slide-right'),
    'label?': text(96),
  }),
  32,
);

const BASE: Record<string, Check> = {
  id: idValue,
  type: text(64),
  'name?': text(DESIGN_LIMITS.nameLength),
  x: num(),
  y: num(),
  width: num(0),
  height: num(0),
  'rotation?': num(-360, 360),
  'flipX?': bool,
  'flipY?': bool,
  'opacity?': unit,
  'hidden?': bool,
  'locks?': locks,
  'fills?': list(paint, DESIGN_LIMITS.fills),
  'strokes?': list(stroke, DESIGN_LIMITS.strokes),
  'radius?': quad,
  'shadows?': list(shadow, DESIGN_LIMITS.shadows),
  'constraints?': object({
    'horizontal?': oneOf('left', 'right', 'left-right', 'center', 'scale'),
    'vertical?': oneOf('top', 'bottom', 'top-bottom', 'center', 'scale'),
  }),
  'layoutItem?': object({
    'width?': oneOf('fixed', 'fill', 'hug'),
    'height?': oneOf('fixed', 'fill', 'hug'),
    'minWidth?': num(0),
    'maxWidth?': num(0),
    'minHeight?': num(0),
    'maxHeight?': num(0),
    'absolute?': bool,
  }),
  'motion?': object({
    recipe: text(64),
    'delayMs?': num(0, 60_000),
    'durationMs?': num(0, 60_000),
  }),
  'links?': linkList,
  'part?': text(DESIGN_LIMITS.nameLength),
};

const container = {
  children: childList,
  'layout?': object({
    mode: oneOf('row', 'column'),
    'gap?': nonNegative,
    'padding?': quad,
    'align?': oneOf('start', 'center', 'end', 'stretch'),
    'justify?': oneOf('start', 'center', 'end', 'space-between'),
    'wrap?': bool,
  }),
  'clip?': bool,
};
const pathPoint = object({
  x: num(),
  y: num(),
  'in?': point,
  'out?': point,
  'kind?': oneOf('corner', 'smooth', 'symmetric'),
});

const override = object({
  'text?': text(),
  'textStyle?': textStyle,
  'runs?': runs,
  'asset?': idValue,
  'alt?': text(2000),
  'fills?': list(paint, DESIGN_LIMITS.fills),
  'strokes?': list(stroke, DESIGN_LIMITS.strokes),
  'opacity?': unit,
  'hidden?': bool,
} satisfies Record<`${(typeof OVERRIDE_FIELDS)[number]}?`, Check>);

/** A layer id, or ids joined by `/` through nested instances. */
const layerPath =
  (min: number): Check =>
  (value, path, at) => {
    const segments = typeof value === 'string' ? value.split('/') : [];
    if (
      segments.length < min ||
      segments.length > DESIGN_LIMITS.expandedDepth ||
      !segments.every(isNodeId)
    )
      fail(
        at,
        path,
        min > 1
          ? 'expected a path of layer ids through nested instances'
          : 'expected a layer id or path',
      );
  };

/**
 * Overrides listed by path. A path is listed once among the applied ones; those
 * kept aside may repeat it, so that no held value has to replace another.
 */
const pathOverrides = (min: number, once: boolean): Check => {
  const entries = list(object({ at: layerPath(min), override }), DESIGN_LIMITS.pathOverrides);
  return (value, path, at) => {
    entries(value, path, at);
    if (!once || !Array.isArray(value) || value.length > DESIGN_LIMITS.pathOverrides) return;
    const seen = new Set<unknown>();
    for (const [i, entry] of value.entries()) {
      if (!isPlainObject(entry)) continue;
      if (seen.has(entry.at)) fail(at, `${path}[${i}].at`, 'is listed twice');
      seen.add(entry.at);
    }
  };
};

const word: Check = (value, path, at) => {
  if (typeof value !== 'string' || !/^[\p{L}\p{M}\p{N} _.-]{1,64}$/u.test(value))
    fail(at, path, 'expected letters, digits, spaces, "_", "." or "-"');
};
const variant = object({
  set: idValue,
  values: list(object({ axis: word, value: word }), DESIGN_LIMITS.variantAxes),
});

const NODE_FIELDS: Record<string, Record<string, Check>> = {
  artboard: container,
  frame: container,
  component: { ...container, 'variant?': variant },
  group: { children: childList },
  text: {
    text: text(),
    'textStyle?': textStyle,
    'runs?': runs,
    'align?': oneOf('left', 'center', 'right', 'justify'),
    'verticalAlign?': oneOf('top', 'middle', 'bottom'),
  },
  shape: {
    shape: oneOf('rectangle', 'ellipse', 'line', 'polygon', 'star'),
    'sides?': num(3, 100),
    'ratio?': unit,
  },
  path: {
    subpaths: list(
      object({ closed: bool, points: list(pathPoint, DESIGN_LIMITS.pathPoints) }),
      DESIGN_LIMITS.pathParts,
    ),
    'fillRule?': oneOf('nonzero', 'evenodd'),
  },
  image: {
    asset: idValue,
    'fit?': oneOf('fill', 'contain', 'cover'),
    'crop?': object({ x: unit, y: unit, width: unit, height: unit }),
    'alt?': text(2000),
  },
  instance: {
    component: idValue,
    'overrides?': (value, path, at) => {
      if (!isPlainObject(value)) return fail(at, path, 'expected an object');
      for (const [key, entry] of Object.entries(value))
        override(entry, `${path}.${key}`, { ...at, overrideKey: key });
    },
    'nested?': pathOverrides(2, true),
    'orphaned?': pathOverrides(1, false),
  },
  widget: {
    ref: object({
      kind: oneOf('page-spec', 'doc', 'slides'),
      document: (value, path, at) => {
        if (typeof value !== 'string' || value.length > 200 || !isRelativeName(value))
          fail(at, path, 'expected a relative file name or document id, not a URL or parent path');
      },
      block: text(200),
    }),
    'preview?': idValue,
  },
};

export const KNOWN_TYPES: readonly string[] = Object.keys(NODE_FIELDS);

const NODE_CHECKS = new Map(
  Object.entries(NODE_FIELDS).map(([type, fields]) => [type, object({ ...BASE, ...fields })]),
);
const UNKNOWN_BASE = Object.entries(BASE);

export const isKnownType = (type: string): boolean => NODE_CHECKS.has(type);

/** Fields of a node this version understands. */
export function knownFields(type: string): ReadonlySet<string> {
  return new Set(Object.keys({ ...BASE, ...NODE_FIELDS[type] }).map((k) => k.replace('?', '')));
}
export const isBaseField = (key: string): boolean =>
  // `?` marks an optional field in the table above; it is not part of any field name.
  !key.endsWith('?') && (Object.hasOwn(BASE, key) || Object.hasOwn(BASE, `${key}?`));

/** A relative file name or document id: plain segments only. */
function isRelativeName(value: string): boolean {
  return value
    .split('/')
    .every((part) => part !== '.' && part !== '..' && /^[\p{L}\p{M}\p{N}_.~@-]+$/u.test(part));
}

/** Reject keys that would carry markup, script or a prototype, anywhere in `value`. */
function scanUnsafe(value: unknown, path: string, at: Context): void {
  const bag = new DiagnosticBag();
  scanForbiddenKeys(value, bag);
  for (const found of bag.list())
    at.report.error(
      'DESIGN_UNSAFE',
      `${path}${found.path.slice(1)}`,
      'raw markup, style, script and handler keys are not accepted in a design',
      at.nodeId,
    );
}

function checkRuns(node: Record<string, unknown>, path: string, at: Context): void {
  const value = node.text;
  if (typeof value !== 'string' || !Array.isArray(node.runs)) return;
  let end = 0;
  node.runs.forEach((run: unknown, i) => {
    if (!isPlainObject(run)) return;
    const start = run.start as number;
    const stop = run.end as number;
    const splits = (offset: number) => /[\udc00-\udfff]/.test(value.charAt(offset));
    if (!(start >= end && stop > start && stop <= value.length) || splits(start) || splits(stop))
      fail(at, `${path}.runs[${i}]`, 'runs must be ordered, inside the text and on code points');
    end = stop;
  });
}

const fontWeight: Check = (value, path, at) => {
  if (!isFontWeight(value))
    fail(at, path, 'expected a weight from 1 to 1000, or a [lowest, highest] range of two');
};

const fileMatches = (mime: unknown, bytes: Uint8Array) =>
  typeof mime === 'string' && mime.startsWith('font/')
    ? hasFontSignature(mime, bytes)
    : signatureMatches(mime as string, bytes);

/**
 * Asset digests are expensive, and an asset object never changes in place (a
 * command replaces it), so a verified one is remembered.
 */
const verified = new WeakSet<object>();

function checkAsset(asset: unknown, path: string, at: Context): number {
  object({
    mime: (value, p, c) => {
      if (!ASSET_MIME.has(value as string))
        c.report.error('DESIGN_ASSET', p, `unsupported asset type ${show(value)}`);
    },
    sha256: (value, p, c) => {
      if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value))
        fail(c, p, 'expected a SHA-256 in lowercase hex');
    },
    size: num(0, DESIGN_LIMITS.assetBytes),
    'data?': (value, p, c) => {
      if (typeof value !== 'string') fail(c, p, 'expected base64 text');
    },
    'name?': text(DESIGN_LIMITS.nameLength),
    'family?': fontLiteral,
    'weight?': fontWeight,
    'fontStyle?': oneOf('normal', 'italic'),
  })(asset, path, at);
  if (!isPlainObject(asset)) return 0;
  for (const problem of faceFieldProblems(asset))
    fail(at, `${path}.${problem.field}`, problem.message);
  const size = typeof asset.size === 'number' ? asset.size : 0;
  const data = asset.data;
  if (typeof data !== 'string' || verified.has(asset)) return size;
  // Length first: an oversized payload is refused before it is decoded.
  if (data.length > (DESIGN_LIMITS.assetBytes * 4) / 3 + 4 || base64Bytes(data) !== size) {
    at.report.error('DESIGN_ASSET', `${path}.data`, 'length does not match the declared size');
    return size;
  }
  let bytes: Uint8Array;
  try {
    bytes = decodeBase64(data);
  } catch {
    at.report.error('DESIGN_ASSET', `${path}.data`, 'is not valid base64');
    return size;
  }
  if (sha256Bytes(bytes) !== asset.sha256)
    at.report.error('DESIGN_ASSET', `${path}.sha256`, 'does not match the data');
  else if (!fileMatches(asset.mime, bytes))
    at.report.error('DESIGN_ASSET', `${path}.mime`, 'does not match the file signature');
  else verified.add(asset);
  return size;
}

function checkNode(id: string, node: unknown, at: Context): void {
  const path = `$.nodes.${id}`;
  if (!isNodeId(id)) {
    at.report.error('DESIGN_INVALID', path, 'is not a valid node id');
    return;
  }
  if (!isPlainObject(node)) {
    fail(at, path, 'expected an object');
    return;
  }
  // `locks.style` is a lock aspect, not a style sheet; `locks` itself only takes the closed set.
  const { locks: aspects, ...scanned } = node;
  // An instance's override keys are node ids, so only their values are scanned.
  const overrides = node.type === 'instance' && isPlainObject(node.overrides) && node.overrides;
  const { overrides: entries, ...rest } = scanned;
  scanUnsafe(overrides ? rest : scanned, path, at);
  if (overrides)
    for (const [key, value] of Object.entries(overrides))
      scanUnsafe(value, `${path}.overrides.${key}`, at);
  if (node.id !== id) fail(at, `${path}.id`, 'must equal the key it is stored under');
  const check = NODE_CHECKS.get(node.type as string);
  if (check) {
    check(node, path, at);
    // `children` is the tree itself, so it cannot be kept as a field of a leaf.
    if (
      Object.hasOwn(node, 'children') &&
      !Object.hasOwn(NODE_FIELDS[node.type as string] as object, 'children')
    )
      at.report.error('DESIGN_TREE', `${path}.children`, 'this layer type cannot hold layers', id);
    if (node.type === 'text') checkRuns(node, path, at);
    return;
  }
  // A type from a newer version: the shared fields must still be sound, the rest is kept.
  at.report.warn(
    'DESIGN_UNKNOWN',
    `${path}.type`,
    `unknown node type "${show(node.type)}" is preserved and locked`,
    id,
  );
  for (const [key, field] of UNKNOWN_BASE) {
    const name = key.replace('?', '');
    if (Object.hasOwn(node, name)) field(node[name], `${path}.${name}`, at);
    else if (!key.endsWith('?')) fail(at, `${path}.${name}`, 'is required');
  }
  if (Object.hasOwn(node, 'children')) childList(node.children, `${path}.children`, at);
}

function checkTree(
  doc: { children: unknown; nodes: Record<string, unknown> },
  report: Report,
): void {
  const owner = new Map<string, string>();
  const claim = (ids: unknown, by: string, path: string) => {
    if (!Array.isArray(ids)) return;
    for (const id of ids) {
      if (typeof id !== 'string') continue;
      if (!Object.hasOwn(doc.nodes, id))
        report.error('DESIGN_MISSING_REF', path, `no node with id "${show(id)}"`);
      else if (owner.has(id))
        report.error('DESIGN_TREE', path, `"${show(id)}" already has a parent`, id);
      else owner.set(id, by);
    }
  };
  claim(doc.children, '', '$.children');
  for (const [id, node] of Object.entries(doc.nodes))
    if (isPlainObject(node)) claim(node.children, id, `$.nodes.${id}.children`);

  // Everything must hang from the top level: what does not is an orphan or a parent loop.
  const depth = new Map<string, number>();
  // Entries that are not ids were reported above and are never used as keys.
  const ids = (list: unknown[]) => list.filter((id): id is string => typeof id === 'string');
  const stack: Array<[string, number]> = Array.isArray(doc.children)
    ? ids(doc.children).map((id) => [id, 1])
    : [];
  while (stack.length > 0) {
    const [id, level] = stack.pop() as [string, number];
    const node = Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined;
    if (!isPlainObject(node) || depth.has(id)) continue;
    depth.set(id, level);
    if (level > DESIGN_LIMITS.treeDepth) {
      report.error('DESIGN_BOUNDS', `$.nodes.${id}`, 'the scene tree is too deep', id);
      continue;
    }
    if (node.type === 'artboard' && level > 1)
      report.error('DESIGN_TREE', `$.nodes.${id}`, 'an artboard sits only at the top level', id);
    if (Array.isArray(node.children))
      for (const child of ids(node.children)) stack.push([child, level + 1]);
  }
  for (const id of Object.keys(doc.nodes))
    if (!depth.has(id))
      report.error('DESIGN_TREE', `$.nodes.${id}`, 'is not reachable from the top level', id);
}

/**
 * Layers drawn once instances show their definitions, and how deep they go.
 * Iterative: component chains are not bounded by the depth of the scene tree.
 * Needs an acyclic graph.
 */
function expanded(doc: DesignDocument): { count: number; depth: number } {
  const memo = new Map<string, { count: number; depth: number }>();
  const stack = [...doc.children];
  while (stack.length > 0) {
    const id = stack[stack.length - 1] as string;
    if (memo.has(id)) {
      stack.pop();
      continue;
    }
    const node = doc.nodes[id] as DesignNode;
    // An instance draws what its component does, which is counted once.
    const component = node.type === 'instance' ? (node.component as string) : undefined;
    const children = component === undefined ? childIds(node) : [component];
    let waiting = false;
    for (const child of children)
      if (!memo.has(child)) {
        stack.push(child);
        waiting = true;
      }
    if (waiting) continue;
    if (component !== undefined) {
      memo.set(id, memo.get(component) as { count: number; depth: number });
    } else {
      let count = 1;
      let depth = 1;
      for (const child of children) {
        const found = memo.get(child) as { count: number; depth: number };
        count += found.count;
        depth = Math.max(depth, found.depth + 1);
      }
      memo.set(id, { count, depth });
    }
    stack.pop();
  }
  let count = 0;
  let depth = 0;
  for (const id of doc.children) {
    const found = memo.get(id) as { count: number; depth: number };
    count += found.count;
    depth = Math.max(depth, found.depth);
  }
  return { count, depth };
}

const sha: Check = (value, path, at) => {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value))
    fail(at, path, 'expected a SHA-256 in lowercase hex');
};
const libraryRelease: Check = (value, path, at) => {
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    fail(at, path, 'expected a release number of 1 or more');
};
const libraryLicense = object({
  'spdx?': text(100),
  'name?': text(200),
  'holder?': text(200),
  'url?': linkTarget,
});
const libraryProvenance = object({ 'source?': text(500), 'author?': text(200) });
const libraryNotice = object({
  library: idValue,
  release: libraryRelease,
  'license?': libraryLicense,
  'provenance?': libraryProvenance,
  components: list(idValue, DESIGN_LIMITS.nodes),
});
const placedEntry = object({ id: idValue, x: num(), y: num(), 'index?': num(0) });
const libraryUse = object({
  id: idValue,
  release: libraryRelease,
  sha256: sha,
  'name?': text(DESIGN_LIMITS.nameLength),
  'pinned?': bool,
  'license?': libraryLicense,
  'provenance?': libraryProvenance,
  'previous?': object({
    release: libraryRelease,
    sha256: sha,
    'brought?': list(idValue, DESIGN_LIMITS.assets),
    'added?': list(idValue, DESIGN_LIMITS.tokens),
    'claimed?': list(idValue, DESIGN_LIMITS.tokens),
    'own?': list(idValue, DESIGN_LIMITS.tokens),
    'lost?': list(object({ id: idValue, hash: sha }), DESIGN_LIMITS.assets),
    'restored?': list(
      object({ id: idValue, at: layerPath(1), fields: list(text(40), 32) }),
      DESIGN_LIMITS.nodes,
    ),
    'matched?': list(idValue, DESIGN_LIMITS.nodes),
    'settled?': list(idValue, DESIGN_LIMITS.nodes),
    'dropped?': list(idValue, DESIGN_LIMITS.tokens),
    'replaced?': list(object({ id: idValue, hash: sha }), DESIGN_LIMITS.tokens),
    'unlinked?': list(object({ id: idValue, links: linkList }), DESIGN_LIMITS.nodes),
    'unplaced?': list(placedEntry, DESIGN_LIMITS.nodes),
  }),
  'selection?': list(idValue, DESIGN_LIMITS.nodes),
  components: list(object({ id: idValue, hash: sha }), DESIGN_LIMITS.nodes),
  'locks?': list(object({ id: idValue, locks }), DESIGN_LIMITS.nodes),
  'placed?': list(placedEntry, DESIGN_LIMITS.nodes),
  'clearedMode?': idValue,
  'notices?': list(libraryNotice, DESIGN_LIMITS.libraries),
  tokens: list(object({ name: idValue, hash: sha }), DESIGN_LIMITS.tokens),
  assets: list(object({ id: idValue, hash: sha }), DESIGN_LIMITS.assets),
});

/** Fields of a design itself that this version understands. */
export const ROOT_FIELDS: ReadonlySet<string> = new Set([
  'format',
  'version',
  'id',
  'name',
  'children',
  'nodes',
  'tokens',
  'assets',
  'mode',
  'libraries',
]);

export function validateDesign(
  value: unknown,
  options: { unknown?: Set<string> } = {},
): DesignDiagnostic[] {
  const report = createReport();
  const root: Context = { report, tokens: {}, unknown: options.unknown };
  if (!isPlainObject(value)) {
    report.error('DESIGN_INVALID', '$', 'a design document is an object');
    return report.items;
  }
  // First, so nothing below recurses into a value too deep to walk.
  const size = measureDocument(value);
  if (size.depth > DESIGN_LIMITS.jsonDepth)
    report.error('DESIGN_BOUNDS', '$', 'the design is nested too deeply to be reopened');
  else if (size.length > DESIGN_LIMITS.sourceLength)
    report.error('DESIGN_BOUNDS', '$', 'the design is larger than the file limit once written');
  else if (size.values > DESIGN_LIMITS.values)
    report.error('DESIGN_BOUNDS', '$', 'the design holds too many values to be reopened');
  else if (!size.finite)
    report.error('DESIGN_INVALID', '$', 'a number is too large to be written back');
  if (report.failed) return report.items;
  if (value.format !== DESIGN_FORMAT)
    report.error('DESIGN_INVALID', '$.format', `must be "${DESIGN_FORMAT}"`);
  if (value.version !== DESIGN_VERSION)
    report.error('DESIGN_VERSION', '$.version', `this build reads version ${DESIGN_VERSION}`);
  if (!isNodeId(value.id)) fail(root, '$.id', 'expected a document id');
  if (value.name !== undefined) text(200)(value.name, '$.name', root);
  childList(value.children, '$.children', root);
  const extra = Object.keys(value).filter((key) => !ROOT_FIELDS.has(key));
  for (const key of extra) {
    keep(root, `$.${key}`, value[key]);
    scanUnsafe({ [key]: value[key] }, '$', root);
  }
  if (value.mode !== undefined) idValue(value.mode, '$.mode', root);
  if (value.libraries !== undefined) {
    scanUnsafe({ libraries: value.libraries }, '$', root);
    list(libraryUse, DESIGN_LIMITS.libraries)(value.libraries, '$.libraries', root);
    const ids = Array.isArray(value.libraries)
      ? value.libraries.map((entry) => (isPlainObject(entry) ? entry.id : undefined))
      : [];
    if (new Set(ids).size !== ids.length) fail(root, '$.libraries', 'lists a library twice');
  }
  if (!isPlainObject(value.nodes)) {
    report.error('DESIGN_INVALID', '$.nodes', 'expected an object keyed by node id');
    return report.items;
  }
  const nodes = value.nodes;
  if (Object.keys(nodes).length > DESIGN_LIMITS.nodes) {
    report.error('DESIGN_BOUNDS', '$.nodes', `more than ${DESIGN_LIMITS.nodes} nodes`);
    return report.items;
  }

  // Only an absent section means "none": `null` would be written back and break readers.
  const tokens = value.tokens === undefined ? {} : value.tokens;
  const assets = value.assets === undefined ? {} : value.assets;
  if (!isPlainObject(tokens) || !isPlainObject(assets)) {
    report.error('DESIGN_INVALID', '$', 'tokens and assets are objects');
    return report.items;
  }
  root.tokens = tokens;
  root.numbers = new Map();
  if (Object.keys(tokens).length > DESIGN_LIMITS.tokens) {
    report.error('DESIGN_BOUNDS', '$.tokens', `more than ${DESIGN_LIMITS.tokens} tokens`);
    return report.items;
  }
  const modes = new Set<string>();
  for (const token of Object.values(tokens))
    if (isPlainObject(token) && isPlainObject(token.modes))
      for (const mode of Object.keys(token.modes)) modes.add(mode);
  if (modes.size > DESIGN_LIMITS.modes) {
    report.error('DESIGN_BOUNDS', '$.tokens', `more than ${DESIGN_LIMITS.modes} modes`);
    return report.items;
  }
  root.modes = [...modes].sort();
  for (const [name, token] of Object.entries(tokens)) {
    const path = `$.tokens.${name}`;
    if (!isNodeId(name)) fail(root, path, 'is not a valid token name');
    scanUnsafe(token, path, root);
    const type = isPlainObject(token) ? token.type : undefined;
    const literal = type === 'color' ? colorLiteral : type === 'font' ? fontLiteral : num();
    if (type !== 'color' && type !== 'number' && type !== 'font')
      fail(root, `${path}.type`, 'expected color, number or font');
    else {
      const held = tokenOr(type, literal);
      object({
        type: text(),
        value: held,
        'modes?': (map, at, context) => {
          if (!isPlainObject(map)) return fail(context, at, 'expected an object');
          for (const [mode, entry] of Object.entries(map)) {
            if (!isNodeId(mode)) fail(context, `${at}.${mode}`, 'is not a valid mode name');
            held(entry, `${at}.${mode}`, context);
          }
        },
      })(token, path, root);
    }
  }

  if (Object.keys(assets).length > DESIGN_LIMITS.assets)
    report.error('DESIGN_BOUNDS', '$.assets', `more than ${DESIGN_LIMITS.assets} assets`);
  else {
    let total = 0;
    for (const [id, asset] of Object.entries(assets)) {
      if (!isNodeId(id)) fail(root, `$.assets.${id}`, 'is not a valid asset id');
      scanUnsafe(asset, `$.assets.${id}`, root);
      total += checkAsset(asset, `$.assets.${id}`, root);
      if (total > DESIGN_LIMITS.totalAssetBytes) {
        report.error('DESIGN_BOUNDS', '$.assets', 'assets exceed the total size limit');
        break;
      }
    }
  }

  for (const [id, node] of Object.entries(nodes)) checkNode(id, node, { ...root, nodeId: id });
  checkTree({ children: value.children, nodes }, report);
  if (report.failed) return report.items;

  // References are checked once the shape is known to be sound.
  const doc = value as unknown as DesignDocument;
  const has = (map: Record<string, unknown>, key: unknown) =>
    typeof key === 'string' && Object.hasOwn(map, key);
  const missing = (path: string, what: string, id: string) =>
    report.error('DESIGN_MISSING_REF', path, what, id);
  const image = (path: string, asset: unknown, id: string) => {
    if (!has(assets, asset)) missing(path, `no asset "${show(asset)}"`, id);
    else if (!String((assets[asset as string] as { mime: string }).mime).startsWith('image/'))
      report.error('DESIGN_INVALID', path, 'expected an image asset', id);
  };
  for (const id of duplicateFaces(doc.assets ?? {}))
    report.error(
      'DESIGN_ASSET',
      `$.assets.${id}`,
      'another asset already provides this family, style and weight',
    );
  // Lists each component once, and only when an instance overrides something.
  const layerAt = createPathResolver(doc);
  for (const [id, node] of Object.entries(doc.nodes)) {
    const path = `$.nodes.${id}`;
    for (const link of node.links ?? [])
      if (!has(doc.nodes, link.to)) missing(`${path}.links`, `no node "${show(link.to)}"`, id);
    if (node.type === 'image') image(`${path}.asset`, node.asset, id);
    if (node.type === 'widget' && node.preview !== undefined)
      image(`${path}.preview`, node.preview, id);
    if (node.type === 'instance') {
      const target = node.component as string;
      if (!has(doc.nodes, target) || doc.nodes[target]?.type !== 'component') {
        missing(`${path}.component`, `no component "${show(target)}"`, id);
        continue;
      }
      const overrides = [
        ...Object.entries((node.overrides ?? {}) as Record<string, Override>).map(
          ([key, override]) => [key, override, `${path}.overrides.${key}`] as const,
        ),
        ...((node.nested ?? []) as PathOverride[]).map(
          (entry, i) => [entry.at, entry.override, `${path}.nested[${i}]`] as const,
        ),
      ];
      for (const [key, override, at] of overrides) {
        const source = layerAt(target, key);
        if (!source) {
          missing(at, `"${show(key)}" is not inside component "${show(target)}"`, id);
          continue;
        }
        if (override.asset !== undefined) image(`${at}.asset`, override.asset, id);
        if (source.type === 'text' && (override.text !== undefined || override.runs)) {
          const merged = {
            text: override.text ?? source.text,
            // Inherited runs index the definition's text, so new text drops them.
            runs: override.runs ?? (override.text === undefined ? source.runs : undefined),
          };
          checkRuns(merged, at, { ...root, nodeId: id });
        }
      }
    }
  }
  const cycles = findCycles(dependencyGraph(doc));
  for (const cycle of cycles)
    report.error(
      'DESIGN_CYCLE',
      '$',
      `dependency cycle: ${[...cycle, cycle[0]].slice(0, 8).join(' -> ')}`,
    );
  if (cycles.length === 0 && !report.failed) {
    const drawn = expanded(doc);
    if (drawn.count > DESIGN_LIMITS.expandedNodes)
      report.error('DESIGN_BOUNDS', '$.nodes', 'instances expand to too many layers');
    else if (drawn.depth > DESIGN_LIMITS.expandedDepth)
      report.error('DESIGN_BOUNDS', '$.nodes', 'components are nested too deeply');
  }
  return report.items;
}
