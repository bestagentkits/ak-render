/**
 * What a history needs from each revision record, so that a save does not
 * parse all of them again. An entry is used only while the record still has
 * the bytes it was read from, so damage is found exactly as it would be
 * without the index. The index is a cache: one that does not check out is
 * ignored and rebuilt.
 */

import { isPlainObject } from '../json.js';
import type { RevisionMeta } from './document-types.js';
import { fileSha } from './file-store-fs.js';

export interface RecordSummary {
  meta: RevisionMeta;
  /** Every block id the revision holds. */
  blocks: string[];
  idempotency?: { key: string; fingerprint: string };
  layout?: { backup?: string };
}

/** Record file name to the SHA-256 of its bytes and what they hold. */
export type RecordIndex = Record<string, [string, RecordSummary]>;

const FORMAT = 'ak-doc-index/1';

export function writeIndexText(records: RecordIndex): string {
  const body = JSON.stringify(records);
  return `${JSON.stringify({ format: FORMAT, sha256: fileSha(body), records })}\n`;
}

export function readIndexText(text: string | undefined): RecordIndex {
  if (text === undefined) return {};
  try {
    const value: unknown = JSON.parse(text);
    if (!isPlainObject(value)) return {};
    const { format, sha256, records } = value as Record<string, unknown>;
    // The checksum covers what this code wrote, so the shape needs no re-check.
    return format === FORMAT &&
      isPlainObject(records) &&
      sha256 === fileSha(JSON.stringify(records))
      ? (records as RecordIndex)
      : {};
  } catch {
    return {};
  }
}
