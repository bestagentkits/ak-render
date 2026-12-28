/**
 * Block-level differences between two revisions of a document.
 *
 * `changedBlocks` names the top-level blocks one revision touched (by author
 * `id`, or `#<index>` without one), the same keys live events use, so a
 * conflict answer can tell a caller which blocks moved under it.
 *
 * `documentDiff` returns an RFC 6902 JSON Patch that turns one spec into the
 * other, addressing blocks by `/blocks/@<id>` wherever every top-level block
 * has a unique id. It is verified by applying it with the same `patch()` a
 * write uses; when the block-level form would not reproduce the target exactly
 * it falls back to replacing the `blocks` list. It carries ids, paths and
 * values, never HTML.
 *
 * No Node-only import: the Worker bundles this module.
 */

import { isCanvas, canvasChanges } from './document-canvas.js';
import { deckOutline } from '../../../src/deck/outline.js';
import { diffByKind, isDeckSpec } from '../../../src/document/document-kind.js';
import { outlineOf } from '../../../src/live/live-outline.js';
import { canonicalStringify, isPlainObject, type JsonValue } from '../../../src/json.js';
import { type JsonPatchOperation, patch } from '../../../src/spec/patch.js';

function frameOf(spec: JsonValue): Record<string, JsonValue> {
  if (!isPlainObject(spec)) return {};
  const { blocks: _blocks, ...frame } = spec as Record<string, JsonValue>;
  return frame;
}

const same = (left: JsonValue | undefined, right: JsonValue | undefined): boolean =>
  left === undefined || right === undefined
    ? left === right
    : canonicalStringify(left) === canonicalStringify(right);

/** Top-level block keys `after` changed against `before`, and whether the frame changed. */
export function changedBlocks(
  before: JsonValue | undefined,
  after: JsonValue,
): { changedBlocks: string[]; changedFrame: boolean } {
  if (isCanvas(after)) return canvasChanges(isCanvas(before) ? before : undefined, after);
  if (isDeckSpec(after)) {
    if (before === undefined) return { changedBlocks: deckOutline(after).map(node => node.key), changedFrame: true };
    const diff = diffByKind(before, after);
    return { changedBlocks: diff.blocks.map(node => node.id), changedFrame: diff.document.length > 0 };
  }
  const previous = before === undefined ? [] : outlineOf(before);
  const next = outlineOf(after);
  const old = new Map(previous.map((block) => [block.key, block.hash]));
  const keys = new Set<string>();
  for (const block of next) if (old.get(block.key) !== block.hash) keys.add(block.key);
  const nextKeys = new Set(next.map((block) => block.key));
  for (const block of previous) if (!nextKeys.has(block.key)) keys.add(block.key);
  const frameBefore = before === undefined ? undefined : frameOf(before);
  return {
    changedBlocks: [...keys],
    changedFrame: frameBefore === undefined || !same(frameBefore, frameOf(after)),
  };
}

const pointerKey = (key: string): string => key.replace(/~/gu, '~0').replace(/\//gu, '~1');

function blockIds(spec: JsonValue): string[] | undefined {
  if (!isPlainObject(spec) || !Array.isArray(spec.blocks)) return undefined;
  const ids: string[] = [];
  for (const block of spec.blocks) {
    if (!isPlainObject(block) || typeof block.id !== 'string' || block.id === '') return undefined;
    ids.push(block.id);
  }
  return new Set(ids).size === ids.length ? ids : undefined;
}

function frameOps(from: JsonValue, to: JsonValue): JsonPatchOperation[] {
  const before = frameOf(from);
  const after = frameOf(to);
  const ops: JsonPatchOperation[] = [];
  for (const key of Object.keys(before).sort()) {
    if (!(key in after)) ops.push({ op: 'remove', path: `/${pointerKey(key)}` });
  }
  for (const key of Object.keys(after).sort()) {
    const value = after[key] as JsonValue;
    if (!(key in before)) ops.push({ op: 'add', path: `/${pointerKey(key)}`, value });
    else if (!same(before[key], value)) ops.push({ op: 'replace', path: `/${pointerKey(key)}`, value });
  }
  return ops;
}

/** Block ops by id: removals, then each target position in order (move, replace, add). */
function blockOps(from: JsonValue, to: JsonValue): JsonPatchOperation[] | undefined {
  const fromIds = blockIds(from);
  const toIds = blockIds(to);
  if (fromIds === undefined || toIds === undefined) return undefined;
  const fromBlocks = new Map(
    ((from as { blocks: JsonValue[] }).blocks).map((block) => [(block as { id: string }).id, block]),
  );
  const target = (to as { blocks: JsonValue[] }).blocks;
  const ops: JsonPatchOperation[] = [];
  const working = fromIds.filter((id) => {
    if (toIds.includes(id)) return true;
    ops.push({ op: 'remove', path: `/blocks/@${id}` });
    return false;
  });
  target.forEach((block, index) => {
    const id = (block as { id: string }).id;
    const at = working.indexOf(id);
    if (at < 0) {
      ops.push({ op: 'add', path: `/blocks/${index}`, value: block });
      working.splice(index, 0, id);
      return;
    }
    if (at !== index) {
      ops.push({ op: 'move', from: `/blocks/@${id}`, path: `/blocks/${index}` });
      working.splice(at, 1);
      working.splice(index, 0, id);
    }
    if (!same(fromBlocks.get(id), block)) ops.push({ op: 'replace', path: `/blocks/@${id}`, value: block });
  });
  return ops;
}

/** A JSON Patch from `from` to `to`, verified by applying it. */
export function documentDiff(from: JsonValue, to: JsonValue): JsonPatchOperation[] {
  if (same(from, to)) return [];
  if (isCanvas(to)) return [{op:'replace',path:'',value:to}];
  const frame = frameOps(from, to);
  const blocks = blockOps(from, to);
  if (blocks !== undefined) {
    const ops = [...frame, ...blocks];
    const applied = patch(from, ops);
    if (applied.applied && same(applied.spec, to)) return ops;
  }
  const fromBlocks = isPlainObject(from) ? from.blocks : undefined;
  const toBlocks = isPlainObject(to) ? (to.blocks as JsonValue | undefined) : undefined;
  const ops: JsonPatchOperation[] = [...frame];
  if (toBlocks === undefined) {
    if (fromBlocks !== undefined) ops.push({ op: 'remove', path: '/blocks' });
  } else if (!same(fromBlocks as JsonValue | undefined, toBlocks)) {
    ops.push({ op: fromBlocks === undefined ? 'add' : 'replace', path: '/blocks', value: toBlocks });
  }
  const applied = patch(from, ops);
  return applied.applied && same(applied.spec, to) ? ops : [{ op: 'replace', path: '', value: to }];
}
