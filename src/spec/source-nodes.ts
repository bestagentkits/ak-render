/**
 * The YAML nodes behind a spec text, addressed by JSON Pointer.
 *
 * Parsing turns `1.50` into the number 1.5 and `007` into 7. When a fix quotes
 * a number that belongs in a text field, it must quote what the author wrote,
 * so both `validate` and `repair` read the digits from the source node.
 */

import { type Document, isMap, isScalar, isSeq, parseDocument } from 'yaml';

/** Pointer tokens as yaml collection keys: numbers for sequence items. */
export function yamlKeys(root: unknown, pointer: string): unknown[] | undefined {
  const tokens = pointer
    .slice(1)
    .split('/')
    .map((token) => token.replace(/~1/gu, '/').replace(/~0/gu, '~'));
  const keys: unknown[] = [];
  let node: unknown = root;
  for (const token of tokens) {
    if (isSeq(node)) {
      const index = Number(token);
      keys.push(index);
      node = node.get(index, true);
    } else if (isMap(node)) {
      keys.push(token);
      node = node.get(token, true);
    } else {
      return undefined;
    }
  }
  return keys;
}

/**
 * A lookup of the text a number was written as, for a spec given as text. A
 * parsed object has no source, so the lookup answers undefined.
 */
export function numberSources(input: unknown): (pointer: string) => string | undefined {
  let document: Document | undefined;
  return (pointer) => {
    if (typeof input !== 'string') return undefined;
    document ??= parseDocument(input, { logLevel: 'error' });
    const keys = yamlKeys(document.contents, pointer);
    if (keys === undefined) return undefined;
    const node = document.getIn(keys, true);
    return isScalar(node) && typeof node.value === 'number' ? node.source : undefined;
  };
}
