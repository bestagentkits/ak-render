/**
 * Version upgrades. Each step turns version `n` into `n + 1` without mutating
 * its input. Version 1 is the first format, so the table is empty; a newer
 * version than this build reads is refused rather than guessed at.
 */
import { isPlainObject } from '../json.js';
import { DESIGN_VERSION } from './types.js';

export type Migration = (document: Record<string, unknown>) => Record<string, unknown>;

export const MIGRATIONS: Readonly<Record<number, Migration>> = {};

export type MigrationResult =
  | { ok: true; document: unknown; from?: number }
  | { ok: false; message: string };

export function migrateDesign(
  value: unknown,
  migrations: Readonly<Record<number, Migration>> = MIGRATIONS,
  target: number = DESIGN_VERSION,
): MigrationResult {
  if (!isPlainObject(value) || typeof value.version !== 'number')
    return { ok: true, document: value };
  const from = value.version;
  if (from === target) return { ok: true, document: value };
  if (from > target)
    return { ok: false, message: `version ${from} is newer than ${target}; update ak-render` };
  let document: Record<string, unknown> = structuredClone(value);
  for (let version = from; version < target; version += 1) {
    const step = migrations[version];
    if (!step) return { ok: false, message: `no migration from version ${version}` };
    document = { ...step(document), version: version + 1 };
  }
  return { ok: true, document, from };
}
