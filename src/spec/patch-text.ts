/**
 * `patchSpecText()` — patch the source text of a spec, not just its data.
 *
 * The local spec file is canonical, so an edit keeps what the author wrote:
 * YAML comments, key order, quoting and the untouched blocks stay as they are,
 * and only the addressed nodes change. JSON keeps its indentation. The edited
 * text is checked against `patch()`'s result; if the YAML document cannot
 * express the edit in place (aliases, for one), the text is re-serialized from
 * the patched data and `preserved` is false.
 */

import {
  isNode,
  isPair,
  isScalar,
  isSeq,
  parseDocument,
  stringify,
  type ToStringOptions,
  visit,
} from 'yaml';
import { canonicalStringify, isJsonValue, type JsonValue } from '../json.js';
import { parseSpec } from './parse.js';
import {
  idOperations,
  type JsonPatchOperation,
  type PatchChange,
  type PatchOptions,
  type PatchResult,
  patchWithIdWrites,
} from './patch.js';

/** The id writes `stableIds` needs, or none when the text does not parse. */
function stableIdOperations(text: string, format: 'json' | 'yaml'): JsonPatchOperation[] {
  try {
    const parsed = parseSpec(text, { format });
    return isJsonValue(parsed) ? idOperations(JSON.parse(JSON.stringify(parsed)) as JsonValue) : [];
  } catch {
    return [];
  }
}

export interface PatchTextResult extends PatchResult {
  /** The patched source text; the input text when nothing applied. */
  text: string;
  format: 'json' | 'yaml';
  /** False when YAML comments and layout could not be kept. */
  preserved: boolean;
}

