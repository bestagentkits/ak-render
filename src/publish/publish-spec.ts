/**
 * The front half of `publish`: turn its input into the one Page Spec that will
 * compile, or say why not.
 *
 * An intent goes through `composeSpec` unchanged: its content is the author's
 * facts, so nothing here edits it. An existing spec is validated and, unless
 * the quality is `strict`, passed through `repair` in safe mode, which applies
 * only fixes that keep the author's meaning. One more guard sits on top: a
 * repair that would change `policy` (what the page may load or show from the
 * network) is refused, so publishing never widens what a page reaches.
 */

import { composeSpec } from '../compose/compose.js';
import type { Diagnostic } from '../diagnostics.js';
import { isJsonValue, type JsonValue } from '../json.js';
import { jsonEqual } from '../spec/json-patch.js';
import { CURRENT_SPEC_VERSION } from '../spec/migrate.js';
import { parseSpec } from '../spec/parse.js';
import { repair } from '../spec/repair.js';
import { validate } from '../spec/validate.js';
import type { ThemeCatalog } from '../theme/theme-catalog.js';
import type { PublishFailureInit } from './publish-failure.js';
import type { PublishPhase, PublishQuality } from './publish-types.js';

export type ResolvedSpec =
  | {
      ok: true;
      spec: JsonValue;
      /** A theme preset to compile with, for a spec input that named one. */
      theme?: string;
      phase: PublishPhase;
      diagnostics: Diagnostic[];
      repairs?: { count: number; rules: string[] };
    }
  | { ok: false; phase: PublishPhase; failure: PublishFailureInit; diagnostics: Diagnostic[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const errorsOf = (diagnostics: readonly Diagnostic[]) =>
  diagnostics.filter((diagnostic) => diagnostic.severity === 'error');

/** A spec that declares an integer schema version above this compiler's. */
function isNewerContract(diagnostics: readonly Diagnostic[]): boolean {
  return diagnostics.some((diagnostic) => {
    const declared = diagnostic.details?.['documentVersion'];
    return (
      diagnostic.path.replace(/^\$\.?/u, '') === 'version' &&
      typeof declared === 'number' &&
      Number.isInteger(declared) &&
      declared > CURRENT_SPEC_VERSION
    );
  });
}

function invalid(phase: PublishPhase, diagnostics: Diagnostic[], message: string): ResolvedSpec {
  return {
    ok: false,
    phase,
    diagnostics,
    failure: {
      code: isNewerContract(diagnostics) ? 'CONTRACT_MISMATCH' : 'SPEC_INVALID',
      message,
    },
  };
}

const badRequest = (message: string): ResolvedSpec => ({
  ok: false,
  phase: 'input',
  diagnostics: [],
  failure: { code: 'BAD_REQUEST', message },
});

/** Check the input's shape: exactly one of `intent` + `content`, or `spec`. */
export function checkPublishInput(input: unknown): string | undefined {
  if (!isRecord(input)) return 'input must be an object with intent and content, or spec';
  const hasIntent = input.intent !== undefined || input.content !== undefined;
  const hasSpec = input.spec !== undefined;
  if (hasIntent === hasSpec) {
    return hasSpec
      ? 'pass either intent and content, or spec, not both'
      : 'pass spec, or intent and content';
  }
  for (const key of Object.keys(input)) {
    if (!['intent', 'content', 'spec', 'theme'].includes(key))
      return `unknown input field "${key}"`;
  }
  if (hasIntent && (input.intent === undefined || input.content === undefined)) {
    return 'intent and content go together';
  }
  if (input.theme !== undefined && (typeof input.theme !== 'string' || input.theme === '')) {
    return 'theme must be a non-empty string';
  }
  return undefined;
}

export function resolvePublishSpec(
  input: unknown,
  quality: PublishQuality,
  themeCatalog?: ThemeCatalog,
): ResolvedSpec {
  const shape = checkPublishInput(input);
  if (shape !== undefined) return badRequest(shape);
  const typed = input as Record<string, unknown>;
  const theme = typeof typed.theme === 'string' ? typed.theme : undefined;

  if (typed.spec === undefined) {
    const composed = composeSpec(
      { intent: typed.intent, content: typed.content, ...(theme === undefined ? {} : { theme }) },
      themeCatalog === undefined ? {} : { themeCatalog },
    );
    if (!composed.ok || composed.spec === undefined) {
      return invalid('compose', composed.diagnostics, 'the content does not fit the intent');
    }
    return { ok: true, spec: composed.spec, phase: 'compose', diagnostics: composed.diagnostics };
  }

  const checked = validate(typed.spec, { source: '<spec>', suggest: true });
  if (checked.ok) {
    return {
      ok: true,
      spec: parsedSpec(typed.spec),
      ...(theme === undefined ? {} : { theme }),
      phase: 'validate',
      diagnostics: checked.diagnostics,
    };
  }
  if (quality === 'strict') {
    return invalid('validate', checked.diagnostics, 'the spec has errors and strict skips repair');
  }
  const repaired = repair(typed.spec, { source: '<spec>', mode: 'safe' });
  if (!repaired.ok || repaired.spec === undefined) {
    const phase = repaired.spec === undefined ? 'validate' : 'repair';
    return invalid(phase, repaired.diagnostics, 'the spec has errors safe repair cannot fix');
  }
  const before = parsedSpec(typed.spec);
  const policyOf = (spec: JsonValue) => (isRecord(spec) ? (spec.policy ?? null) : null);
  if (!jsonEqual(policyOf(before) as JsonValue, policyOf(repaired.spec) as JsonValue)) {
    return invalid(
      'repair',
      errorsOf(checked.diagnostics),
      'the only repair would change the page policy, which publish never does',
    );
  }
  return {
    ok: true,
    spec: repaired.spec,
    ...(theme === undefined ? {} : { theme }),
    phase: 'repair',
    diagnostics: repaired.diagnostics,
    repairs: {
      count: repaired.changes.length,
      rules: [...new Set(repaired.changes.map((change) => change.rule))].sort(),
    },
  };
}

/** The spec as a JSON value; it already parsed once, so this cannot fail here. */
function parsedSpec(spec: unknown): JsonValue {
  const parsed = parseSpec(spec, { source: '<spec>' });
  if (!isJsonValue(parsed)) throw new TypeError('the spec is not plain JSON data');
  return parsed;
}
