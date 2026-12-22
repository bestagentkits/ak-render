/**
 * Preparing a spec for storage: parse, migrate, validate.
 *
 * Every revision a store writes holds a spec in the current schema version,
 * so an editor and the compiler see one shape. A spec written in an older
 * version is upgraded through the migration hook on save, and a revision
 * saved by an older compiler is upgraded again on load; history itself is
 * never rewritten. The hook defaults to the compiler's own migrations
 * (`src/spec/migrate.ts`); a store may pass its own list, for example to
 * test a future version.
 */

import { isDeckDocument, validateDeck } from '../deck/validate.js';
import { type Diagnostic, DiagnosticBag } from '../diagnostics.js';
import { isRenderError } from '../errors.js';
import { isJsonValue, type JsonValue } from '../json.js';
import { brokenReferences } from '../spec/block-identity.js';
import { CURRENT_SPEC_VERSION, MIGRATIONS, type Migration, migrateSpec } from '../spec/migrate.js';
import { parseSpec } from '../spec/parse.js';
import { specHash } from '../spec/patch.js';
import { validate } from '../spec/validate.js';

export interface MigrationHook {
  /** Migrations, each from one version to the next. */
  migrations: readonly Migration[];
  /** The version every stored spec is written in. */
  currentVersion: number;
  /**
   * Validate a migrated spec. Defaults to the compiler's `validate`; a hook
   * for a version the compiler does not know yet supplies its own.
   */
  validate?: (spec: JsonValue) => Diagnostic[];
}

export const DEFAULT_MIGRATION_HOOK: MigrationHook = {
  migrations: MIGRATIONS,
  currentVersion: CURRENT_SPEC_VERSION,
};

export interface MigratedSpec {
  spec: JsonValue;
  from: number;
  to: number;
  applied: string[];
}

/**
 * Upgrade a parsed spec to the hook's current version through the compiler's
 * own `migrateSpec`, so a spec the store refuses fails with the same
 * diagnostics, at the same paths, as `validate`.
 */
export function migrateDocumentSpec(
  document: unknown,
  hook: MigrationHook = DEFAULT_MIGRATION_HOOK,
): MigratedSpec | { diagnostics: Diagnostic[] } {
  const bag = new DiagnosticBag();
  // A deep copy: a migration must never change the caller's (or a stored) spec.
  const input = isJsonValue(document) ? structuredClone(document) : document;
  const migrated = migrateSpec(input, bag, hook);
  if (migrated === undefined) return { diagnostics: bag.list() };
  if (!isJsonValue(migrated.document)) {
    bag.add({
      code: 'SPEC_VALIDATION_ERROR',
      path: '$',
      message: 'the migrated spec is not JSON data',
    });
    return { diagnostics: bag.list() };
  }
  return {
    spec: migrated.document,
    from: migrated.originalVersion,
    to: hook.currentVersion,
    applied: migrated.applied,
  };
}

export interface PreparedSpec {
  ok: boolean;
  /** The parsed and migrated spec; undefined when parsing or migration failed. */
  spec?: JsonValue;
  hash?: string;
  from?: number;
  to?: number;
  applied: string[];
  /** Errors and warnings, each with the JSON path of the value at fault. */
  diagnostics: Diagnostic[];
}

/**
 * Parse (YAML or JSON text, or parsed data), migrate and validate a spec for
 * storage. A spec is refused when it has a validation error or an action
 * `target` that names no block. Warnings are returned but do not refuse.
 */
export function prepareDocumentSpec(
  input: unknown,
  hook: MigrationHook = DEFAULT_MIGRATION_HOOK,
): PreparedSpec {
  let parsed: unknown;
  try {
    parsed = parseSpec(input);
  } catch (error) {
    if (!isRenderError(error)) throw error;
    return {
      ok: false,
      applied: [],
      diagnostics: [
        { code: error.code, severity: 'error', message: error.message, path: error.path ?? '$' },
      ],
    };
  }
  // A JSON round-trip: YAML aliases parse to shared objects.
  const copy = isJsonValue(parsed) ? JSON.parse(JSON.stringify(parsed)) : parsed;
  // A deck has its own schema and version; Page Spec migrations never apply.
  if (isDeckDocument(copy)) return prepareDeck(copy as JsonValue);
  const migrated = migrateDocumentSpec(copy, hook);
  if ('diagnostics' in migrated) {
    return { ok: false, applied: [], diagnostics: migrated.diagnostics };
  }
  const diagnostics = [
    ...(hook.validate ?? ((spec: JsonValue) => validate(spec).diagnostics))(migrated.spec),
    ...brokenReferences(migrated.spec),
  ];
  return {
    ok: !diagnostics.some((diagnostic) => diagnostic.severity === 'error'),
    spec: migrated.spec,
    hash: specHash(migrated.spec),
    from: migrated.from,
    to: migrated.to,
    applied: migrated.applied,
    diagnostics,
  };
}

function prepareDeck(spec: JsonValue): PreparedSpec {
  const { ok, diagnostics } = validateDeck(spec);
  return { ok, spec, hash: specHash(spec), applied: [], diagnostics };
}
