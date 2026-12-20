/**
 * Browser-local drafts and named snapshots for an editable page.
 *
 * Three kinds of state stay apart:
 *
 * - **Undo** lives in the editor and dies with the tab.
 * - **Drafts** are one record per tab session, rewritten as the person types,
 *   so a crash or a reload can recover unsaved work. A draft never updates
 *   the file it came from, and one tab never overwrites another tab's draft.
 * - **Snapshots** are named, immutable revisions (`RevisionMeta`: parent
 *   revision, `specHash` content hash, actor, timestamp). They are added,
 *   never rewritten or pruned. Large embedded media (`data:` URIs) are
 *   stored once, by content, in a separate asset table and referenced by
 *   JSON Pointer, so a snapshot recovers its media even after the current
 *   document deleted it, and history never feeds back into compiler input.
 *
 * Storage is a small key-value seam (`LocalBackend`): IndexedDB in the page,
 * memory in tests and when the browser refuses storage. Browser-safe: no
 * Node built-ins.
 */

import { stableHash } from '../hash.js';
import { canonicalStringify, isPlainObject, type JsonValue } from '../json.js';
import { specHash } from '../spec/spec-hash.js';
import { revisionIdOf } from './document-identity.js';
import type { DocumentActor, RevisionMeta } from './document-types.js';

export type LocalStoreName = 'drafts' | 'snapshots' | 'assets';

export interface StorageEstimate {
  usage?: number;
  quota?: number;
  persisted?: boolean;
}

/** The storage seam. `add` must fail (reject) when the key already exists. */
export interface LocalBackend {
  readonly kind: 'indexeddb' | 'memory';
  get(store: LocalStoreName, key: string): Promise<unknown>;
  put(store: LocalStoreName, key: string, value: unknown): Promise<void>;
  add(store: LocalStoreName, key: string, value: unknown): Promise<void>;
  delete(store: LocalStoreName, key: string): Promise<void>;
  list(store: LocalStoreName, prefix: string): Promise<Array<{ key: string; value: unknown }>>;
  estimate?(): Promise<StorageEstimate>;
}

/** A backend in memory: the fallback when the browser refuses storage, and the test double. */
export function createMemoryBackend(): LocalBackend {
  const stores = new Map<LocalStoreName, Map<string, string>>();
  const table = (name: LocalStoreName) => {
    let found = stores.get(name);
    if (found === undefined) {
      found = new Map();
      stores.set(name, found);
    }
    return found;
  };
  return {
    kind: 'memory',
    async get(store, key) {
      const raw = table(store).get(key);
      return raw === undefined ? undefined : JSON.parse(raw);
    },
    async put(store, key, value) {
      table(store).set(key, JSON.stringify(value));
    },
    async add(store, key, value) {
      if (table(store).has(key)) throw namedError('ConstraintError', `key exists: ${key}`);
      table(store).set(key, JSON.stringify(value));
    },
    async delete(store, key) {
      table(store).delete(key);
    },
    async list(store, prefix) {
      return [...table(store).entries()]
        .filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, raw]) => ({ key, value: JSON.parse(raw) }));
    },
  };
}

export function namedError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

/** Why storage failed, in the words the status line uses. */
export function storageFailure(error: unknown): 'quota' | 'blocked' | 'error' {
  const name = error instanceof Error || isPlainObject(error) ? String((error as Error).name) : '';
  if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') return 'quota';
  if (name === 'SecurityError' || name === 'InvalidStateError' || name === 'UnknownError') {
    return 'blocked';
  }
  return 'error';
}

// --- drafts ----------------------------------------------------------------

export const DRAFT_FORMAT = 'ak-draft/1';

export interface DraftRecord {
  format: typeof DRAFT_FORMAT;
  key: string;
  documentId: string;
  /** Where the page was opened (path without query or fragment). */
  location: string;
  /** The tab session that wrote it. */
  session: string;
  /** `specHash` of the file's spec the draft was made on. */
  baseHash: string;
  /** `specHash` of the draft's spec. */
  hash: string;
  spec: JsonValue;
  /** ISO timestamp of the write. */
  savedAt: string;
  /** Hash of every field above: a torn or edited record does not verify. */
  checksum: string;
}

