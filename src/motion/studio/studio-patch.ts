/**
 * Motion Studio proposal as an RFC 6902 JSON Patch.
 *
 * The unified diff is what Accept writes to the file. The patch is the same
 * edit in the form an agent sends to `patch` (CLI, library or MCP): block
 * edits address the block as `/blocks/@<id>/motion` when the author gave it an
 * id, token edits sit under `/theme/tokens`. It touches nothing else, so it
 * can only carry a recipe id or a motion token value, never HTML, CSS or
 * script. Every patch is checked by applying it with `patch()` and comparing
 * the result with the spec Accept would write.
 */

import { canonicalStringify, isPlainObject, type JsonValue } from '../../json.js';
import { parseSpec } from '../../spec/parse.js';
import { type JsonPatchOperation, patch, specHash } from '../../spec/patch.js';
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

/** The only paths a studio patch may write. */
const ALLOWED = [
  /^\/blocks\/@[^/]+\/motion$/u,
  /^\/blocks\/\d+(?:\/[A-Za-z_$][\w$-]*\/\d+)*\/motion$/u,
  /^\/theme$/u,
  /^\/theme\/tokens$/u,
  /^\/theme\/tokens\/motion-(?:duration|easing|policy)$/u,
];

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

/** The theme as Accept leaves it: tokens applied, an emptied tokens map or theme dropped. */
function proposedTheme(
  theme: JsonValue | undefined,
  tokens: Partial<Record<StudioToken, string | null>>,
): JsonValue | undefined {
  const next: Record<string, JsonValue> = isPlainObject(theme)
    ? (structuredClone(theme) as Record<string, JsonValue>)
    : {};
  const current = next.tokens;
  const map: Record<string, JsonValue> = isPlainObject(current)
    ? (current as Record<string, JsonValue>)
    : {};
  for (const [token, value] of Object.entries(tokens)) {
    if (value === null || value === undefined) delete map[token];
    else map[token] = value;
  }
  if (Object.keys(map).length > 0) next.tokens = map;
  else delete next.tokens;
  return Object.keys(next).length > 0 ? next : undefined;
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
  if (Object.keys(tokens).length > 0 && isPlainObject(spec)) {
    const theme = (spec as Record<string, JsonValue>).theme;
    diff('/theme', theme, proposedTheme(theme, tokens), ops);
  }

  for (const op of ops) {
    if (!ALLOWED.some((pattern) => pattern.test(op.path))) {
      throw new Error(`a studio patch may not write ${op.path}`);
    }
  }

  let verified = false;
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
