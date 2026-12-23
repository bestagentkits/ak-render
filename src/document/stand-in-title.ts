/**
 * A file with no `version` and no `meta` is stored under a title nobody wrote,
 * only so that it validates. Whatever is read from it goes by its file name
 * instead, and writing that answer back adds no title.
 */

import { isPlainObject, type JsonValue } from '../json.js';
import { misspellsTitle } from '../spec/migrate.js';
import { UNNAMED_TITLE } from './document-spec.js';

/** `spec` as it is shown and exported: the stand-in gives way to `title`. */
export function showTitle(spec: JsonValue, title: string): JsonValue {
  if (!isPlainObject(spec) || !isPlainObject(spec.meta) || spec.meta.title !== UNNAMED_TITLE) {
    return spec;
  }
  return title === UNNAMED_TITLE ? spec : { ...spec, meta: { ...spec.meta, title } };
}

/**
 * An edit of `base`, which holds the stand-in: a meta left without a title, or
 * one that only repeats `shown`, keeps the stand-in. A misspelled title is not
 * hidden behind it, so that the refusal can offer the rename.
 */
export function keepStandIn(incoming: unknown, base: JsonValue, shown?: string): unknown {
  if (!isPlainObject(incoming) || !isPlainObject(incoming.meta)) return incoming;
  if (!isPlainObject(base) || !isPlainObject(base.meta) || base.meta.title !== UNNAMED_TITLE) {
    return incoming;
  }
  const { title } = incoming.meta;
  if (title !== undefined && title !== shown) return incoming;
  if (title === undefined && misspellsTitle(incoming.meta)) return incoming;
  return { ...incoming, meta: { ...incoming.meta, title: UNNAMED_TITLE } };
}
