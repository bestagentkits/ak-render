/**
 * Motion Studio proposal as an RFC 6902 JSON Patch.
 *
 * The unified diff is what Accept writes to the file. The patch is the same
 * edit in the form an agent sends to `patch` (CLI, library or MCP): block
 * edits address the block as `/blocks/@<id>/motion` when the author gave it an
 * id, token edits address one token under `/theme/tokens`. `/theme` and
 * `/theme/tokens` are only ever added empty and removed once empty, so no op
 * writes a whole theme or token map. `assertStudioPatchOps` checks every path
 * and value before a patch leaves the studio: a motion value is a known recipe
 * id, a token value a plain string, never HTML, CSS or script. Every patch is
 * also checked by applying it with `patch()` and comparing the result with the
 * spec Accept would write.
 */

import { canonicalStringify, isPlainObject, type JsonValue } from '../../json.js';
import { parseSpec } from '../../spec/parse.js';
import { type JsonPatchOperation, patch, specHash } from '../../spec/patch.js';
import { DIAGRAM_MOTION_RECIPES } from '../diagram-motion.js';
import { getMotionRecipe } from '../recipes.js';
import type { StudioProposal, StudioToken } from './studio-model.js';

export interface StudioPatch {
  /** Hash of the source spec; pass it as `baseHash` so a moved spec refuses the patch. */
  baseHash: string;
  ops: JsonPatchOperation[];
  /** True when `patch()` applied `ops` and produced exactly the proposed spec. */
  verified: boolean;
}

/** Where one block sits in the authored spec, and whether it has an author id. */
export interface StudioPatchBlock {
  id: string;
  /** Pointer segments of the block, from its IR path. */
  keys: (string | number)[];
}

/** Block motion paths: by author id, or by position (nested blocks included). */
const MOTION_PATHS = [
  /^\/blocks\/@[^/]+\/motion$/u,
  /^\/blocks\/\d+(?:\/[A-Za-z_$][\w$-]*\/\d+)*\/motion$/u,
];
/** The motion tokens the studio tunes; kept literal so the guard needs no model import. */
const TOKEN_PATH = /^\/theme\/tokens\/(motion-(?:duration|easing|policy))$/u;
/** A token value: a length, keyword or easing function, never markup or a declaration. */
const TOKEN_VALUE = /^[A-Za-z0-9.,()%\s-]{1,64}$/u;

function isMotionRecipe(id: unknown): boolean {
  return (
    typeof id === 'string' &&
    ((DIAGRAM_MOTION_RECIPES as readonly string[]).includes(id) ||
      getMotionRecipe(id) !== undefined)
  );
}

/** A block motion value: a recipe id, or `{ preset: <recipe id> }`. */
function isMotionValue(value: unknown): boolean {
  if (isMotionRecipe(value)) return true;
  return (
    isPlainObject(value as JsonValue) &&
    Object.keys(value as object).length === 1 &&
    isMotionRecipe((value as Record<string, unknown>).preset)
  );
}

function isEmptyObject(value: unknown): boolean {
  return isPlainObject(value as JsonValue) && Object.keys(value as object).length === 0;
}

function refuse(op: JsonPatchOperation, why: string): never {
  throw new Error(`a studio patch may not write ${op.op} ${op.path}: ${why}`);
}

/**
 * Throws unless every op only edits block motion or a motion token. `spec` is
 * the source the ops apply to: `/theme` and `/theme/tokens` may be added only
 * empty where they are missing, and removed only once the ops emptied them,
 * so no op can write or drop a whole theme or token map.
 */
export function assertStudioPatchOps(spec: JsonValue, ops: readonly JsonPatchOperation[]): void {
  const root = isPlainObject(spec) ? (spec as Record<string, JsonValue>) : {};
  const sourceTheme = root.theme;
  let theme: Set<string> | undefined = isPlainObject(sourceTheme)
    ? new Set(Object.keys(sourceTheme as object))
    : undefined;
  const sourceTokens = isPlainObject(sourceTheme)
    ? (sourceTheme as Record<string, JsonValue>).tokens
    : undefined;
  let tokens: Set<string> | undefined = isPlainObject(sourceTokens)
    ? new Set(Object.keys(sourceTokens as object))
    : undefined;

  for (const op of ops) {
    const value = 'value' in op ? (op as { value: unknown }).value : undefined;
    if (MOTION_PATHS.some((pattern) => pattern.test(op.path))) {
      if (op.op === 'remove') continue;
      if ((op.op === 'add' || op.op === 'replace') && isMotionValue(value)) continue;
      refuse(op, 'a block motion must be a known motion recipe id');
    }
    const token = TOKEN_PATH.exec(op.path)?.[1];
    if (token !== undefined) {
      if (tokens === undefined) refuse(op, 'the token map does not exist');
      if (op.op === 'remove') {
        tokens.delete(token);
        continue;
      }
      if ((op.op === 'add' || op.op === 'replace') && typeof value === 'string') {
        if (!TOKEN_VALUE.test(value)) refuse(op, 'a token value must be a plain length or keyword');
        tokens.add(token);
        continue;
      }
      refuse(op, 'a motion token must be a string');
    }
    if (op.path === '/theme') {
      if (op.op === 'add' && theme === undefined && isEmptyObject(value)) {
        theme = new Set();
        continue;
      }
      if (op.op === 'remove' && theme !== undefined && theme.size === 0) {
        theme = undefined;
        continue;
      }
      refuse(op, 'the theme is only added empty or removed once empty');
    }
    if (op.path === '/theme/tokens') {
      if (op.op === 'add' && theme !== undefined && tokens === undefined && isEmptyObject(value)) {
        tokens = new Set();
        theme.add('tokens');
        continue;
      }
      if (op.op === 'remove' && theme !== undefined && tokens !== undefined && tokens.size === 0) {
        tokens = undefined;
        theme.delete('tokens');
        continue;
      }
      refuse(op, 'the token map is only added empty or removed once empty');
    }
    refuse(op, 'the studio only edits block motion and motion tokens');
  }
}