export function draftKeyOf(documentId: string, location: string, session: string): string {
  return `${documentId}|${location}|${session}`;
}

function draftChecksum(record: Omit<DraftRecord, 'checksum'>): string {
  return `c-${stableHash(canonicalStringify(record as unknown as JsonValue))}`;
}

export function encodeDraft(
  fields: Omit<DraftRecord, 'format' | 'key' | 'hash' | 'checksum'>,
): DraftRecord {
  const body = {
    format: DRAFT_FORMAT,
    key: draftKeyOf(fields.documentId, fields.location, fields.session),
    documentId: fields.documentId,
    location: fields.location,
    session: fields.session,
    baseHash: fields.baseHash,
    hash: specHash(fields.spec),
    spec: fields.spec,
    savedAt: fields.savedAt,
  } as const;
  return { ...body, checksum: draftChecksum(body) };
}

/** A stored draft, verified; anything else is reported as unreadable, never loaded. */
export function decodeDraft(value: unknown): { ok: true; draft: DraftRecord } | { ok: false } {
  if (!isPlainObject(value) || value.format !== DRAFT_FORMAT) return { ok: false };
  const strings = [
    'key',
    'documentId',
    'location',
    'session',
    'baseHash',
    'hash',
    'savedAt',
    'checksum',
  ];
  if (!strings.every((field) => typeof value[field] === 'string')) return { ok: false };
  if (!isPlainObject(value.spec)) return { ok: false };
  const { checksum, ...body } = value as unknown as DraftRecord;
  try {
    if (draftChecksum(body) !== checksum) return { ok: false };
    if (specHash(body.spec) !== body.hash) return { ok: false };
  } catch {
    return { ok: false };
  }
  return { ok: true, draft: value as unknown as DraftRecord };
}

export type DraftRelation =
  /** Made in this file, on the content the file holds now. */
  | 'current'
  /** Made in this file, but the file changed since (stale base hash). */
  | 'stale'
  /** Made in another copy of the same document (another path). */
  | 'other-copy';

export interface FoundDraft {
  draft: DraftRecord;
  relation: DraftRelation;
}

export interface DraftScan {
  /** Drafts that hold work the file does not, newest first. */
  drafts: FoundDraft[];
  /** Records that failed verification. They are kept, never loaded or deleted. */
  unreadable: string[];
}

/** Every draft of a document, classified against the page that is open now. */
export async function scanDrafts(
  backend: LocalBackend,
  page: { documentId: string; location: string; baseHash: string; session?: string },
): Promise<DraftScan> {
  const entries = await backend.list('drafts', `${page.documentId}|`);
  const drafts: FoundDraft[] = [];
  const unreadable: string[] = [];
  for (const { key, value } of entries) {
    const decoded = decodeDraft(value);
    if (!decoded.ok || decoded.draft.key !== key || decoded.draft.documentId !== page.documentId) {
      unreadable.push(key);
      continue;
    }
    const draft = decoded.draft;
    if (draft.session === page.session) continue;
    // A draft equal to the file holds no unsaved work.
    if (draft.hash === page.baseHash) continue;
    const relation: DraftRelation =
      draft.location !== page.location
        ? 'other-copy'
        : draft.baseHash === page.baseHash
          ? 'current'
          : 'stale';
    drafts.push({ draft, relation });
  }
  const rank: Record<DraftRelation, number> = { current: 0, stale: 1, 'other-copy': 2 };
  drafts.sort(
    (a, b) =>
      rank[a.relation] - rank[b.relation] ||
      (a.draft.savedAt < b.draft.savedAt ? 1 : a.draft.savedAt > b.draft.savedAt ? -1 : 0),
  );
  return { drafts, unreadable };
}

// --- snapshots ---------------------------------------------------------------

