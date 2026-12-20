/**
 * The editor projection of a Page Spec.
 *
 * An editor never owns the document: it edits a projection, and writing back
 * starts from the original spec. Each block the editor understands becomes a
 * `ProjectedBlock` holding only the fields the editor may change; every other
 * field of the block is kept as written. A block the editor does not
 * understand (a chart, tabs, a widget with bindings) becomes a `locked` entry
 * that names its whole subtree by id, and writing back copies that subtree
 * from the original spec byte for byte. The projection is library-neutral:
 * the HTML editor, a local studio and a cloud editor share it.
 *
 * Structural edits need ids that do not move, so `projectSpec` writes every
 * derived id into the spec first (`materializeIds`), and the projection is
 * of that materialized spec. Writing back refuses, never drops: an unknown
 * locked id, a duplicated id or an invalid result comes back as diagnostics
 * with paths, and the caller keeps the spec it had.
 */

import type { Diagnostic } from '../diagnostics.js';
import { isInlineSpans } from '../inline-text.js';
import { isPlainObject, type JsonValue } from '../json.js';
import { NODE_ID_PATTERN } from '../registry/prop-schema.js';
import { brokenReferences, materializeIds } from '../spec/block-identity.js';
import { specHash } from '../spec/patch.js';
import { validate } from '../spec/validate.js';
import { proseValue, spansOf } from './inline-spans.js';

export type ProjectedKind =
  | 'hero'
  | 'heading'
  | 'paragraph'
  | 'quote'
  | 'callout'
  | 'divider'
  | 'list'
  | 'checklist'
  | 'code'
  | 'table'
  | 'section'
  | 'locked';

export interface ProjectedBlock {
  /** The block's stable id. */
  id: string;
  /** The Page Spec block type. */
  type: string;
  kind: ProjectedKind;
  /**
   * The editable fields the block carries. Prose fields keep the spec's own
   * value (a string or typed spans); `spansOf` reads either as spans. Empty
   * for a locked block.
   */
  fields: Record<string, JsonValue>;
  /** A section's child blocks. */
  children?: ProjectedBlock[];
}

interface Projectable {
  kind: Exclude<ProjectedKind, 'locked'>;
  /** Fields the editor may change. */
  fields: readonly string[];
  /** Fields that hold prose (a string or typed spans). */
  prose?: readonly string[];
  /** Item keys the editor understands; an item with any other key locks the block. */
  itemKeys?: readonly string[];
}

/**
 * Block types the projection understands. A type outside this table, or a
 * block whose items carry keys the editor would not keep, is locked.
 */
export const PROJECTABLE: Readonly<Record<string, Projectable>> = {
  hero: { kind: 'hero', fields: ['title', 'description'], prose: ['description'] },
  heading: { kind: 'heading', fields: ['level', 'text'] },
  text: { kind: 'paragraph', fields: ['text'], prose: ['text'] },
  'rich-text': { kind: 'paragraph', fields: ['text'], prose: ['text'] },
  quote: { kind: 'quote', fields: ['text', 'cite'], prose: ['text'] },
  callout: { kind: 'callout', fields: ['tone', 'title', 'text'], prose: ['text'] },
  divider: { kind: 'divider', fields: ['label'] },
  list: { kind: 'list', fields: ['title', 'items'], itemKeys: ['text'] },
  checklist: { kind: 'checklist', fields: ['title', 'items'], itemKeys: ['text', 'done'] },
  code: { kind: 'code', fields: ['language', 'title', 'text'] },
  table: { kind: 'table', fields: ['title', 'columns', 'rows'] },
  section: { kind: 'section', fields: ['title'] },
};

/** List item fields that hold prose. */
const PROSE_ITEM_FIELDS: Readonly<Record<string, readonly string[]>> = { list: ['text'] };

export interface ProjectionResult {
  ok: boolean;
  /** The spec with every block id materialized; the projection is of this spec. */
  spec: JsonValue;
  /** Hash of `spec`, the base for the next save. */
  hash: string;
  blocks: ProjectedBlock[];
  diagnostics: Diagnostic[];
}