function escapeSegment(segment: string | number): string {
  return String(segment).replace(/~/gu, '~0').replace(/\//gu, '~1');
}

function pointer(keys: readonly (string | number)[]): string {
  return keys.map((key) => `/${escapeSegment(key)}`).join('');
}

function read(spec: JsonValue, keys: readonly (string | number)[]): JsonValue | undefined {
  let node: JsonValue | undefined = spec;
  for (const key of keys) {
    if (Array.isArray(node) && typeof key === 'number') node = node[key];
    else if (isPlainObject(node)) node = (node as Record<string, JsonValue>)[String(key)];
    else return undefined;
  }
  return node;
}

/** The smallest add, replace and remove ops that turn `before` into `after` at `at`. */
function diff(
  at: string,
  before: JsonValue | undefined,
  after: JsonValue | undefined,
  ops: JsonPatchOperation[],
): void {
  if (before === undefined && after === undefined) return;
  if (after === undefined) {
    ops.push({ op: 'remove', path: at });
    return;
  }
  if (before === undefined) {
    ops.push({ op: 'add', path: at, value: after });
    return;
  }
  if (canonicalStringify(before) === canonicalStringify(after)) return;
  if (isPlainObject(before) && isPlainObject(after)) {
    const b = before as Record<string, JsonValue>;
    const a = after as Record<string, JsonValue>;
    for (const key of Object.keys(b))
      if (!(key in a)) diff(`${at}/${escapeSegment(key)}`, b[key], undefined, ops);
    for (const key of Object.keys(a)) diff(`${at}/${escapeSegment(key)}`, b[key], a[key], ops);
    return;
  }
  ops.push({ op: 'replace', path: at, value: after });
}

/**
 * Token ops one token at a time, as Accept leaves the theme: a missing theme or
 * token map is added empty first, and one the edit empties is removed after.
 * Returns false when the theme or token map is not an object, which no
 * token-level op can edit.
 */
function tokenOps(
  theme: JsonValue | undefined,
  tokens: Partial<Record<StudioToken, string | null>>,
  ops: JsonPatchOperation[],
): boolean {
  if (theme !== undefined && !isPlainObject(theme)) return false;
  const themeMap = (theme ?? {}) as Record<string, JsonValue>;
  const current = themeMap.tokens;
  if (current !== undefined && !isPlainObject(current)) return false;
  const map = { ...((current ?? {}) as Record<string, JsonValue>) };
  const edits = Object.entries(tokens).filter(([token, value]) =>
    value === null || value === undefined ? token in map : map[token] !== value,
  );
  if (edits.length === 0) return true;
  if (theme === undefined) ops.push({ op: 'add', path: '/theme', value: {} });
  if (current === undefined) ops.push({ op: 'add', path: '/theme/tokens', value: {} });
  for (const [token, value] of edits) {
    const at = `/theme/tokens/${escapeSegment(token)}`;
    if (value === null || value === undefined) {
      ops.push({ op: 'remove', path: at });
      delete map[token];
    } else {
      ops.push({ op: token in map ? 'replace' : 'add', path: at, value });
      map[token] = value;
    }
  }
  if (Object.keys(map).length === 0) {
    ops.push({ op: 'remove', path: '/theme/tokens' });
    const rest = Object.keys(themeMap).filter((key) => key !== 'tokens');
    if (rest.length === 0) ops.push({ op: 'remove', path: '/theme' });
  }
  return true;
}

/**
 * The JSON Patch for `proposal` against `sourceText`. `blocks` maps each block
 * id the proposal names to its place in the authored spec. `proposedText` is
 * the text Accept would write; the patch is verified against it.
 */
export function studioPatch(
  sourceText: string,
  proposedText: string,
  proposal: StudioProposal,
  blocks: ReadonlyMap<string, StudioPatchBlock>,
): StudioPatch {
  const spec = JSON.parse(JSON.stringify(parseSpec(sourceText))) as JsonValue;
  const baseHash = specHash(spec);
  const ops: JsonPatchOperation[] = [];

  for (const [id, recipe] of Object.entries(proposal.blocks ?? {})) {
    const place = blocks.get(id);
    if (place === undefined) continue;
    const block = read(spec, place.keys);
    if (!isPlainObject(block)) continue;
    // An author id addresses the block wherever it moves; a derived id does not exist in the spec.
    const at =
      place.keys[0] === 'blocks' && block.id === id
        ? `/blocks/@${escapeSegment(id)}/motion`
        : `${pointer(place.keys)}/motion`;
    diff(at, block.motion as JsonValue | undefined, recipe ?? undefined, ops);
  }

  const tokens = proposal.tokens ?? {};
  let expressible = true;
  if (Object.keys(tokens).length > 0 && isPlainObject(spec)) {
    expressible = tokenOps((spec as Record<string, JsonValue>).theme, tokens, ops);
  }

  assertStudioPatchOps(spec, ops);

  let verified = false;
  if (!expressible) return { baseHash, ops, verified };
  try {
    const expected = canonicalStringify(
      JSON.parse(JSON.stringify(parseSpec(proposedText))) as JsonValue,
    );
    const result = patch(sourceText, ops, { baseHash });
    verified = result.applied && canonicalStringify(result.spec) === expected;
  } catch {
    verified = false;
  }
  return { baseHash, ops, verified };
}
