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
 *   never rewritten or pruned.
 *
 * Large embedded media (`data:` URIs anywhere, and the base64 `data` of the
 * root `assets` map that blocks reference as `asset:<id>`) are stored once,
 * by content, in a separate asset table and referenced by JSON Pointer, from
 * drafts and snapshots alike. A draft rewritten after every pause in typing
 * therefore never copies the media again, a snapshot recovers its media even
 * after the current document deleted it, and history never feeds back into
 * compiler input. Media no record names any more are reclaimed by
 * `reclaimMedia` (`media-reclaim.ts`); every media write holds the media lock
 * (`withMediaLock`) so cleanup never races it.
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
  /**
   * Delete a row only if `matches` accepts what it holds, reading and deleting
   * in one step no other writer can enter. False when the row is kept.
   */
  deleteIf?(
    store: LocalStoreName,
    key: string,
    matches: (value: unknown) => boolean,
  ): Promise<boolean>;
  estimate?(): Promise<StorageEstimate>;
  /**
   * Run `task` while no other holder of `name` runs, across every tab of the
   * origin where the backend can (Web Locks in the page). Snapshot writes use
   * it to check the head and add on top of it as one step. A backend without
   * it may let two tabs fork history; `listSnapshots` then lists both heads.
   */
  exclusive?<T>(name: string, task: () => Promise<T>): Promise<T>;
  /**
   * `exclusive` holds every writer of this storage, not only this tab's: Web
   * Locks in the page, or a memory backend that only one realm can reach.
   * Reclaiming unused media (`reclaimMedia`) runs only where this is true.
   */
  readonly sharedLock?: boolean;
  /** Keys only, without reading the values (media can be large). */
  keys?(store: LocalStoreName, prefix: string): Promise<string[]>;
}

/** A mutex per name for one JavaScript realm. */
export function createLocalMutex(): <T>(name: string, task: () => Promise<T>) => Promise<T> {
  const tails = new Map<string, Promise<unknown>>();
  return (name, task) => {
    const previous = tails.get(name) ?? Promise.resolve();
    const next = previous.then(task, task);
    const tail = next.catch(() => undefined);
    tails.set(name, tail);
    void tail.then(() => {
      if (tails.get(name) === tail) tails.delete(name);
    });
    return next;
  };
}