/** Project a spec for an editor. The spec must validate. */
export function projectSpec(input: unknown): ProjectionResult {
  const materialized = materializeIds(input);
  if (!materialized.ok) {
    return {
      ok: false,
      spec: materialized.spec,
      hash: '',
      blocks: [],
      diagnostics: materialized.diagnostics,
    };
  }
  const spec = materialized.spec;
  const diagnostics = validate(spec).diagnostics.filter((entry) => entry.severity === 'error');
  if (diagnostics.length > 0) return { ok: false, spec, hash: '', blocks: [], diagnostics };
  const blocks = isPlainObject(spec) && Array.isArray(spec.blocks) ? spec.blocks : [];
  return {
    ok: true,
    spec,
    hash: materialized.hash,
    blocks: blocks
      .filter(isPlainObject)
      .map((block) => projectBlock(block as Record<string, JsonValue>)),
    diagnostics: [],
  };
}

/** Whether the editor can change this block, or must keep it locked. */
export function projectableOf(block: Record<string, JsonValue>): Projectable | undefined {
  const entry = typeof block.type === 'string' ? PROJECTABLE[block.type] : undefined;
  if (entry === undefined) return undefined;
  if (entry.itemKeys !== undefined && Array.isArray(block.items)) {
    const keys = entry.itemKeys;
    const plain = block.items.every(
      (item) => isPlainObject(item) && Object.keys(item).every((key) => keys.includes(key)),
    );
    if (!plain) return undefined;
  }
  if (entry.kind === 'section' && !Array.isArray(block.blocks)) return undefined;
  return entry;
}

function projectBlock(block: Record<string, JsonValue>): ProjectedBlock {
  const id = block.id as string;
  const type = block.type as string;
  const entry = projectableOf(block);
  if (entry === undefined) return { id, type, kind: 'locked', fields: {} };
  const fields: Record<string, JsonValue> = {};
  for (const field of entry.fields) {
    if (block[field] !== undefined) fields[field] = structuredClone(block[field]) as JsonValue;
  }
  const projected: ProjectedBlock = { id, type, kind: entry.kind, fields };
  if (entry.kind === 'section') {
    projected.children = (block.blocks as JsonValue[])
      .filter(isPlainObject)
      .map((child) => projectBlock(child as Record<string, JsonValue>));
  }
  return projected;
}

export interface ApplyProjectionResult {
  /** The result validates with no error. When false, `spec` is the base spec. */
  ok: boolean;
  spec: JsonValue;
  hash: string;
  diagnostics: Diagnostic[];
}

/**
 * Write an edited projection back over `base` (the materialized spec it was
 * projected from). Block order and membership come from the projection;
 * each block's content comes from the original block with only its editable
 * fields replaced, so a field the editor never sees survives every edit. A
 * block whose fields all read the same as before is the original object,
 * byte for byte. A new block (an id the base does not have) is built from its
 * type and fields alone.
 */
export function applyProjection(
  base: JsonValue,
  blocks: readonly ProjectedBlock[],
): ApplyProjectionResult {
  const originals = new Map<string, Record<string, JsonValue>>();
  collectOriginals(base, originals);
  const seen = new Set<string>();
  const diagnostics: Diagnostic[] = [];
  const build = (entries: readonly ProjectedBlock[], path: string): JsonValue[] =>
    entries.map((entry, index) => {
      const at = `${path}[${index}]`;
      if (typeof entry.id !== 'string' || !NODE_ID_PATTERN.test(entry.id)) {
        diagnostics.push(refusal('a block id must match ^[a-z0-9][a-z0-9-]{0,63}$', `${at}.id`));
        return {};
      }
      if (seen.has(entry.id)) {
        diagnostics.push(
          refusal(`block id "${entry.id}" appears twice; a copy needs a fresh id`, `${at}.id`),
        );
        return {};
      }
      seen.add(entry.id);
      const original = originals.get(entry.id);
      if (entry.kind === 'locked') {
        if (original === undefined) {
          diagnostics.push(
            refusal(
              `locked block "${entry.id}" is not in the base spec; a locked block can only be kept, moved or removed`,
              `${at}.id`,
            ),
          );
          return {};
        }
        markDescendants(original, seen);
        return structuredClone(original);
      }
      return buildBlock(entry, original, at, build, diagnostics);
    });

  const top = build(blocks, '$.blocks');
  const baseSpec = structuredClone(base);
  if (diagnostics.length > 0) {
    return { ok: false, spec: baseSpec, hash: specHash(baseSpec), diagnostics };
  }
  const spec = isPlainObject(baseSpec) ? { ...baseSpec, blocks: top } : baseSpec;
  const all = [...validate(spec).diagnostics, ...brokenReferences(spec)];
  const errors = all.filter((entry) => entry.severity === 'error');
  if (errors.length > 0) {
    return { ok: false, spec: baseSpec, hash: specHash(baseSpec), diagnostics: all };
  }
  return { ok: true, spec, hash: specHash(spec), diagnostics: all };
}

