/**
 * The text of a repaired spec. Each fix is spliced into the source at the node
 * it changes, so everything else keeps the characters the author wrote: long
 * lines, `007`, flow maps, comments and integers too large for a number.
 */

import {
  type Document,
  isAlias,
  isCollection,
  isMap,
  isNode,
  isScalar,
  Lexer,
  type Node,
  parseDocument,
  Scalar,
  stringify,
  visit,
} from 'yaml';
import type { PatchOperation } from '../diagnostics.js';
import { isPlainObject, type JsonValue } from '../json.js';
import { jsonEqual } from './json-patch.js';
import { yamlKeys } from './source-nodes.js';

type Format = 'json' | 'yaml';

/** The text with every operation spliced in, or undefined when one cannot be. */
export function spliceRepair(
  input: string,
  operations: readonly PatchOperation[],
  format: Format,
): string | undefined {
  const mark = input.startsWith('\uFEFF') ? '\uFEFF' : '';
  let text = input.slice(mark.length);
  for (const operation of operations) {
    if (operation.op === 'test') continue;
    let next: string | undefined;
    if (operation.op === 'move') next = renameKey(text, operation.from, operation.path, format);
    else if (operation.op === 'replace') {
      next = replaceValue(text, operation.path, operation.value, format);
    }
    if (next === undefined) return undefined;
    text = next;
  }
  return mark + text;
}

/**
 * The node a pointer names, in a document that keeps where each was written,
 * and that document, which its aliases are read against.
 */
function locate(text: string, pointer: string): { node: Node; document: Document } | undefined {
  const document = parseDocument(text, { logLevel: 'error' });
  if (document.errors.length > 0) return undefined;
  const keys = pointer === '' ? [] : yamlKeys(document.contents, pointer);
  if (keys === undefined) return undefined;
  const node = pointer === '' ? document.contents : document.getIn(keys, true);
  return isNode(node) ? { node, document } : undefined;
}

/** Writing a node anew from its value expands its aliases and drops its comments. */
function losesWhenRewritten(node: Node, source: string): boolean {
  let alias = isAlias(node);
  visit(node, {
    Alias: () => {
      alias = true;
      return visit.BREAK;
    },
  });
  if (alias) return true;
  return isCollection(node) && [...new Lexer().lex(source)].some((token) => token.startsWith('#'));
}

/** A rename of one key within its map; its value is not touched. */
function renameKey(text: string, from: string, to: string, format: Format): string | undefined {
  const parent = from.slice(0, from.lastIndexOf('/'));
  if (to.slice(0, to.lastIndexOf('/')) !== parent) return undefined;
  const name = (pointer: string) =>
    pointer
      .slice(pointer.lastIndexOf('/') + 1)
      .replace(/~1/gu, '/')
      .replace(/~0/gu, '~');
  const map = locate(text, parent)?.node;
  if (!isMap(map)) return undefined;
  const pair = map.items.find((item) => isScalar(item.key) && item.key.value === name(from));
  const key = pair?.key;
  if (!isScalar(key) || !key.range) return undefined;
  const renamed = written(name(to), key.type, format, false);
  return `${text.slice(0, key.range[0])}${renamed}${text.slice(key.range[1])}`;
}

/** A string or other scalar as source, in the quoting the replaced one had. */
function written(
  value: unknown,
  type: string | null | undefined,
  format: Format,
  wasNumber: boolean,
): string {
  if (typeof value !== 'string' || format === 'json' || wasNumber) return JSON.stringify(value);
  if (type === Scalar.QUOTE_SINGLE && !/[\n\r]/u.test(value)) {
    return `'${value.replace(/'/gu, "''")}'`;
  }
  // Plain only when it reads back as itself, inside brackets too.
  const plain = type === Scalar.PLAIN && !/[[\]{},\n]/u.test(value);
  return plain && stringify(value, { lineWidth: 0 }) === `${value}\n`
    ? value
    : JSON.stringify(value);
}

