/**
 * Schema versioning and migrations.
 *
 * A Page Spec declares its own `version`, independent of the package version.
 * Older supported versions are upgraded in memory before validation, so a
 * document that was valid when it was written keeps working. Removing a
 * supported version is a major release; see `docs/release-policy.md`.
 */

import type { DiagnosticBag } from '../diagnostics.js';
import { isPlainObject } from '../json.js';
import { renameFixHints } from '../registry/fix-hints.js';
import { SPEC_SCHEMA_VERSION } from '../registry/registry.js';
import { META_FIELDS } from './shape-hints.js';

export const CURRENT_SPEC_VERSION = SPEC_SCHEMA_VERSION;

export interface Migration {
  from: number;
  to: number;
  description: string;
  apply(document: Record<string, unknown>): Record<string, unknown>;
}

/** The envelope fields a version 0 document gets when it has none of its own. */
function v0Defaults(): Record<string, unknown> {
  return {
    version: 1,
    meta: { title: 'Untitled page', locale: 'en' },
    theme: { preset: 'editorial' },
    policy: { network: 'deny' },
  };
}

/** Whether a key of `meta` looks like `title` misspelled. */
export function misspellsTitle(meta: Record<string, unknown>): boolean {
  const keys = Object.keys(meta);
  return keys.some(
    (key) =>
      !META_FIELDS.includes(key) &&
      renameFixHints(key, META_FIELDS, keys).some(
        (hint) => 'renameTo' in hint && hint.renameTo === 'title',
      ),
  );
}

/**
 * Version 0 is the pre-versioning authoring shape: a bare `blocks` array (or a
 * document whose only meaningful key is `blocks`). The migration adds the
 * envelope so v1 validation and normalization have one shape to handle.
 */
const VERSION_0_TO_1: Migration = {
  from: 0,
  to: 1,
  description:
    'Wrap a bare block document in the v1 envelope: adds version, plus meta, theme, and policy defaults where the document has none.',
  apply(document) {
    if (Array.isArray(document)) {
      return { ...v0Defaults(), blocks: document };
    }
    // Every other root key is kept, never dropped: what the author wrote wins
    // over the default, and a key v1 does not have (a root `title`, a
    // `metadata`) reaches validation, which warns about it instead of letting
    // it vanish. `meta` is merged field by field, so setting one does not cost
    // the page the default title; a `meta` that is not an object is left to be
    // refused. So is a misspelled title, which a default would hide from the
    // message that offers the rename.
    const defaults = v0Defaults();
    const { meta } = document;
    return {
      ...defaults,
      ...document,
      ...(isPlainObject(meta) && !misspellsTitle(meta)
        ? { meta: { ...(defaults.meta as object), ...meta } }
        : {}),
      version: 1,
      blocks: document.blocks ?? [],
    };
  },
};

export const MIGRATIONS: readonly Migration[] = [VERSION_0_TO_1];

export function supportedVersions(): number[] {
  return [0, CURRENT_SPEC_VERSION];
}

/** The declared version, or 0 for the pre-versioning shape, or undefined. */
export function detectSpecVersion(document: unknown): number | undefined {
  if (Array.isArray(document)) return 0;
  if (!isPlainObject(document)) return undefined;
  const declared = document.version;
  if (typeof declared === 'number') return declared;
  if (declared !== undefined) return Number.NaN;
  if (Array.isArray(document.blocks)) return 0;
  return undefined;
}

/**
 * The migrations a caller upgrades through. The compiler uses its own; a
 * document store may pass another list, for example to test a future version.
 */
export interface MigrationPlan {
  migrations: readonly Migration[];
  currentVersion: number;
}

const COMPILER_PLAN: MigrationPlan = {
  migrations: MIGRATIONS,
  currentVersion: CURRENT_SPEC_VERSION,
};

function planVersions(plan: MigrationPlan): number[] {
  if (plan === COMPILER_PLAN) return supportedVersions();
  return [...new Set([0, ...plan.migrations.map((migration) => migration.to), plan.currentVersion])]
    .filter((version) => version <= plan.currentVersion)
    .sort((a, b) => a - b);
}

export interface MigrationResult {
  document: Record<string, unknown>;
  /** Version the document was written in, before any migration. */
  originalVersion: number;
  applied: string[];
}

/**
 * Detect, validate, and apply migrations. Returns the document in the current
 * schema version. Reports diagnostics instead of throwing so `validate()` can
 * surface every problem at once.
 */
export function migrateSpec(
  document: unknown,
  bag: DiagnosticBag,
  plan: MigrationPlan = COMPILER_PLAN,
): MigrationResult | undefined {
  const supported = planVersions(plan);
  if (!Array.isArray(document) && !isPlainObject(document)) {
    bag.add({
      code: 'SPEC_VALIDATION_ERROR',
      path: '$',
      message: 'expected a Page Spec object or a block array',
    });
    return undefined;
  }

  const detected = detectSpecVersion(document);
  if (detected === undefined || Number.isNaN(detected)) {
    bag.add({
      code: 'SPEC_VALIDATION_ERROR',
      path: '$.version',
      message: `"version" must be a number; supported versions are ${supported.join(', ')}`,
      details: { supported },
    });
    return undefined;
  }

  if (!Number.isInteger(detected) || detected < 0) {
    bag.add({
      code: 'SPEC_VALIDATION_ERROR',
      path: '$.version',
      message: `"${String(detected)}" is not a supported schema version`,
      details: { supported },
    });
    return undefined;
  }

  if (detected > plan.currentVersion) {
    bag.add({
      code: 'SPEC_VALIDATION_ERROR',
      path: '$.version',
      message: `schema version ${detected} is newer than this compiler supports (${plan.currentVersion})`,
      details: { supported, documentVersion: detected },
    });
    return undefined;
  }

  let current = Array.isArray(document) ? { blocks: [...document] } : { ...document };
  const applied: string[] = [];
  let version = detected;

  while (version < plan.currentVersion) {
    const migration = plan.migrations.find((candidate) => candidate.from === version);
    if (migration === undefined) {
      bag.add({
        code: 'SPEC_VALIDATION_ERROR',
        path: '$.version',
        message: `no migration path from schema version ${version}`,
        details: { supported },
      });
      return undefined;
    }
    current = migration.apply(current);
    applied.push(`v${migration.from}->v${migration.to}`);
    version = migration.to;
  }

  return { document: current, originalVersion: detected, applied };
}