function buildBlock(
  entry: ProjectedBlock,
  original: Record<string, JsonValue> | undefined,
  at: string,
  build: (entries: readonly ProjectedBlock[], path: string) => JsonValue[],
  diagnostics: Diagnostic[],
): JsonValue {
  const projectable = PROJECTABLE[entry.type];
  if (projectable === undefined || projectable.kind !== entry.kind) {
    diagnostics.push(
      refusal(`"${entry.type}" is not a ${entry.kind} block the editor can write`, `${at}.type`),
    );
    return {};
  }
  // A block that changed type keeps its id and nothing else of the old block.
  const sameType = original !== undefined && original.type === entry.type;
  const block: Record<string, JsonValue> = sameType
    ? structuredClone(original)
    : { id: entry.id, type: entry.type };
  for (const field of projectable.fields) {
    const next = entry.fields[field];
    if (next === undefined) {
      delete block[field];
      continue;
    }
    const previous = sameType ? original[field] : undefined;
    block[field] = writeField(entry.type, field, next, previous, projectable);
  }
  if (projectable.kind === 'section') {
    block.blocks = build(entry.children ?? [], `${at}.blocks`);
  }
  return block;
}

/** The value to store for one field: the original when it reads the same. */
function writeField(
  type: string,
  field: string,
  next: JsonValue,
  previous: JsonValue | undefined,
  projectable: Projectable,
): JsonValue {
  if (projectable.prose?.includes(field)) return writeProse(next, previous);
  const proseItems = PROSE_ITEM_FIELDS[type];
  if (field === 'items' && proseItems !== undefined && Array.isArray(next)) {
    const before = Array.isArray(previous) ? previous : [];
    return next.map((item, index) => {
      if (!isPlainObject(item)) return item;
      const old = before[index];
      const written: Record<string, JsonValue> = { ...(item as Record<string, JsonValue>) };
      for (const key of proseItems) {
        const oldValue = isPlainObject(old) ? (old[key] as JsonValue | undefined) : undefined;
        if (written[key] === undefined) continue;
        written[key] = writeProse(written[key] as JsonValue, oldValue);
      }
      return written;
    });
  }
  return structuredClone(next);
}

/**
 * Edited prose: the original when it reads the same, else the smallest form.
 * A value that is neither a string nor valid spans is written as given, so
 * validation reports it at its path instead of the edit vanishing.
 */
function writeProse(next: JsonValue, previous: JsonValue | undefined): JsonValue {
  if (typeof next !== 'string' && !isInlineSpans(next)) return structuredClone(next);
  return proseValue(spansOf(next), previous);
}

function refusal(message: string, path: string): Diagnostic {
  return { code: 'SPEC_PATCH_ERROR', severity: 'error', message, path };
}

/** Every block with an id, at any depth of top-level and nested slots. */
function collectOriginals(spec: JsonValue, out: Map<string, Record<string, JsonValue>>): void {
  const walk = (value: JsonValue): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (!isPlainObject(value)) return;
    const record = value as Record<string, JsonValue>;
    if (typeof record.type === 'string' && typeof record.id === 'string' && !out.has(record.id)) {
      out.set(record.id, record);
    }
    for (const [key, child] of Object.entries(record)) {
      if (key === 'on' || key === 'data') continue;
      walk(child);
    }
  };
  if (isPlainObject(spec) && Array.isArray(spec.blocks)) walk(spec.blocks);
}

/** Ids inside a kept locked subtree count as used, so a copy elsewhere cannot reuse one. */
function markDescendants(block: Record<string, JsonValue>, seen: Set<string>): void {
  const inner = new Map<string, Record<string, JsonValue>>();
  collectOriginals({ blocks: [block] }, inner);
  for (const id of inner.keys()) if (id !== block.id) seen.add(id);
}
