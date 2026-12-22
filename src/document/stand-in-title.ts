/**
 * A file with no `version` and no `meta` is stored under a title nobody wrote,
 * only so that it validates. Whatever is read from it goes by its file name
 * instead, and writing that answer back adds no title.
 */

import { isPlainObject, type JsonValue } from '../json.js';
import { UNNAMED_TITLE } from './document-spec.js';

const onlyTitle = (meta: unknown, title: string): boolean =>
  isPlainObject(meta) && Object.keys(meta).join() === 'title' && meta.title === title;

/** `spec` as it is shown and exported: the stand-in gives way to `title`. */
export function showTitle(spec: JsonValue, title: string): JsonValue {
  if (!isPlainObject(spec) || !isPlainObject(spec.meta) || spec.meta.title !== UNNAMED_TITLE) {
    return spec;
  }
  return title === UNNAMED_TITLE ? spec : { ...spec, meta: { ...spec.meta, title } };
}

/** A replacement for `base` that only repeats the shown title keeps the stand-in. */
export function keepStandIn(incoming: unknown, base: JsonValue, title: string): unknown {
  if (!isPlainObject(incoming) || !isPlainObject(base)) return incoming;
  if (!onlyTitle(base.meta, UNNAMED_TITLE) || !onlyTitle(incoming.meta, title)) return incoming;
  return { ...incoming, meta: base.meta };
}
