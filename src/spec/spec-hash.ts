/**
 * The content hash of a Page Spec, with no compiler dependency, so the
 * editable page's runtime computes the same hash as `patch()` and the
 * document stores.
 */

import { stableHash } from '../hash.js';
import { canonicalStringify, type JsonValue } from '../json.js';

/**
 * Hash of a spec's content, independent of key order and of YAML or JSON
 * formatting and comments. Prefixed so it never reads as a render hash.
 */
export function specHash(spec: JsonValue): string {
  return `s-${stableHash(canonicalStringify(spec))}`;
}
