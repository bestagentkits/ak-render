/**
 * `repair()` — apply the suggested fixes that provably keep the author's
 * meaning, then validate again.
 *
 * Only a diagnostic whose single suggestion is `safe` is touched. Guesses
 * between near names, deletions, data changes and invented values are never
 * applied: they stay in the returned diagnostics, with their `fixes`, for the
 * author to choose. Each fix is kept only when it clears its own diagnostic
 * and raises no new error outside the value it edited.
 */

import { type Document, isMap, isNode, isScalar, parseDocument, stringify, YAMLSeq } from 'yaml';
import type { Diagnostic, DiagnosticFix, PatchOperation } from '../diagnostics.js';
import { isRenderError } from '../errors.js';
import { isJsonValue, type JsonValue } from '../json.js';
import { jsonEqual, patchInPlace } from './json-patch.js';
import { type ParseOptions, parseSpec } from './parse.js';
import { numberSources, yamlKeys } from './source-nodes.js';
import { type ValidateResult, type ValidateSummary, validate } from './validate.js';

/** The only mode: semantics-preserving edits. Named so a wider mode stays additive. */
export type RepairMode = 'safe';

export interface RepairOptions extends ParseOptions {
  mode?: RepairMode;
}

export interface RepairChange {
  rule: string;
  /** Spec path of the diagnostic the change cleared. */
  path: string;
  /** The diagnostic message the change cleared. */
  message: string;
  patch: PatchOperation[];
}

export interface RepairResult {
  /** The repaired spec validates without errors. */
  ok: boolean;
  /** At least one change was applied. */
  changed: boolean;
  changes: RepairChange[];
  /** What remains after the repair, with `fixes` for every guess left to the author. */
  diagnostics: Diagnostic[];
  summary: ValidateSummary;
  /** The repaired document; absent when the input could not be parsed. */
  spec?: JsonValue;
  /**
   * The repaired spec as text in the input's format, present when the input
   * was text and something changed. YAML keeps its comments and layout when
   * every edit replays in place; otherwise the spec is re-emitted without them.
   */
  text?: string;
}

/** Upper bound on revalidations, which bounds the work one repair call can cost. */
export const REPAIR_MAX_ATTEMPTS = 200;

interface Candidate {
  diagnostic: Diagnostic;
  fix: DiagnosticFix;
}

/** Fixes can unlock deeper checks (a wrapped block is then validated), so repair runs in passes. */
const MAX_PASSES = 8;

export function repair(input: unknown, options: RepairOptions = {}): RepairResult {
  const mode = options.mode ?? 'safe';
  if (mode !== 'safe') throw new TypeError(`unknown repair mode "${String(mode)}"`);

  let parsed: unknown;
  try {
    parsed = parseSpec(input, options);
  } catch (error) {
    if (!isRenderError(error)) throw error;
    const report = validate(input, { ...options, suggest: true });
    return {
      ok: false,
      changed: false,
      changes: [],
      diagnostics: report.diagnostics,
      summary: report.summary,
    };
  }
  if (!isJsonValue(parsed)) {
    const report = validate(parsed, { ...options, suggest: true });
    return {
      ok: false,
      changed: false,
      changes: [],
      diagnostics: report.diagnostics,
      summary: report.summary,
    };
  }

  let spec: JsonValue = parsed;
  let report = validate(spec, { suggest: true });
  const changes: RepairChange[] = [];

  const written = numberSources(input);
  let attempts = 0;
  for (let pass = 0; pass < MAX_PASSES && attempts < REPAIR_MAX_ATTEMPTS; pass += 1) {
    const candidates = report.diagnostics
      .map((diagnostic) => ({ diagnostic, fix: onlySafeFix(diagnostic) }))
      .filter((candidate): candidate is Candidate => candidate.fix !== undefined)
      .map((candidate) => asWritten(candidate, changes, written));
    if (candidates.length === 0) break;

    // The common case costs one revalidation: every fix of the pass at once.
    // A refused batch is bisected, so one bad fix among n costs about 2·log2(n)
    // revalidations rather than n.
    const accepted: Candidate[] = [];
    const settle = (group: readonly Candidate[]): void => {
      if (group.length === 0 || attempts >= REPAIR_MAX_ATTEMPTS) return;
      const next = applyAll(spec, group);
      if (next !== undefined) {
        attempts += 1;
        const after = validate(next, { suggest: true });
        if (clears(group, report, after)) {
          spec = next;
          report = after;
          accepted.push(...group);
          return;
        }
      }
      if (group.length === 1) return;
      const middle = Math.ceil(group.length / 2);
      settle(group.slice(0, middle));
      settle(group.slice(middle));
    };
    settle(candidates);
    if (accepted.length === 0) break;
    for (const { diagnostic, fix } of accepted) {
      changes.push({
        rule: fix.rule,
        path: fix.path,
        message: diagnostic.message,
        patch: fix.patch,
      });
    }
  }

  const result: RepairResult = {
    ok: report.ok,
    changed: changes.length > 0,
    changes,
    diagnostics: report.diagnostics,
    summary: report.summary,
    spec,
  };
  if (typeof input === 'string' && changes.length > 0) {
    result.text = repairedText(input, spec, changes, options);
  }
  return result;
}