/** A backend in memory: the fallback when the browser refuses storage, and the test double. */
export function createMemoryBackend(): LocalBackend {
  const exclusive = createLocalMutex();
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
    exclusive,
    sharedLock: true,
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
    async deleteIf(store, key, matches) {
      const raw = table(store).get(key);
      if (raw === undefined) return true;
      if (!matches(JSON.parse(raw))) return false;
      table(store).delete(key);
      return true;
    },
    async keys(store, prefix) {
      return [...table(store).keys()].filter((key) => key.startsWith(prefix)).sort();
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

/**
 * A draft as the recovery card sees it: `spec` is the full content with its
 * media put back. In storage the media are replaced by `refs` into the asset
 * table (see `writeDraft`).
 */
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
  /** The owner's revision id of that spec, when a program owns the document. */
  base?: string;
  /** `specHash` of the draft's spec. */
  hash: string;
  spec: JsonValue;
  /** Where the stored record's media live in the asset table; empty once read back. */
  refs: AssetRef[];
  /**
   * The content had problems to fix (an emptied required field) when it was
   * written. It is kept so no work is lost, but it is never saved or
   * published until the problems are fixed in the editor.
   */
  invalid: boolean;
  /** ISO timestamp of the write. */
  savedAt: string;
  /** The file's name as the app that owns it gave it, when there is one. */
  name?: string;
  /** Hash of every field above: a torn or edited record does not verify. */
  checksum: string;
}

export function draftKeyOf(documentId: string, location: string, session: string): string {
  return `${documentId}|${location}|${session}`;
}

function draftChecksum(record: Omit<DraftRecord, 'checksum'>): string {
  return `c-${stableHash(canonicalStringify(record as unknown as JsonValue))}`;
}

export type DraftFields = Omit<
  DraftRecord,
  'format' | 'key' | 'hash' | 'checksum' | 'refs' | 'invalid'
> & { invalid?: boolean };

/**
 * A draft record with its media inline (`refs` empty). `writeDraft` stores
 * the media apart instead; `hash` is always the hash of the full content.
 */
export function encodeDraft(
  fields: DraftFields,
  stored?: { spec: JsonValue; refs: AssetRef[]; hash: string },
): DraftRecord {
  const body = {
    format: DRAFT_FORMAT,
    key: draftKeyOf(fields.documentId, fields.location, fields.session),
    documentId: fields.documentId,
    location: fields.location,
    session: fields.session,
    baseHash: fields.baseHash,
    ...(fields.base === undefined ? {} : { base: fields.base }),
    hash: stored?.hash ?? specHash(fields.spec),
    spec: stored?.spec ?? fields.spec,
    refs: stored?.refs ?? [],
    invalid: fields.invalid === true,
    savedAt: fields.savedAt,
    ...(fields.name === undefined ? {} : { name: fields.name }),
  } as const;
  return { ...body, checksum: draftChecksum(body as unknown as Omit<DraftRecord, 'checksum'>) };
}

/**
 * Store a draft with its media in the asset table, once by content: a media
 * file already stored (by an earlier draft write, another tab or a snapshot)
 * is not written again, so rewriting a draft after every pause in typing
 * writes only the text around the media.
 */
export async function writeDraft(
  backend: LocalBackend,
  fields: DraftFields,
  hash?: string,
): Promise<DraftRecord> {
  return withMediaLock(backend, async () => {
    const stored = await storeMedia(backend, fields.spec);
    const record = encodeDraft(fields, {
      spec: stored.spec,
      refs: stored.refs,
      hash: hash ?? specHash(fields.spec),
    });
    await backend.put('drafts', record.key, record);
    await confirmMedia(backend, fields.spec, record.refs);
    return record;
  });
}

/**
 * A stored draft's record verified by its checksum (shape only: media stay
 * referenced). `readDraft` puts the media back and checks the content hash.
 */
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
  if (!isPlainObject(value.spec) || typeof value.invalid !== 'boolean') return { ok: false };
  if (value.name !== undefined && typeof value.name !== 'string') return { ok: false };
  if (value.base !== undefined && typeof value.base !== 'string') return { ok: false };
  if (!Array.isArray(value.refs) || !value.refs.every(isAssetRef)) return { ok: false };
  const { checksum, ...body } = value as unknown as DraftRecord;
  try {
    if (draftChecksum(body) !== checksum) return { ok: false };
    if (body.refs.length === 0 && specHash(body.spec) !== body.hash) return { ok: false };
  } catch {
    return { ok: false };
  }
  return { ok: true, draft: value as unknown as DraftRecord };
}

/** A stored draft with its media put back, verified against its content hash. */
export async function readDraft(
  backend: LocalBackend,
  value: unknown,
): Promise<{ ok: true; draft: DraftRecord } | { ok: false }> {
  const decoded = decodeDraft(value);
  if (!decoded.ok) return decoded;
  const draft = decoded.draft;
  if (draft.refs.length === 0) return decoded;
  const spec = await hydrate(backend, draft.spec, draft.refs);
  if (!spec.ok || specHash(spec.spec) !== draft.hash) return { ok: false };
  return { ok: true, draft: { ...draft, spec: spec.spec, refs: [] } };
}

export type DraftRelation =
  /** Made in this file, on the content the file holds now. */
  | 'current'
  /** Made in this file, but the file changed since (stale base hash). */
  | 'stale'
  /** Made in another copy of the same document (another path). */
  | 'other-copy'
  /** Made in another document, whose file is gone, on what this one holds. */
  | 'gone'
  /** Made in an exported copy whose history was set aside: never restored into a file. */
  | 'retired';

export interface FoundDraft {
  draft: DraftRecord;
  relation: DraftRelation;
  /** For `gone` and `retired`: the file the words were typed in. */
  from?: string;
}

