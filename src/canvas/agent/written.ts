/**
 * Whether a write is still in the file. A design file keeps no history, so the
 * values the write gave are compared with those there now. An undo removes
 * them; an edit of something else leaves them.
 */
import type { Change } from '../../design/commands/types.js';
import type { DesignDocument } from '../../design/types.js';
import { canonicalStringify, type JsonValue } from '../../json.js';
import { keyId } from './state.js';

export interface Mark {
  section: Change['section'];
  key: string;
  /** A field of a layer; `+id` and `-id` are a layer it holds or no longer does. */
  field?: string;
  /** The hash of the value written; absent for what the write removed. */
  hash?: string;
}

const hashOf = (value: unknown) => keyId(canonicalStringify(value as JsonValue));

export function marksOf(changes: readonly Change[]): Mark[] {
  return changes.flatMap(({ section, key, before, after }): Mark[] => {
    const at = { section, key };
    if (after === undefined) return [at];
    if (section !== 'nodes') return [{ ...at, hash: hashOf(after) }];
    const was = (before ?? {}) as Record<string, unknown>;
    const is = after as Record<string, unknown>;
    return [...new Set([...Object.keys(was), ...Object.keys(is)])].flatMap((field): Mark[] => {
      const value = is[field];
      if (before !== undefined && hashOf(was[field] ?? null) === hashOf(value ?? null)) return [];
      if (field !== 'children')
        return [{ ...at, field, ...(value === undefined ? {} : { hash: hashOf(value) }) }];
      const old = (was.children ?? []) as string[];
      const now = (value ?? []) as string[];
      const added = now.filter((id) => !old.includes(id));
      const removed = old.filter((id) => !now.includes(id));
      // Nothing came or went: the order is what was written.
      if (added.length === 0 && removed.length === 0) return [{ ...at, field, hash: hashOf(now) }];
      return [
        ...added.map((id) => ({ ...at, field: `+${id}` })),
        ...removed.map((id) => ({ ...at, field: `-${id}` })),
      ];
    });
  });
}

const own = (map: unknown, key: string): unknown =>
  map !== undefined && Object.hasOwn(map as object, key)
    ? (map as Record<string, unknown>)[key]
    : undefined;

export function stillWritten(document: DesignDocument, marks: readonly Mark[]): boolean {
  return marks.every(({ section, key, field, hash }) => {
    const value = own(section === 'root' ? document : document[section], key);
    if (field === undefined)
      return hash === undefined
        ? value === undefined
        : value !== undefined && hashOf(value) === hash;
    if (value === undefined) return false;
    if (field.startsWith('+') || field.startsWith('-')) {
      const holds = ((value as { children?: string[] }).children ?? []).includes(field.slice(1));
      return holds === field.startsWith('+');
    }
    const held = own(value, field);
    return hash === undefined ? held === undefined : held !== undefined && hashOf(held) === hash;
  });
}