/**
 * A quoted number keeps the author's digits (`1.50`, not 1.5). The source is
 * read at the pointer the value had before earlier changes renamed or wrapped
 * what holds it.
 */
function asWritten(
  candidate: Candidate,
  changes: readonly RepairChange[],
  written: (pointer: string) => string | undefined,
): Candidate {
  const { fix } = candidate;
  if (fix.rule !== 'string/from-number') return candidate;
  const patch = fix.patch.map((operation) => {
    if (operation.op !== 'replace') return operation;
    const source = written(originalPointer(operation.path, changes));
    return source === undefined ? operation : { ...operation, value: source };
  });
  return { ...candidate, fix: { ...fix, patch } };
}

function originalPointer(pointer: string, changes: readonly RepairChange[]): string {
  let current = pointer;
  for (const operation of changes.flatMap((change) => change.patch).reverse()) {
    if (operation.op === 'move' && `${current}/`.startsWith(`${operation.path}/`)) {
      current = `${operation.from}${current.slice(operation.path.length)}`;
    } else if (
      operation.op === 'replace' &&
      Array.isArray(operation.value) &&
      operation.value.length === 1 &&
      current.startsWith(`${operation.path}/0/`)
    ) {
      current = `${operation.path}${current.slice(operation.path.length + 2)}`;
    }
  }
  return current;
}

/** The fix to apply: the diagnostic offers exactly one, and it is safe. */
function onlySafeFix(diagnostic: Diagnostic): DiagnosticFix | undefined {
  const fixes = diagnostic.fixes ?? [];
  const [only] = fixes;
  return fixes.length === 1 && only?.classification === 'safe' ? only : undefined;
}

function errorKey(diagnostic: Diagnostic): string {
  return `${diagnostic.code}|${diagnostic.path}|${diagnostic.message}`;
}