/** A document whose file is no longer on disk, as its drafts are filed. */
export interface GoneDocument {
  documentId: string;
  location: string;
  /** Its file name, for the person. */
  from: string;
  /** An exported copy whose history was set aside, so nothing lists it any more. */
  retired?: boolean;
}

export interface DraftScan {
  /** Drafts that hold work the file does not, newest first. */
  drafts: FoundDraft[];
  /** Records that failed verification. They are kept, never loaded or deleted. */
  unreadable: string[];
}

export interface DraftPage {
  documentId: string;
  location: string;
  baseHash: string;
  session?: string;
  /**
   * Set by an app that owns the files, which gives each document a place of its
   * own. A draft kept there under an earlier history is then this document's,
   * and one of a deleted document may be offered to the same content.
   */
  studio?: { gone: readonly GoneDocument[]; name?: string };
}

/** Every draft of a document, classified against the page that is open now. */
export async function scanDrafts(backend: LocalBackend, page: DraftPage): Promise<DraftScan> {
  // Under the media lock, so cleanup never removes media between reading a
  // record and putting its media back.
  return withMediaLock(backend, () => scanDraftsNow(backend, page));
}

async function scanDraftsNow(backend: LocalBackend, page: DraftPage): Promise<DraftScan> {
  const own = `${page.documentId}|`;
  const entries = await backend.list('drafts', page.studio === undefined ? own : '');
  const drafts: FoundDraft[] = [];
  const unreadable: string[] = [];
  for (const { key, value } of entries) {
    const decoded = await readDraft(backend, value);
    const mine = key.startsWith(own);
    if (
      !decoded.ok ||
      decoded.draft.key !== key ||
      !key.startsWith(`${decoded.draft.documentId}|`)
    ) {
      if (mine) unreadable.push(key);
      continue;
    }
    const draft = decoded.draft;
    if (draft.session === page.session) continue;
    // A draft equal to the file holds no unsaved work.
    if (draft.hash === page.baseHash) continue;
    const here = draft.location === page.location;
    let gone: GoneDocument | undefined;
    if (!mine && !here) {
      // Another document's: only offered, and only on the very same content.
      gone = page.studio?.gone.find(
        (item) => item.documentId === draft.documentId && item.location === draft.location,
      );
      if (gone === undefined) continue;
      // A set-aside copy has no entry of its own, so its name finds it too.
      const named = gone.retired === true && gone.from === page.studio?.name;
      if (!named && draft.baseHash !== page.baseHash) continue;
    }
    if (gone !== undefined) {
      const relation = gone.retired === true ? 'retired' : 'gone';
      drafts.push({ draft, relation, from: gone.from });
    } else {
      const relation: DraftRelation = !here
        ? 'other-copy'
        : draft.baseHash === page.baseHash
          ? 'current'
          : 'stale';
      drafts.push({ draft, relation });
    }
  }
  const rank: Record<DraftRelation, number> = {
    current: 0,
    stale: 1,
    'other-copy': 2,
    gone: 3,
    retired: 4,
  };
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
/**
 * Strings of at least this length are stored once, as assets, when they start
 * with `data:` or are the `data` of an entry of the root `assets` map.
 */
export const ASSET_MIN_LENGTH = 128;
const ASSET_DATA_POINTER = /^\/assets\/[^/]+\/data$/u;

export interface SnapshotMeta extends RevisionMeta {
  /** What the content was built on; older snapshots record neither. */
  baseHash?: string;
  base?: string;
  /** The name the person gave it. */
  name: string;
  /** Asset keys it references. */
  assets: string[];
}

export interface AssetRef {
  pointer: string;
  asset: string;
}

function isAssetRef(value: unknown): value is AssetRef {
  return (
    isPlainObject(value) && typeof value.pointer === 'string' && typeof value.asset === 'string'
  );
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

/**
 * The spec without its media strings, and where they were: large `data:`
 * URIs anywhere, and the base64 `data` of each entry of the root `assets`
 * map (`assets.<id>.data`, referenced from blocks as `asset:<id>`).
 */
export function extractAssets(spec: JsonValue): {
  spec: JsonValue;
  refs: Array<{ pointer: string; data: string }>;
} {
  const refs: Array<{ pointer: string; data: string }> = [];
  const walk = (value: JsonValue, pointer: string): JsonValue => {
    if (typeof value === 'string') {
      if (
        value.length >= ASSET_MIN_LENGTH &&
        (value.startsWith('data:') || ASSET_DATA_POINTER.test(pointer))
      ) {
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
  /**
   * Every snapshot no other names as its parent, newest first. More than one
   * means history forked: two tabs (or an imported history) added a snapshot
   * on the same parent. Nothing is lost; both branches stay listed.
   */
  heads: SnapshotMeta[];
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
  const heads = snapshots.filter((meta) => !parents.has(meta.id));
  return { snapshots, head: heads[0] ?? null, heads, unreadable };
}

/** What some content was built on: the file's spec and its owner's revision. */
export interface SnapshotBasis {
  baseHash: string;
  base?: string;
}

/**
 * The basis to give the editor when a snapshot is restored, `now` being the
 * open file's: undefined when the snapshot was built on exactly that. One that
 * recorded nothing is unknown, so a save asks before it replaces anything.
 */
export function snapshotBasis(
  recorded: SnapshotBasis | undefined,
  now: SnapshotBasis,
): SnapshotBasis | undefined {
  if (recorded === undefined) return { baseHash: 'unknown', base: 'unknown' };
  return recorded.baseHash === now.baseHash && recorded.base === now.base ? undefined : recorded;
}

/** The two basis fields of `from`, or nothing when it records none. */
function basisOf(
  from: { baseHash?: string; base?: string } | undefined,
): SnapshotBasis | undefined {
  if (from?.baseHash === undefined) return undefined;
  return { baseHash: from.baseHash, ...(from.base === undefined ? {} : { base: from.base }) };
}

export interface CreateSnapshotRequest {
  documentId: string;
  /** What `spec` was built on, when known. */
  baseHash?: string;
  base?: string;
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
 * cut short never leaves a snapshot without its media. Where the backend
 * offers `exclusive`, the head check and the write run as one step across
 * tabs, so two tabs cannot both add on the same head.
 */
export async function createSnapshot(
  backend: LocalBackend,
  request: CreateSnapshotRequest,
): Promise<CreateSnapshotResult> {
  try {
    const task = () => addSnapshot(backend, request);
    return await (backend.exclusive === undefined
      ? task()
      : backend.exclusive(`ak-render-snapshot:${request.documentId}`, task));
  } catch (error) {
    return storageError(error);
  }
}

async function addSnapshot(
  backend: LocalBackend,
  request: CreateSnapshotRequest,
): Promise<CreateSnapshotResult> {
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
  if (head !== null && head.hash === hash) {
    // Nothing to add, but the head must still load: store any media it lost.
    await keepMedia(backend, request.spec);
    return { ok: true, snapshot: head, unchanged: true };
  }

  return withMediaLock(backend, () => writeSnapshot(backend, request, hash));
}

async function writeSnapshot(
  backend: LocalBackend,
  request: CreateSnapshotRequest,
  hash: string,
): Promise<CreateSnapshotResult> {
  const extracted = await storeMedia(backend, request.spec);
  const refs = extracted.refs;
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
    ...basisOf(request),
    assets: [...new Set(refs.map((ref) => ref.asset))].sort(),
  };
  const record: SnapshotRecord = { format: SNAPSHOT_FORMAT, meta, spec: extracted.spec, refs };
  await backend.add('snapshots', snapshotKeyOf(request.documentId, id), record);
  await confirmMedia(backend, request.spec, refs);
  return { ok: true, snapshot: meta, unchanged: false };
}

/** The name of the cross-tab lock every writer of media and the cleanup hold. */
export const MEDIA_LOCK = 'ak-render-media';
/**
 * A counter in the asset table that cleanup raises before it deletes
 * anything. A tab that sees it change forgets which media it believed were
 * stored, so it never references media that cleanup removed meanwhile.
 * Keys that start with `~` are bookkeeping, never media.
 */
export const MEDIA_EPOCH_KEY = '~epoch';

/**
 * Run `task` holding the media lock: storing media and adding the record that
 * names them is one step, and cleanup (`reclaimMedia`) never runs inside it.
 * The asset table is shared by every document, so the lock is too.
 */
export function withMediaLock<T>(backend: LocalBackend, task: () => Promise<T>): Promise<T> {
  return backend.exclusive === undefined ? task() : backend.exclusive(MEDIA_LOCK, task);
}

/** The epoch this realm last saw, per backend. */
const seenEpochs = new WeakMap<LocalBackend, unknown>();

async function syncEpoch(backend: LocalBackend): Promise<void> {
  const epoch = await backend.get('assets', MEDIA_EPOCH_KEY);
  if (seenEpochs.has(backend) && seenEpochs.get(backend) === epoch) return;
  knownAssets.delete(backend);
  seenEpochs.set(backend, epoch);
}

/**
 * The spec with its media moved to the asset table, and the references to put
 * them back. Call it holding the media lock (`withMediaLock`) and add the
 * record that names the media before releasing it.
 */
export async function storeMedia(
  backend: LocalBackend,
  spec: JsonValue,
): Promise<{ spec: JsonValue; refs: AssetRef[] }> {
  await syncEpoch(backend);
  const extracted = extractAssets(spec);
  const refs: AssetRef[] = [];
  // One listing per save, never kept: storage can be cleared at any time.
  const stored = extracted.refs.length > 0 ? await storedKeys(backend) : undefined;
  for (const { pointer, data } of extracted.refs) {
    refs.push({ pointer, asset: await storeAsset(backend, data, stored) });
  }
  return { spec: extracted.spec, refs };
}

/** Every stored asset key, or undefined for a backend without `keys()`. */
async function storedKeys(backend: LocalBackend): Promise<Set<string> | undefined> {
  return backend.keys === undefined ? undefined : new Set(await backend.keys('assets', 'a-'));
}

async function hasAllMedia(backend: LocalBackend, refs: readonly AssetRef[]): Promise<boolean> {
  if (refs.length === 0) return true;
  const stored = await storedKeys(backend);
  for (const { asset } of refs) {
    if (!(await hasAsset(backend, asset, stored))) return false;
  }
  return true;
}

/**
 * Call after the record naming `refs` is written, holding the media lock.
 * Storing media and writing the record are separate transactions, so storage
 * cleared from outside in between leaves a record that cannot load: store the
 * media again, or fail. Rows removed after this check are only noticed by the
 * next save.
 */
async function confirmMedia(
  backend: LocalBackend,
  spec: JsonValue,
  refs: readonly AssetRef[],
): Promise<void> {
  if (await hasAllMedia(backend, refs)) return;
  await storeMedia(backend, spec);
  if (await hasAllMedia(backend, refs)) return;
  throw namedError('DataError', 'stored media were removed while saving');
}

/** Store again any media of `spec` that storage lost, for content a record already keeps. */
function keepMedia(backend: LocalBackend, spec: JsonValue): Promise<void> {
  return withMediaLock(backend, async () => {
    const { refs } = await storeMedia(backend, spec);
    await confirmMedia(backend, spec, refs);
  });
}

/**
 * `keepMedia` for a restore that relies on an earlier copy of the open content
 * instead of saving it: call it before the editor content is replaced.
 */
export async function keepCurrentMedia(
  backend: LocalBackend,
  current: JsonValue,
): Promise<{ ok: true } | SnapshotError> {
  try {
    await keepMedia(backend, current);
    return { ok: true };
  } catch (error) {
    return storageError(error);
  }
}

function storageError(error: unknown): SnapshotError {
  return {
    ok: false,
    code: 'STORAGE',
    message: error instanceof Error ? error.message : 'storage failed',
    reason: storageFailure(error),
  };
}

/** `spec` with the media of `refs` put back from the asset table. */
export async function hydrate(
  backend: LocalBackend,
  stripped: JsonValue,
  refs: readonly AssetRef[],
): Promise<{ ok: true; spec: JsonValue } | { ok: false; message: string }> {
  const spec = structuredClone(stripped);
  for (const ref of refs) {
    const asset = await backend.get('assets', ref.asset);
    if (!isPlainObject(asset) || asset.format !== ASSET_FORMAT || typeof asset.data !== 'string') {
      return { ok: false, message: `missing media ${ref.asset}` };
    }
    if (!setAt(spec, ref.pointer, asset.data)) {
      return { ok: false, message: `bad media reference ${ref.pointer}` };
    }
  }
  return { ok: true, spec };
}

/**
 * Asset keys this realm already stored or verified, per backend, so a draft
 * rewrite neither hashes nor reads back media it has seen; it only checks that
 * the key is still there. Bounded: the oldest entries go first, and a forgotten
 * one is only checked again.
 */
const knownAssets = new WeakMap<LocalBackend, Map<string, string>>();
/** Characters of media the cache may keep alive (about the largest spec's media). */
const KNOWN_ASSETS_MAX_CHARS = 40_000_000;

function remember(backend: LocalBackend, data: string, key: string): string {
  let known = knownAssets.get(backend);
  if (known === undefined) {
    known = new Map();
    knownAssets.set(backend, known);
  }
  known.delete(data);
  known.set(data, key);
  let chars = 0;
  for (const cached of known.keys()) chars += cached.length;
  for (const cached of known.keys()) {
    if (chars <= KNOWN_ASSETS_MAX_CHARS || known.size <= 1) break;
    chars -= cached.length;
    known.delete(cached);
  }
  return key;
}

/**
 * Whether the asset is still stored, by this save's key listing. The epoch
 * covers our own cleanup; storage can also be cleared from outside while the
 * page is open. A backend without `keys()` has to read the value to tell.
 */
async function hasAsset(
  backend: LocalBackend,
  key: string,
  stored: ReadonlySet<string> | undefined,
): Promise<boolean> {
  if (stored === undefined) return (await backend.get('assets', key)) !== undefined;
  return stored.has(key);
}

/** Store `data` once; an existing identical asset is reused. */
async function storeAsset(
  backend: LocalBackend,
  data: string,
  stored: ReadonlySet<string> | undefined,
): Promise<string> {
  const known = knownAssets.get(backend)?.get(data);
  if (known !== undefined && (await hasAsset(backend, known, stored))) return known;
  for (let salt = 0; salt < 8; salt += 1) {
    const key = assetKeyOf(data, salt);
    const existing = await backend.get('assets', key);
    if (existing === undefined) {
      try {
        await backend.add('assets', key, { format: ASSET_FORMAT, data } satisfies AssetRecord);
        return remember(backend, data, key);
      } catch (error) {
        // Another tab stored it a moment ago: check what it wrote.
        if ((error as Error).name !== 'ConstraintError') throw error;
        const raced = await backend.get('assets', key);
        if (isPlainObject(raced) && raced.data === data) return remember(backend, data, key);
        continue;
      }
    }
    if (isPlainObject(existing) && existing.data === data) return remember(backend, data, key);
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
    const hydrated = await hydrate(backend, value.spec, value.refs);
    if (!hydrated.ok) return { ok: false, code: 'CORRUPT', message: hydrated.message };
    const spec = hydrated.spec;
    if (specHash(spec) !== value.meta.hash) {
      return { ok: false, code: 'CORRUPT', message: 'snapshot content does not match its hash' };
    }
    return { ok: true, snapshot: { ...value.meta, assets: [...value.meta.assets] }, spec };
  } catch (error) {
    return storageError(error);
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
      /** What the restored content was built on, when it was recorded. */
      basis?: SnapshotBasis;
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
    /** What `current` was built on. */
    basis?: SnapshotBasis;
    actor: DocumentActor;
    at: string;
    keptName: string;
    restoredName: string;
  },
): Promise<RestoreResult> {
  try {
    return await restore(backend, request);
  } catch (error) {
    return storageError(error);
  }
}

async function restore(
  backend: LocalBackend,
  request: Parameters<typeof restoreSnapshot>[1],
): Promise<RestoreResult> {
  let list = await listSnapshots(backend, request.documentId);
  const currentHash = specHash(request.current);
  const wanted = list.snapshots.find((meta) => meta.id === request.revision);
  const targetHash = wanted?.hash;
  const recordedBasis = basisOf(wanted);
  const keep = () =>
    keepOpenContent(backend, {
      documentId: request.documentId,
      current: request.current,
      ...(request.basis === undefined ? {} : { basis: request.basis }),
      actor: request.actor,
      at: request.at,
      name: request.keptName,
      keptElsewhere: targetHash === undefined ? [] : [targetHash],
    });
  // Where the open content already counts as kept, its media are checked before
  // the target is read, which may be that very copy. Otherwise a target that
  // cannot be read adds nothing.
  const already = currentHash === targetHash || currentHash === list.head?.hash;
  let held = already ? await keep() : null;
  if (held !== null && !held.ok) return held;
  const target = await loadSnapshot(backend, request.documentId, request.revision);
  if (!target.ok) return target;
  held ??= await keep();
  if (!held.ok) return held;
  const { kept } = held;
  if (kept !== null) list = await listSnapshots(backend, request.documentId);
  const recorded = await createSnapshot(backend, {
    documentId: request.documentId,
    baseRevision: list.head?.id ?? null,
    spec: target.spec,
    name: request.restoredName,
    ...recordedBasis,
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
    ...(recordedBasis === undefined ? {} : { basis: recordedBasis }),
  };
}

/**
 * The step every restore takes before it replaces the open content. Content
 * already held, by the newest snapshot or by a copy named in `keptElsewhere`
 * (the file, the thing being restored), needs only its media checked; anything
 * else is added as a snapshot. A restore must not go on when this fails.
 */
export async function keepOpenContent(
  backend: LocalBackend,
  request: {
    documentId: string;
    current: JsonValue;
    basis?: SnapshotBasis;
    actor: DocumentActor;
    at: string;
    /** The name of the snapshot, if one is needed. */
    name: string;
    /** Hashes of content that is kept outside the snapshots. */
    keptElsewhere: readonly string[];
  },
): Promise<{ ok: true; kept: SnapshotMeta | null } | SnapshotError> {
  try {
    const { head } = await listSnapshots(backend, request.documentId);
    const hash = specHash(request.current);
    if (hash === head?.hash || request.keptElsewhere.includes(hash)) {
      const stored = await keepCurrentMedia(backend, request.current);
      return stored.ok ? { ok: true, kept: null } : stored;
    }
    const saved = await createSnapshot(backend, {
      documentId: request.documentId,
      baseRevision: head?.id ?? null,
      spec: request.current,
      ...basisOf(request.basis),
      name: request.name,
      actor: request.actor,
      at: request.at,
    });
    return saved.ok ? { ok: true, kept: saved.snapshot } : saved;
  } catch (error) {
    return storageError(error);
  }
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
    // Media and the record naming them, under the lock cleanup waits for.
    const outcome = await withMediaLock(backend, async (): Promise<keyof ImportResult> => {
      const held = await backend.get('snapshots', key);
      if (held !== undefined) {
        // An earlier import may have lost this record's media: the history
        // carries them, so store them again.
        if (isSnapshotRecord(held) && held.meta.hash === record.meta.hash) {
          if (!(await confirmed(backend, spec, held.refs))) return 'rejected';
        }
        return 'existing';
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
      if (!ok) return 'rejected';
      await backend.add('snapshots', key, record);
      return (await confirmed(backend, spec, record.refs)) ? 'imported' : 'rejected';
    });
    result[outcome] += 1;
  }
  return result;
}

/** `confirmMedia` as a verdict: false when the media cannot be kept. */
async function confirmed(
  backend: LocalBackend,
  spec: JsonValue,
  refs: readonly AssetRef[],
): Promise<boolean> {
  try {
    await confirmMedia(backend, spec, refs);
    return true;
  } catch {
    return false;
  }
}
