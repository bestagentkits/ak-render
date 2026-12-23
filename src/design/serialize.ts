/**
 * Canonical text of a design: keys sorted, two-space indent, trailing newline.
 * The same document always produces the same bytes, whatever order it was
 * built in, so files diff cleanly and save/reopen is comparable byte for byte.
 */
import { stableHash } from '../hash.js';
import { canonicalStringify, isPlainObject, type JsonValue } from '../json.js';
import type { DesignDocument } from './types.js';

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => [key, sorted(value[key])]),
  );
}

export function serializeDesign(doc: DesignDocument): string {
  return `${JSON.stringify(sorted(doc), null, 2)}\n`;
}

const hashes = new WeakMap<object, string>();

/** Hash of one immutable entry, computed once per object. */
function entryHash(value: unknown): string {
  if (typeof value !== 'object' || value === null)
    return stableHash(canonicalStringify(value as JsonValue));
  let found = hashes.get(value);
  if (found === undefined) {
    found = stableHash(canonicalStringify(value as JsonValue));
    hashes.set(value, found);
  }
  return found;
}

/**
 * Content identity of a document, used as the base revision of a write. It is
 * built from per-entry hashes, so an edit rehashes only what it replaced.
 * Documents are immutable: edit through commands, never in place.
 */
export function designHash(doc: DesignDocument): string {
  const parts: string[] = [];
  for (const key of Object.keys(doc).sort()) {
    const value = (doc as unknown as Record<string, unknown>)[key];
    if (value === undefined) continue;
    if (key === 'nodes' || key === 'tokens' || key === 'assets') {
      const map = value as Record<string, unknown>;
      const ids = Object.keys(map).sort();
      if (ids.length === 0) continue;
      parts.push(key, ...ids.map((id) => `${id}=${entryHash(map[id])}`));
    } else parts.push(key, entryHash(value));
  }
  return `d-${stableHash(parts.join('|'))}`;
}