export function patchSpecText(
  text: string,
  ops: unknown,
  options: PatchOptions = {},
): PatchTextResult {
  const format = options.format ?? (/^\s*[[{]/u.test(text) ? 'json' : 'yaml');
  // With stable ids, the id writes become leading operations, so the YAML
  // replay below sees every change the patch made. They are passed apart from
  // the caller's ops, so only the caller's ops count against the cap.
  const idWrites =
    options.stableIds === true && Array.isArray(ops) ? stableIdOperations(text, format) : undefined;
  const edits = idWrites === undefined ? ops : [...idWrites, ...(ops as unknown[])];
  const result = patchWithIdWrites(text, idWrites, ops, { ...options, format });
  if (!result.applied || result.changes.length === 0) {
    return { ...result, text, format, preserved: true };
  }
  // A file written with CRLF line endings keeps them.
  const lines = (output: string): string =>
    text.includes('\r\n') ? output.replace(/\r?\n/gu, '\r\n') : output;
  if (format === 'json') {
    const indent = /\n([ \t]+)\S/u.exec(text)?.[1] ?? '  ';
    const ending = text.endsWith('\n') ? '\n' : '';
    return {
      ...result,
      text: lines(`${JSON.stringify(result.spec, null, indent)}${ending}`),
      format,
      preserved: true,
    };
  }
  const edited = editYaml(text, edits as { op: string; value?: unknown }[], result);
  if (edited !== undefined) return { ...result, text: lines(edited), format, preserved: true };
  return { ...result, text: lines(stringify(result.spec)), format, preserved: false };
}

/**
 * Replay the resolved changes on the YAML document; undefined when it diverges.
 * The file document store replays its own diffs through it too.
 */
export function editYaml(
  text: string,
  ops: readonly { op: string; value?: unknown }[],
  result: Pick<PatchResult, 'changes' | 'spec'>,
  writer?: ToStringOptions,
): string | undefined {
  try {
    // Comments keep the line breaks they were read with, so the document is
    // read with one kind; the caller writes the file's own back.
    const source = text.replace(/\r\n/gu, '\n');
    const document = parseDocument(source, { uniqueKeys: true });
    giveFirstItemsTheirComments(document, source);
    result.changes.forEach((change: PatchChange, index) => {
      const op = ops[index];
      if (change.op === 'move' || change.op === 'copy') {
        const from = keys(document, change.from ?? '');
        const node = document.getIn(from, true);
        const value = isNode(node) ? node.clone() : document.createNode(node);
        if (change.op === 'move') document.deleteIn(from);
        insert(document, keys(document, change.path), value);
        return;
      }
      const path = keys(document, change.path);
      switch (change.op) {
        case 'test':
          return;
        case 'remove':
          document.deleteIn(path);
          return;
        case 'replace': {
          if (path.length === 0) {
            insert(document, path, document.createNode(op?.value));
            return;
          }
          // A scalar replaced by a scalar keeps its node, and so its comments.
          const current = document.getIn(path, true);
          const value = op?.value;
          if (isScalar(current) && (value === null || typeof value !== 'object')) {
            current.value = value;
          } else {
            document.setIn(path, document.createNode(value));
          }
          return;
        }
        case 'add':
          insert(document, path, document.createNode(op?.value));
          return;
      }
    });
    if (document.errors.length > 0) return undefined;
    const edited = document.toString(writer);
    const reparsed = parseDocument(edited).toJS() as JsonValue;
    return canonicalStringify(reparsed) === canonicalStringify(result.spec) ? edited : undefined;
  } catch {
    return undefined;
  }
}

type YamlDocument = ReturnType<typeof parseDocument>;

/** A key with a comment on its line, whatever anchor or tag stands between. */
const KEY_COMMENT = /:[ \t]+(?:[&!][^ \t]*[ \t]+)*#/u;

/** A line that only anchors or tags the list under it. */
const PROPERTIES = /^(?:[&!][^ \t]*(?:[ \t]+|$))+$/u;

/** Whether the line of the key above the list starting at `start` has a comment. */
function commentOnKeyLine(text: string, start: number): boolean {
  const above = text.slice(0, start).split('\n');
  // The last part is what stands before the first `-` on its own line.
  for (let index = above.length - 2; index >= 0; index -= 1) {
    const line = (above[index] as string).trim();
    if (line === '' || line.startsWith('#') || PROPERTIES.test(line)) continue;
    return KEY_COMMENT.test(line);
  }
  return false;
}

/**
 * The parser hands a list every comment above its first item, where they would
 * stay while that item moves or goes. A comment on the key's line goes back to
 * the key, and one directly above the item goes to the item. A part set off
 * from the item by a blank line heads the list and stays with it.
 */
function giveFirstItemsTheirComments(document: YamlDocument, text: string): void {
  visit(document, {
    Seq(_key, seq, path) {
      const first = seq.items[0];
      if (seq.flow === true || !seq.commentBefore || !isNode(first)) return;
      let comment = seq.commentBefore;
      const pair = path.at(-1);
      if (isPair(pair) && isScalar(pair.key) && commentOnKeyLine(text, seq.range?.[0] ?? 0)) {
        const end = comment.indexOf('\n');
        pair.key.comment = end === -1 ? comment : comment.slice(0, end);
        comment = end === -1 ? '' : comment.slice(end + 1);
      }
      // Ending in a line break: a blank line stands between it and the item.
      const end = comment.endsWith('\n') ? comment.length : comment.lastIndexOf('\n\n');
      const own = comment.slice(end === -1 ? 0 : end === comment.length ? end : end + 2);
      if (own !== '') {
        first.commentBefore = first.commentBefore ? `${own}\n${first.commentBefore}` : own;
      }
      const heading =
        end === -1 ? '' : end === comment.length ? comment : `${comment.slice(0, end)}\n`;
      seq.commentBefore = heading === '' ? null : heading;
    },
  });
}

function insert(document: YamlDocument, path: (string | number)[], node: unknown): void {
  if (path.length === 0) {
    document.contents = node as YamlDocument['contents'];
    return;
  }
  const parentPath = path.slice(0, -1);
  const parent = parentPath.length === 0 ? document.contents : document.getIn(parentPath, true);
  const key = path[path.length - 1];
  if (isSeq(parent) && typeof key === 'number') parent.items.splice(key, 0, node);
  else document.setIn(path, node);
}

/**
 * A resolved pointer to yaml `getIn` keys. A segment is a number only where
 * the node it indexes is a sequence, so a numeric-looking map key stays text.
 */
function keys(document: YamlDocument, pointer: string): (string | number)[] {
  if (pointer === '') return [];
  const path: (string | number)[] = [];
  for (const raw of pointer.slice(1).split('/')) {
    const segment = raw.replace(/~1/gu, '/').replace(/~0/gu, '~');
    const container = path.length === 0 ? document.contents : document.getIn(path, true);
    path.push(isSeq(container) && /^(?:0|[1-9][0-9]*)$/u.test(segment) ? Number(segment) : segment);
  }
  return path;
}