export const SNAPSHOT_FORMAT = 'ak-snapshot/1';
export const ASSET_FORMAT = 'ak-asset/1';
/** Strings of at least this length that start with `data:` are stored once, as assets. */
export const ASSET_MIN_LENGTH = 128;

export interface SnapshotMeta extends RevisionMeta {
  /** The name the person gave it. */
  name: string;
  /** Asset keys it references. */
  assets: string[];
}

interface AssetRef {
  pointer: string;
  asset: string;
}

interface SnapshotRecord {
  format: typeof SNAPSHOT_FORMAT;
  meta: SnapshotMeta;
  /** The spec with every asset string emptied; `refs` put them back. */
  spec: JsonValue;
  refs: AssetRef[];
}

interface AssetRecord {
  format: typeof ASSET_FORMAT;
  data: string;
}

export type SnapshotErrorCode = 'REVISION_CONFLICT' | 'NOT_FOUND' | 'CORRUPT' | 'STORAGE';

export interface SnapshotError {
  ok: false;
  code: SnapshotErrorCode;
  message: string;
  head?: SnapshotMeta;
  reason?: 'quota' | 'blocked' | 'error';
}

function pointerToken(key: string): string {
  return key.replaceAll('~', '~0').replaceAll('/', '~1');
}

/** The spec without its large `data:` strings, and where they were. */
export function extractAssets(spec: JsonValue): {
  spec: JsonValue;
  refs: Array<{ pointer: string; data: string }>;
} {
  const refs: Array<{ pointer: string; data: string }> = [];
  const walk = (value: JsonValue, pointer: string): JsonValue => {
    if (typeof value === 'string') {
      if (value.length >= ASSET_MIN_LENGTH && value.startsWith('data:')) {
        refs.push({ pointer, data: value });
        return '';
      }
      return value;
    }
    if (Array.isArray(value)) return value.map((item, index) => walk(item, `${pointer}/${index}`));
    if (value !== null && typeof value === 'object') {
      const out: Record<string, JsonValue> = {};
      for (const [key, child] of Object.entries(value)) {
        out[key] = walk(child, `${pointer}/${pointerToken(key)}`);
      }
      return out;
    }
    return value;
  };
  return { spec: walk(spec, ''), refs };
}

function setAt(root: JsonValue, pointer: string, value: string): boolean {
  const tokens = pointer
    .split('/')
    .slice(1)
    .map((token) => token.replaceAll('~1', '/').replaceAll('~0', '~'));
  let node: unknown = root;
  for (let index = 0; index < tokens.length - 1; index += 1) {
    const token = tokens[index] as string;
    if (Array.isArray(node)) node = node[Number(token)];
    else if (isPlainObject(node)) node = node[token];
    else return false;
  }
  const last = tokens.at(-1);
  if (last === undefined) return false;
  if (Array.isArray(node)) node[Number(last)] = value;
  else if (isPlainObject(node)) node[last] = value;
  else return false;
  return true;
}

function assetKeyOf(data: string, salt = 0): string {
  return `a-${stableHash(`${salt}|${data}`)}-${data.length.toString(36)}`;
}

function isSnapshotRecord(value: unknown): value is SnapshotRecord {
  if (!isPlainObject(value) || value.format !== SNAPSHOT_FORMAT) return false;
  const meta = value.meta;
  return (
    isPlainObject(meta) &&
    typeof meta.id === 'string' &&
    typeof meta.hash === 'string' &&
    typeof meta.at === 'string' &&
    typeof meta.name === 'string' &&
    Array.isArray(meta.assets) &&
    Array.isArray(value.refs) &&
    isPlainObject(value.spec)
  );
}

function snapshotKeyOf(documentId: string, revision: string): string {
  return `${documentId}|${revision}`;
}

