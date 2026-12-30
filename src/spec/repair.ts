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

import { stringify } from 'yaml';
import type { Diagnostic, DiagnosticFix, PatchOperation } from '../diagnostics.js';
import { isRenderError } from '../errors.js';
import { isJsonValue, type JsonValue } from '../json.js';
import { jsonEqual, patchInPlace } from './json-patch.js';
import { type ParseOptions, parseSpec } from './parse.js';
import { spliceRepair } from './repair-text.js';
import { numberSources } from './source-nodes.js';
import { type ValidateResult, type ValidateSummary, validate } from './validate.js';

/** The only mode: semantics-preserving edits. Named so a wider mode stays additive. */
export type RepairMode = 'safe';

export interface RepairOptions extends ParseOptions {
  mode?: RepairMode;
  /**
   * The text will replace its own source: when the fixes cannot be made in
   * place, report the spec as not repaired instead of re-emitting it.
   */
  inPlace?: boolean;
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
   * was text and something changed. Only the fixed values are written anew;
   * an edit that cannot be made in place (through a YAML alias, say) re-emits
   * YAML without comments, unless `inPlace` was asked for. When no faithful
   * text can be written, nothing is changed and a warning says so.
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
  const first = validate(spec, { suggest: true });
  let report = first;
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
    const text = repairedText(input, spec, changes, options);
    if (text === undefined) return notRepaired(parsed, first, changes.length);
    result.text = text;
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
 * Serialize the repaired spec in the input's format. The fixes are spliced into
 * the source, so only the values they change are written anew. Should that not
 * reproduce the repaired spec (an edit through a YAML alias, for one), the spec
 * is re-emitted, except over its own source (`inPlace`) or when integers too
 * large to keep would be rounded: then there is no text to offer.
 */
function repairedText(
  input: string,
  spec: JsonValue,
  changes: readonly RepairChange[],
  options: RepairOptions,
): string | undefined {
  const format = options.format ?? (/^\s*[[{]/u.test(input) ? 'json' : 'yaml');
  const text = spliceRepair(
    input,
    changes.flatMap((change) => change.patch),
    format,
  );
  try {
    if (text !== undefined && jsonEqual(parseSpec(text, { format }), spec)) return text;
  } catch {
    // Not readable as spliced; re-emit below.
  }
  if (options.inPlace) return undefined;
  const large = [...input.matchAll(/(?<![\w."])-?\d{16,}(?![\w."])/gu)];
  if (large.some(([digits]) => !Number.isSafeInteger(Number(digits)))) return undefined;
  return format === 'yaml'
    ? stringify(spec, { lineWidth: 0 })
    : `${JSON.stringify(spec, null, 2)}\n`;
}

/** The result for fixes that have no faithful text: the input stands as it was. */
function notRepaired(spec: JsonValue, report: ValidateResult, fixes: number): RepairResult {
  return {
    ok: report.ok,
    changed: false,
    changes: [],
    diagnostics: [
      ...report.diagnostics,
      {
        code: 'SPEC_PATCH_ERROR',
        severity: 'warning',
        path: '$',
        message: `not repaired: ${fixes} safe fix(es) cannot be made in place without rewriting the rest of the file (a YAML alias, a comment inside a value, a duplicate key or a very large integer is in the way); apply them by hand`,
      },
    ],
    summary: report.summary,
    spec,
  };
}