function within(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}.`) || path.startsWith(`${root}[`);
}

function applyAll(spec: JsonValue, candidates: readonly Candidate[]): JsonValue | undefined {
  const next = structuredClone(spec);
  return candidates.every(({ fix }) => patchInPlace(next, fix.patch)) ? next : undefined;
}

/**
 * Fixes are kept when each one's diagnostic is gone and every new error sits
 * inside a value they edited (a wrapped block is validated for the first time).
 */
function clears(
  candidates: readonly Candidate[],
  before: ValidateResult,
  after: ValidateResult,
): boolean {
  for (const { diagnostic } of candidates) {
    const remains = after.diagnostics.some(
      (item) =>
        item.severity === 'error' && item.code === diagnostic.code && item.path === diagnostic.path,
    );
    if (remains) return false;
  }
  const known = new Set(before.diagnostics.map(errorKey));
  const edited = candidates.flatMap(({ fix }) => [fix.path, ...renamedTo(fix)]);
  return after.diagnostics.every(
    (item) =>
      item.severity !== 'error' ||
      known.has(errorKey(item)) ||
      edited.some((root) => within(item.path, root)),
  );
}

/**
 * Renaming a key validates its value under the new name for the first time, so
 * what that reports sits under the new name and was there before the rename.
 */
function renamedTo(fix: DiagnosticFix): string[] {
  const parent = fix.path.slice(0, fix.path.lastIndexOf('.'));
  return fix.patch.flatMap((operation) =>
    operation.op === 'move'
      ? [`${parent}.${operation.path.slice(operation.path.lastIndexOf('/') + 1)}`]
      : [],
  );
}

/**
 * Serialize the repaired spec in the input's format. YAML edits are replayed
 * on the parsed document so comments and layout survive; if the replay does
 * not reproduce the repaired spec exactly, the spec is re-emitted instead.
 */
function repairedText(
  input: string,
  spec: JsonValue,
  changes: readonly RepairChange[],
  options: ParseOptions,
): string {
  const format = options.format ?? (/^\s*[[{]/u.test(input) ? 'json' : 'yaml');
  if (format === 'json') return `${JSON.stringify(spec, null, 2)}\n`;
  const document = parseDocument(input, { uniqueKeys: true });
  for (const change of changes) {
    for (const operation of change.patch) {
      if (operation.op === 'test') continue;
      if (operation.op === 'move') {
        if (!renameKey(document, operation.from, operation.path)) return yamlFallback(spec);
        continue;
      }
      if (operation.op !== 'replace') return yamlFallback(spec);
      const keys = yamlKeys(document.contents, operation.path);
      if (keys === undefined) return yamlFallback(spec);
      replaceNode(document, keys, operation.value);
    }
  }
  const text = document.toString();
  try {
    return jsonEqual(parseSpec(text, { format: 'yaml' }), spec) ? text : yamlFallback(spec);
  } catch {
    return yamlFallback(spec);
  }
}

/**
 * Replace a value in place, reusing the node the author wrote where the edit
 * allows: a scalar keeps its quoting and comment, and a value wrapped in a
 * one-item list keeps its own layout and comments as that item.
 */
function replaceNode(document: Document, keys: unknown[], value: JsonValue): void {
  const node = document.getIn(keys, true);
  if (isScalar(node) && (value === null || typeof value !== 'object')) {
    // A number that becomes text is quoted, so it reads back as text.
    if (typeof node.value === 'number' && typeof value === 'string') node.type = 'QUOTE_DOUBLE';
    node.value = value;
    return;
  }
  if (
    isNode(node) &&
    Array.isArray(value) &&
    value.length === 1 &&
    jsonEqual(node.toJSON(), value[0])
  ) {
    const list = new YAMLSeq(document.schema);
    list.items.push(node);
    document.setIn(keys, list);
    return;
  }
  document.setIn(keys, document.createNode(value));
}

/**
 * Rename one key in place, keeping its position, value and comments. False when
 * the move is not a rename within one map.
 */
function renameKey(document: Document, from: string, to: string): boolean {
  const parent = from.slice(0, from.lastIndexOf('/'));
  if (to.slice(0, to.lastIndexOf('/')) !== parent) return false;
  const name = (pointer: string) =>
    pointer
      .slice(pointer.lastIndexOf('/') + 1)
      .replace(/~1/gu, '/')
      .replace(/~0/gu, '~');
  const keys = parent === '' ? [] : yamlKeys(document.contents, parent);
  if (keys === undefined) return false;
  const map = keys.length === 0 ? document.contents : document.getIn(keys, true);
  if (!isMap(map)) return false;
  const pair = map.items.find((item) => isScalar(item.key) && item.key.value === name(from));
  if (pair === undefined || !isScalar(pair.key)) return false;
  pair.key.value = name(to);
  return true;
}

function yamlFallback(spec: JsonValue): string {
  return stringify(spec);
}