function newestFirst(a: SnapshotMeta, b: SnapshotMeta): number {
  if (a.at !== b.at) return a.at < b.at ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

export interface SnapshotList {
  /** Newest first. */
  snapshots: SnapshotMeta[];
  /** The newest snapshot no other snapshot names as its parent. */
  head: SnapshotMeta | null;
  unreadable: string[];
}

export async function listSnapshots(
  backend: LocalBackend,
  documentId: string,
): Promise<SnapshotList> {
  const entries = await backend.list('snapshots', `${documentId}|`);
  const snapshots: SnapshotMeta[] = [];
  const unreadable: string[] = [];
  for (const { key, value } of entries) {
    if (isSnapshotRecord(value) && value.meta.documentId === documentId) {
      snapshots.push({ ...value.meta, assets: [...value.meta.assets] });
    } else unreadable.push(key);
  }
  snapshots.sort(newestFirst);
  const parents = new Set(snapshots.map((meta) => meta.parent));
  const head = snapshots.find((meta) => !parents.has(meta.id)) ?? null;
  return { snapshots, head, unreadable };
}

export interface CreateSnapshotRequest {
  documentId: string;
  /** The head the caller saw; null when it saw no snapshot. */
  baseRevision: string | null;
  spec: JsonValue;
  name: string;
  actor: DocumentActor;
  at: string;
  specVersion?: number;
}

export type CreateSnapshotResult =
  | { ok: true; snapshot: SnapshotMeta; unchanged: boolean }
  | SnapshotError;

/**
 * Add an immutable snapshot on `baseRevision`. A different head refuses with
 * `REVISION_CONFLICT` (another tab added one meanwhile); content equal to the
 * head writes nothing. Assets are written before the snapshot, so a write
 * cut short never leaves a snapshot without its media.
 */
export async function createSnapshot(
  backend: LocalBackend,
  request: CreateSnapshotRequest,
): Promise<CreateSnapshotResult> {
  try {
    const { head } = await listSnapshots(backend, request.documentId);
    if ((head?.id ?? null) !== request.baseRevision) {
      return {
        ok: false,
        code: 'REVISION_CONFLICT',
        message: 'another snapshot was saved meanwhile',
        ...(head === null ? {} : { head }),
      };
    }
    const hash = specHash(request.spec);
    if (head !== null && head.hash === hash) return { ok: true, snapshot: head, unchanged: true };

    const extracted = extractAssets(request.spec);
    const refs: AssetRef[] = [];
    for (const { pointer, data } of extracted.refs) {
      refs.push({ pointer, asset: await storeAsset(backend, data) });
    }
    const id = revisionIdOf({
      documentId: request.documentId,
      parent: request.baseRevision,
      hash,
      actor: request.actor,
      at: request.at,
    });
    const meta: SnapshotMeta = {
      id,
      documentId: request.documentId,
      parent: request.baseRevision,
      hash,
      specVersion:
        request.specVersion ??
        (isPlainObject(request.spec) && typeof request.spec.version === 'number'
          ? request.spec.version
          : 1),
      actor: { ...request.actor },
      at: request.at,
      name: request.name.trim().slice(0, 120),
      assets: [...new Set(refs.map((ref) => ref.asset))].sort(),
    };
    const record: SnapshotRecord = { format: SNAPSHOT_FORMAT, meta, spec: extracted.spec, refs };
    await backend.add('snapshots', snapshotKeyOf(request.documentId, id), record);
    return { ok: true, snapshot: meta, unchanged: false };
  } catch (error) {
    return {
      ok: false,
      code: 'STORAGE',
      message: error instanceof Error ? error.message : 'storage failed',
      reason: storageFailure(error),
    };
  }
}

/** Store `data` once; an existing identical asset is reused. */
async function storeAsset(backend: LocalBackend, data: string): Promise<string> {
  for (let salt = 0; salt < 8; salt += 1) {
    const key = assetKeyOf(data, salt);
    const existing = await backend.get('assets', key);
    if (existing === undefined) {
      try {
        await backend.add('assets', key, { format: ASSET_FORMAT, data } satisfies AssetRecord);
        return key;
      } catch (error) {
        // Another tab stored it a moment ago: check what it wrote.
        if ((error as Error).name !== 'ConstraintError') throw error;
        const raced = await backend.get('assets', key);
        if (isPlainObject(raced) && raced.data === data) return key;
        continue;
      }
    }
    if (isPlainObject(existing) && existing.data === data) return key;
    // A hash collision with different bytes: try the next salt.
  }
  throw namedError('UnknownError', 'could not store an asset');
}

export type LoadSnapshotResult =
  | { ok: true; snapshot: SnapshotMeta; spec: JsonValue }
  | SnapshotError;

/** A snapshot's full spec with its media put back, verified against its hash. */
export async function loadSnapshot(
  backend: LocalBackend,
  documentId: string,
  revision: string,
): Promise<LoadSnapshotResult> {
  try {
    const value = await backend.get('snapshots', snapshotKeyOf(documentId, revision));
    if (value === undefined)
      return { ok: false, code: 'NOT_FOUND', message: `no snapshot ${revision}` };
    if (!isSnapshotRecord(value))
      return { ok: false, code: 'CORRUPT', message: 'unreadable snapshot' };
    const spec = structuredClone(value.spec);
    for (const ref of value.refs) {
      const asset = await backend.get('assets', ref.asset);
      if (
        !isPlainObject(asset) ||
        asset.format !== ASSET_FORMAT ||
        typeof asset.data !== 'string'
      ) {
        return { ok: false, code: 'CORRUPT', message: `missing media ${ref.asset}` };
      }
      if (!setAt(spec, ref.pointer, asset.data)) {
        return { ok: false, code: 'CORRUPT', message: `bad media reference ${ref.pointer}` };
      }
    }
    if (specHash(spec) !== value.meta.hash) {
      return { ok: false, code: 'CORRUPT', message: 'snapshot content does not match its hash' };
    }
    return { ok: true, snapshot: { ...value.meta, assets: [...value.meta.assets] }, spec };
  } catch (error) {
    return {
      ok: false,
      code: 'STORAGE',
      message: error instanceof Error ? error.message : 'storage failed',
      reason: storageFailure(error),
    };
  }
}

export type RestoreResult =
  | {
      ok: true;
      /** The restored content, to load into the editor. */
      spec: JsonValue;
      /** The snapshot that keeps the work in progress, when it differed from history. */
      kept: SnapshotMeta | null;
      /** The new revision recording the restore; null when it equals the head. */
      restored: SnapshotMeta | null;
    }
  | SnapshotError;

/**
 * Restore a snapshot without losing anything: the work in progress is kept as
 * its own snapshot first, then the restored content is recorded as a new
 * revision on top of the head. History is only ever appended to.
 */
export async function restoreSnapshot(
  backend: LocalBackend,
  request: {
    documentId: string;
    revision: string;
    /** The content open in the editor now. */
    current: JsonValue;
    actor: DocumentActor;
    at: string;
    keptName: string;
    restoredName: string;
  },
): Promise<RestoreResult> {
  const target = await loadSnapshot(backend, request.documentId, request.revision);
  if (!target.ok) return target;
  let list = await listSnapshots(backend, request.documentId);
  let kept: SnapshotMeta | null = null;
  const currentHash = specHash(request.current);
  if (currentHash !== target.snapshot.hash && currentHash !== list.head?.hash) {
    const saved = await createSnapshot(backend, {
      documentId: request.documentId,
      baseRevision: list.head?.id ?? null,
      spec: request.current,
      name: request.keptName,
      actor: request.actor,
      at: request.at,
    });
    if (!saved.ok) return saved;
    kept = saved.snapshot;
    list = await listSnapshots(backend, request.documentId);
  }
  const recorded = await createSnapshot(backend, {
    documentId: request.documentId,
    baseRevision: list.head?.id ?? null,
    spec: target.spec,
    name: request.restoredName,
    actor: request.actor,
    // Strictly after the kept snapshot, so the order of the two is stable.
    at: kept === null ? request.at : laterThan(request.at),
  });
  if (!recorded.ok) return recorded;
  return {
    ok: true,
    spec: target.spec,
    kept,
    restored: recorded.unchanged ? null : recorded.snapshot,
  };
}

function laterThan(at: string): string {
  const time = Date.parse(at);
  return Number.isNaN(time) ? at : new Date(time + 1).toISOString();
}

// --- portable history --------------------------------------------------------

export const HISTORY_FORMAT = 'ak-history/1';

export interface PortableHistory {
  format: typeof HISTORY_FORMAT;
  documentId: string;
  /** Snapshot records as stored, oldest first. */
  snapshots: JsonValue[];
  /** Media the snapshots reference, by asset key. */
  assets: Record<string, string>;
}

/** Every snapshot of a document with its media, for an editable export that opted in. */
export async function exportHistory(
  backend: LocalBackend,
  documentId: string,
): Promise<PortableHistory> {
  const entries = await backend.list('snapshots', `${documentId}|`);
  const records = entries
    .map((entry) => entry.value)
    .filter(isSnapshotRecord)
    .filter((record) => record.meta.documentId === documentId)
    .sort((a, b) => -newestFirst(a.meta, b.meta));
  const assets: Record<string, string> = {};
  for (const key of [
    ...new Set(records.flatMap((record) => record.refs.map((ref) => ref.asset))),
  ].sort()) {
    const asset = await backend.get('assets', key);
    if (isPlainObject(asset) && asset.format === ASSET_FORMAT && typeof asset.data === 'string') {
      assets[key] = asset.data;
    }
  }
  return {
    format: HISTORY_FORMAT,
    documentId,
    snapshots: records as unknown as JsonValue[],
    assets,
  };
}

export interface ImportResult {
  imported: number;
  /** Already present (same revision id). */
  existing: number;
  /** Records that did not verify (shape, media or content hash); never stored. */
  rejected: number;
}

/**
 * Add the snapshots of a portable history that verify, each with its own
 * media, to this browser. Existing revisions are kept as they are: import
 * only ever adds.
 */
export async function importHistory(
  backend: LocalBackend,
  documentId: string,
  input: unknown,
): Promise<ImportResult> {
  const result: ImportResult = { imported: 0, existing: 0, rejected: 0 };
  if (
    !isPlainObject(input) ||
    input.format !== HISTORY_FORMAT ||
    input.documentId !== documentId ||
    !Array.isArray(input.snapshots) ||
    !isPlainObject(input.assets)
  ) {
    return result;
  }
  const assets = input.assets as Record<string, unknown>;
  for (const record of input.snapshots) {
    if (!isSnapshotRecord(record) || record.meta.documentId !== documentId) {
      result.rejected += 1;
      continue;
    }
    // Verify before storing: the content must match its hash with its media.
    const spec = structuredClone(record.spec);
    let ok = true;
    for (const ref of record.refs) {
      const data = assets[ref.asset];
      if (
        typeof data !== 'string' ||
        assetKeyOf(data) !== ref.asset ||
        !setAt(spec, ref.pointer, data)
      ) {
        ok = false;
        break;
      }
    }
    if (!ok || specHash(spec) !== record.meta.hash) {
      result.rejected += 1;
      continue;
    }
    const key = snapshotKeyOf(documentId, record.meta.id);
    if ((await backend.get('snapshots', key)) !== undefined) {
      result.existing += 1;
      continue;
    }
    for (const ref of record.refs) {
      const data = assets[ref.asset] as string;
      const existing = await backend.get('assets', ref.asset);
      if (existing === undefined) {
        await backend.add('assets', ref.asset, {
          format: ASSET_FORMAT,
          data,
        } satisfies AssetRecord);
      } else if (!isPlainObject(existing) || existing.data !== data) {
        ok = false;
      }
    }
    if (!ok) {
      result.rejected += 1;
      continue;
    }
    await backend.add('snapshots', key, record);
    result.imported += 1;
  }
  return result;
}
