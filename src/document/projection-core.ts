/**
 * The pure core of the editor projection: the table of blocks an editor
 * understands, the projection of a spec's blocks, and the merge that writes
 * an edited projection back over the original spec. It imports nothing that
 * pulls in the registry, so the in-page editor bundles it as is; validation
 * stays with `projection.ts`.
 */

import type { Diagnostic } from '../diagnostics.js';
import { isInlineSpans } from '../inline-text.js';
import { isPlainObject, type JsonValue } from '../json.js';
import { blockIdsIn, copyBlockFresh } from '../spec/block-references.js';
import { proseValue, spansOf } from './inline-spans.js';

/** Same rule as the registry's node id pattern (`src/registry/prop-schema.ts`). */
const BLOCK_ID = /^[a-z0-9][a-z0-9-]{0,63}$/u;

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
  | 'widget'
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
  /**
   * A locked block that is a copy: the id of the block it copies. The merge
   * copies that subtree with fresh nested ids (`copyBlockFresh`).
   */
  source?: string;
}

export interface ProjectionOptions {
  /**
   * Types configured through the inspector (`BlockAuthoring.editing`). Such a
   * block projects as a `widget` whose fields are all its props but `id` and
   * `type`; without the option every such block is locked.
   */
  inspector?: ReadonlySet<string>;
}

export interface Projectable {
  kind: Exclude<ProjectedKind, 'locked' | 'widget'>;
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

export function projectBlock(
  block: Record<string, JsonValue>,
  options: ProjectionOptions = {},
): ProjectedBlock {
  const id = block.id as string;
  const type = block.type as string;
  if (options.inspector?.has(type) === true && !Array.isArray(block.blocks)) {
    const { id: _id, type: _type, ...props } = block;
    return { id, type, kind: 'widget', fields: structuredClone(props) };
  }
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
      .map((child) => projectBlock(child as Record<string, JsonValue>, options));
  }
  return projected;
}

/** The blocks of a spec, projected. Every block must already carry an `id`. */
export function projectBlocks(spec: JsonValue, options: ProjectionOptions = {}): ProjectedBlock[] {
  const blocks = isPlainObject(spec) && Array.isArray(spec.blocks) ? spec.blocks : [];
  return blocks
    .filter(isPlainObject)
    .map((block) => projectBlock(block as Record<string, JsonValue>, options));
}

export interface MergeResult {
  /** The merged spec, or undefined when the projection was refused. */
  spec: JsonValue | undefined;
  diagnostics: Diagnostic[];
}

/**
 * Write an edited projection back over `base` (the materialized spec it was
 * projected from), without validating the result. Block order and membership
 * come from the projection; each block's content comes from the original
 * block with only its editable fields replaced, so a field the editor never
 * sees survives every edit. A new block (an id the base does not have) is
 * built from its type and fields alone. A locked block is copied byte for
 * byte; an unknown locked id or a repeated id refuses the whole merge.
 */
export function mergeProjection(base: JsonValue, blocks: readonly ProjectedBlock[]): MergeResult {
  const originals = new Map<string, Record<string, JsonValue>>();
  collectOriginals(base, originals);
  const seen = new Set<string>();
  // Ids a copy's nested blocks must avoid: every id of the base and of the projection.
  const taken = new Set<string>(originals.keys());
  const projectedIds = (entries: readonly ProjectedBlock[]): void => {
    for (const entry of entries) {
      if (typeof entry.id === 'string') taken.add(entry.id);
      if (entry.children !== undefined) projectedIds(entry.children);
    }
  };
  projectedIds(blocks);
  const diagnostics: Diagnostic[] = [];
  const build = (entries: readonly ProjectedBlock[], path: string): JsonValue[] =>
    entries.map((entry, index) => {
      const at = `${path}[${index}]`;
      if (typeof entry.id !== 'string' || !BLOCK_ID.test(entry.id)) {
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
      if (entry.kind === 'locked' && original === undefined && entry.source !== undefined) {
        const source = originals.get(entry.source);
        if (source === undefined) {
          diagnostics.push(
            refusal(
              `"${entry.source}" is not in the base spec, so it cannot be copied`,
              `${at}.source`,
              'missing-block',
            ),
          );
          return {};
        }
        const copy = copyBlockFresh(source, entry.id, taken).block;
        for (const id of blockIdsIn(copy)) seen.add(id);
        return copy;
      }
      if (entry.kind === 'widget') return buildWidget(entry, original, at, diagnostics);
      if (entry.kind === 'locked') {
        if (original === undefined) {
          diagnostics.push(
            refusal(
              `locked block "${entry.id}" is not in the base spec; a locked block can only be kept, moved or removed`,
              `${at}.id`,
              'missing-block',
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
  if (diagnostics.length > 0) return { spec: undefined, diagnostics };
  const spec = structuredClone(base);
  return { spec: isPlainObject(spec) ? { ...spec, blocks: top } : spec, diagnostics };
}

/**
 * An inspector block: the original with every prop the projection carries
 * replaced and every prop it dropped removed, in the original key order; a
 * new block is built from its type and fields. Nested slots are refused:
 * a widget never holds child blocks.
 */
function buildWidget(
  entry: ProjectedBlock,
  original: Record<string, JsonValue> | undefined,
  at: string,
  diagnostics: Diagnostic[],
): JsonValue {
  if (typeof entry.type !== 'string' || entry.type === '' || !isPlainObject(entry.fields)) {
    diagnostics.push(refusal('a widget needs a type and its fields', at));
    return {};
  }
  if (Object.hasOwn(entry.fields, 'blocks')) {
    diagnostics.push(refusal('a widget cannot hold child blocks', `${at}.fields.blocks`));
    return {};
  }
  const sameType = original !== undefined && original.type === entry.type;
  const block: Record<string, JsonValue> = sameType
    ? structuredClone(original)
    : { id: entry.id, type: entry.type };
  for (const key of Object.keys(block)) {
    if (key !== 'id' && key !== 'type' && !Object.hasOwn(entry.fields, key)) delete block[key];
  }
  for (const [key, value] of Object.entries(entry.fields)) {
    if (key === 'id' || key === 'type' || value === undefined) continue;
    // A value that reads the same keeps the original bytes (and key order inside it).
    const previous = sameType ? original[key] : undefined;
    block[key] =
      previous !== undefined && JSON.stringify(previous) === JSON.stringify(value)
        ? structuredClone(previous)
        : structuredClone(value);
  }
  return block;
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

/**
 * `missing-block` marks a locked block whose content the base does not hold,
 * so an editor can say so in its own words.
 */
function refusal(message: string, path: string, reason?: 'missing-block'): Diagnostic {
  return {
    code: 'SPEC_PATCH_ERROR',
    severity: 'error',
    message,
    path,
    ...(reason === undefined ? {} : { details: { reason } }),
  };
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
