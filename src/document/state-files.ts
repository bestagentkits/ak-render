/**
 * The shapes of the JSON the file store keeps beside a document. The files are
 * ordinary files that anything can damage, so each is checked before use and
 * one that does not fit is treated as unreadable, never as data.
 */

import { isPlainObject } from '../json.js';
import { isDocumentId } from './document-identity.js';

const texts = (value: Record<string, unknown>, ...keys: string[]): boolean =>
  keys.every((key) => typeof value[key] === 'string');
const optional = (value: unknown, check: (given: unknown) => boolean): boolean =>
  value === undefined || check(value);

/** A revision record, apart from its `format`. */
export function isRevisionShape(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  const { meta, spec, fileSha256, idempotency, layout } = value as Record<string, unknown>;
  if (!isPlainObject(meta) || !isPlainObject(spec) || typeof fileSha256 !== 'string') return false;
  const fields = meta as Record<string, unknown>;
  return (
    texts(fields, 'id', 'hash', 'at') &&
    isDocumentId(fields.documentId) &&
    (fields.parent === null || typeof fields.parent === 'string') &&
    typeof fields.specVersion === 'number' &&
    isPlainObject(fields.actor) &&
    texts(fields.actor as Record<string, unknown>, 'kind') &&
    optional(fields.message, (given) => typeof given === 'string') &&
    optional(
      idempotency,
      (given) =>
        isPlainObject(given) && texts(given as Record<string, unknown>, 'key', 'fingerprint'),
    ) &&
    optional(layout, isPlainObject)
  );
}

/** The note a save leaves until the file holds its revision. */
export function isPendingSave(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  const { revision, before } = value as Record<string, unknown>;
  return typeof revision === 'string' && (before === null || typeof before === 'string');
}

/** The note a move leaves until the history has followed the file. */
export function isMoveJournal(value: unknown): boolean {
  return isPlainObject(value) && texts(value as Record<string, unknown>, 'from', 'to');
}

/** The value of `bytes` when it is JSON of that shape. */
export function readState<T>(bytes: Buffer, fits: (value: unknown) => boolean): T | undefined {
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    return fits(value) ? (value as T) : undefined;
  } catch {
    return undefined;
  }
}