function replaceValue(
  text: string,
  pointer: string,
  value: JsonValue,
  format: Format,
): string | undefined {
  const found = locate(text, pointer);
  if (found === undefined || !found.node.range) return undefined;
  const { node, document } = found;
  const [start, end] = found.node.range;
  const source = text.slice(start, end);
  const block =
    isScalar(node) && (node.type === Scalar.BLOCK_FOLDED || node.type === Scalar.BLOCK_LITERAL);
  // A block scalar's range takes its closing line breaks, and the comment after
  // its indicator, with it. Both stay behind the value written in its place.
  const comment = block ? (/^[|>][^\s#]*([ \t]+#[^\r\n]*)/u.exec(source)?.[1] ?? '') : '';
  const tail = `${comment}${/(?:[ \t]*\r?\n)*$/u.exec(source)?.[0] ?? ''}`;
  // The range starts after a tag, which would retype what replaces the node.
  const head = node.tag === undefined ? text.slice(0, start) : withoutTag(text.slice(0, start));
  const put = (written: string): string => `${head}${written}${text.slice(end)}`;

  if (isScalar(node) && (value === null || typeof value !== 'object')) {
    const wasNumber = typeof node.value === 'number' && typeof value === 'string';
    return put(`${written(value, node.type, format, wasNumber)}${tail}`);
  }

  const same = node.toJS(document) as JsonValue;
  // Wrapped in a one-item list: the written value becomes the item.
  if (Array.isArray(value) && value.length === 1 && jsonEqual(same, value[0] as JsonValue)) {
    if (isCollection(node) && !node.flow) {
      return put(`- ${source.replace(/\n(?=[^\r\n])/gu, '\n  ')}`);
    }
    return put(
      isScalar(node) ? `[${asItem(node, source)}]${tail}` : `[${source.trimEnd()}]${tail}`,
    );
  }

  // Wrapped under a key, as a lone title is.
  const [only, more] = isPlainObject(value) ? Object.entries(value) : [];
  const single = isScalar(node) || isAlias(node);
  if (single && only !== undefined && more === undefined && jsonEqual(same, only[1])) {
    const key = format === 'json' ? JSON.stringify(only[0]) : only[0];
    return put(`{ ${key}: ${isAlias(node) ? source : asItem(node, source)} }${tail}`);
  }

  // Any other new value is written inline where the old one stood.
  if ((isCollection(node) && !node.flow) || losesWhenRewritten(node, source)) return undefined;
  const inline =
    format === 'json'
      ? JSON.stringify(value)
      : stringify(value, { collectionStyle: 'flow', lineWidth: 0 }).trimEnd();
  return put(`${inline}${tail}`);
}

/**
 * A scalar as the source of a flow item. A block scalar has no flow form and a
 * tagged string loses its tag, so both are quoted; so is a plain scalar that
 * brackets would cut apart. A number keeps the digits the author wrote.
 */
function asItem(node: Scalar, source: string): string {
  if (typeof node.value === 'string') {
    const block = node.type === Scalar.BLOCK_FOLDED || node.type === Scalar.BLOCK_LITERAL;
    const cut = node.type === Scalar.PLAIN && /[[\]{},]/u.test(source);
    if (block || cut || node.tag !== undefined) return JSON.stringify(node.value);
  }
  return source.trimEnd();
}

/** The text before a node, without the tag written for that node. */
function withoutTag(before: string): string {
  const tag = /(?<=^|[\s[{,])!(?:<[^>\s]*>|[^\s,[\]{}]*)(?=(?:\s+&[^\s,[\]{}]+)?\s*$)/u.exec(
    before,
  );
  if (tag === null) return before;
  const rest = before.slice(tag.index + tag[0].length);
  const lead = before.slice(0, tag.index);
  return /^[ \t]*\r?\n/u.test(rest)
    ? `${lead.replace(/[ \t]+$/u, '')}${rest}`
    : `${lead}${rest.replace(/^[ \t]+/u, '')}`;
}
