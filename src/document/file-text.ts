/**
 * The new text of a document's file. The file is canonical, so a save edits
 * the text that is there: the difference between what the file holds and the
 * new spec becomes JSON Patch operations, replayed on the YAML document so
 * comments, key order, quoting and untouched blocks stay as written. JSON
 * keeps its indentation and key order.
 */

import { parseDocument, stringify } from 'yaml';
import { canonicalStringify, isPlainObject, type JsonValue } from '../json.js';
import { parseSpec } from '../spec/parse.js';
import type { JsonPatchOperation } from '../spec/patch.js';
import { editYaml } from '../spec/patch-text.js';
import { UNNAMED_TITLE } from './document-spec.js';

export interface FileText {
  text: string;
  /** False when the existing comments and layout could not be kept. */
  preserved: boolean;
}

const escapeKey = (key: string) => key.replace(/~/gu, '~0').replace(/\//gu, '~1');
const same = (a: JsonValue, b: JsonValue) => canonicalStringify(a) === canonicalStringify(b);
const idOf = (value: JsonValue) =>
  isPlainObject(value) && typeof value.id === 'string' ? value.id : undefined;

function withoutId(value: JsonValue): JsonValue {
  if (!isPlainObject(value)) return value;
  const { id: _id, ...rest } = value;
  return rest as JsonValue;
}

/**
 * For each item of `after`, the index of the item of `before` it continues:
 * the same id, else the same content, else the next item of the same type, so
 * a block that only gained an id or was edited keeps its comments.
 */
function match(before: JsonValue[], after: JsonValue[]): (number | undefined)[] {
  const pairs: (number | undefined)[] = after.map(() => undefined);
  const used = new Set<number>();
  const pass = (accepts: (a: JsonValue, b: JsonValue) => boolean) => {
    after.forEach((item, index) => {
      if (pairs[index] !== undefined) return;
      const found = before.findIndex((old, at) => !used.has(at) && accepts(old, item));
      if (found === -1) return;
      pairs[index] = found;
      used.add(found);
    });
  };
  pass((a, b) => idOf(a) !== undefined && idOf(a) === idOf(b));
  pass((a, b) => same(withoutId(a), withoutId(b)));
  pass((a, b) => {
    if (isPlainObject(a) && isPlainObject(b)) {
      const conflicting = idOf(a) !== undefined && idOf(b) !== undefined;
      return !conflicting && a.type === b.type;
    }
    return typeof a === typeof b && typeof a !== 'object';
  });
  return pairs;
}

/** Operations turning `before` into `after`, applied in order. */
export function diffOperations(
  before: JsonValue,
  after: JsonValue,
  path = '',
  out: JsonPatchOperation[] = [],
): JsonPatchOperation[] {
  if (same(before, after)) return out;
  if (Array.isArray(before) && Array.isArray(after)) {
    const pairs = match(before, after);
    const kept = new Set(pairs);
    const working = before.map((_, index) => index);
    for (let index = before.length - 1; index >= 0; index -= 1) {
      if (kept.has(index)) continue;
      out.push({ op: 'remove', path: `${path}/${index}` });
      working.splice(index, 1);
    }
    pairs.forEach((old, target) => {
      if (old === undefined) {
        out.push({ op: 'add', path: `${path}/${target}`, value: after[target] as JsonValue });
        working.splice(target, 0, -1);
        return;
      }
      const from = working.indexOf(old);
      if (from === target) return;
      out.push({ op: 'move', from: `${path}/${from}`, path: `${path}/${target}` });
      working.splice(from, 1);
      working.splice(target, 0, old);
    });
    pairs.forEach((old, target) => {
      if (old !== undefined) {
        diffOperations(
          before[old] as JsonValue,
          after[target] as JsonValue,
          `${path}/${target}`,
          out,
        );
      }
    });
    return out;
  }
  if (isPlainObject(before) && isPlainObject(after)) {
    const old = before as Record<string, JsonValue>;
    const next = after as Record<string, JsonValue>;
    for (const key of Object.keys(old)) {
      if (!Object.hasOwn(next, key)) out.push({ op: 'remove', path: `${path}/${escapeKey(key)}` });
    }
    for (const [key, value] of Object.entries(next)) {
      const at = `${path}/${escapeKey(key)}`;
      if (Object.hasOwn(old, key)) diffOperations(old[key] as JsonValue, value, at, out);
      else out.push({ op: 'add', path: at, value });
    }
    return out;
  }
  out.push({ op: 'replace', path, value: after });
  return out;
}

/** `after` with its object keys in the order `before` had them. */
function inOrderOf(before: JsonValue | undefined, after: JsonValue): JsonValue {
  if (Array.isArray(after)) {
    const old = Array.isArray(before) ? before : [];
    const pairs = match(old, after);
    return after.map((item, index) => inOrderOf(old[pairs[index] ?? -1], item));
  }
  if (!isPlainObject(after)) return after;
  const old = isPlainObject(before) ? (before as Record<string, JsonValue>) : {};
  const next = after as Record<string, JsonValue>;
  const keys = [
    ...Object.keys(old).filter((key) => Object.hasOwn(next, key)),
    ...Object.keys(next).filter((key) => !Object.hasOwn(old, key)),
  ];
  return Object.fromEntries(keys.map((key) => [key, inOrderOf(old[key], next[key] as JsonValue)]));
}

const isJson = (path: string, text: string) => /\.json$/iu.test(path) || /^\s*[[{]/u.test(text);

/** A fresh serialization, for a new file or one that cannot be edited in place. */
function serialize(path: string, spec: JsonValue): string {
  if (/\.json$/iu.test(path)) return `${JSON.stringify(spec, null, 2)}\n`;
  const text = stringify(spec, { lineWidth: 0, aliasDuplicateObjects: false });
  // JSON is YAML too: fall back to it if a value would not read back the same.
  try {
    if (same(parseSpec(text) as JsonValue, spec)) return text;
  } catch {
    // Unreadable as YAML; write the JSON form.
  }
  return `${JSON.stringify(spec, null, 2)}\n`;
}

/** The text to write for `spec` over `current`, the file's text if it has one. */
export function fileText(path: string, spec: JsonValue, current: string | undefined): FileText {
  if (current?.startsWith('\uFEFF') === true) {
    const written = fileText(path, spec, current.slice(1));
    return { ...written, text: `\uFEFF${written.text}` };
  }
  if (current === undefined) return { text: serialize(path, spec), preserved: true };
  let before: JsonValue;
  try {
    before = JSON.parse(JSON.stringify(parseSpec(current))) as JsonValue;
  } catch {
    return { text: serialize(path, spec), preserved: false };
  }
  spec = asAuthored(before, spec);
  if (same(before, spec)) return { text: current, preserved: true };
  const lines = (text: string) =>
    current.includes('\r\n') ? text.replace(/\r?\n/gu, '\r\n') : text;
  if (isJson(path, current)) {
    const indent = /\n([ \t]+)\S/u.exec(current)?.[1] ?? '  ';
    const ending = current.endsWith('\n') ? '\n' : '';
    return {
      text: lines(`${JSON.stringify(inOrderOf(before, spec), null, indent)}${ending}`),
      preserved: true,
    };
  }
  const ops = diffOperations(before, spec);
  const edited = editYaml(current, ops, { changes: ops, spec }, layoutOf(current));
  return edited === undefined
    ? { text: lines(serialize(path, spec)), preserved: false }
    : { text: lines(edited), preserved: true };
}

/**
 * A file written without `version` stays without it, and without the title it
 * was only given to validate: a write adds what the edit needs and no more.
 */
function asAuthored(before: JsonValue, spec: JsonValue): JsonValue {
  if (!isPlainObject(spec)) return spec;
  const bare = Array.isArray(before);
  if (!bare && !(isPlainObject(before) && before.version === undefined)) return spec;
  if (!bare && !Array.isArray((before as Record<string, unknown>).blocks)) return spec;
  const { version: _added, ...rest } = spec;
  const had = bare ? undefined : (before as Record<string, unknown>).meta;
  const untitled = had === undefined || (isPlainObject(had) && had.title === undefined);
  if (untitled && isPlainObject(rest.meta) && rest.meta.title === UNNAMED_TITLE) {
    const { title: _standIn, ...meta } = rest.meta;
    // An empty meta goes, unless the file already had one written that way.
    const wroteEmpty = isPlainObject(had) && Object.keys(had).length === 0;
    if (Object.keys(meta).length === 0 && !wroteEmpty) delete rest.meta;
    else rest.meta = meta;
  }
  // A bare block array stays one while nothing else was set.
  if (bare && Object.keys(rest).join() === 'blocks') return rest.blocks as JsonValue;
  return rest;
}

/** The writer settings that reproduce this file's untouched lines best. */
function layoutOf(text: string) {
  const candidates = [true, false].flatMap((indentSeq) =>
    [true, false].map((flowCollectionPadding) => ({
      lineWidth: 0,
      indentSeq,
      flowCollectionPadding,
    })),
  );
  const original = new Set(text.split(/\r?\n/u));
  let best = candidates[0] as (typeof candidates)[number];
  let score = -1;
  try {
    const document = parseDocument(text);
    for (const candidate of candidates) {
      const kept = document
        .toString(candidate)
        .split('\n')
        .filter((line) => original.has(line)).length;
      if (kept > score) {
        best = candidate;
        score = kept;
      }
    }
  } catch {
    // The defaults; the edit itself reports an unreadable document.
  }
  return best;
}
