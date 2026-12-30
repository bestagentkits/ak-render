/**
 * The filesystem `DocumentStore`: the documents of one approved folder.
 *
 * The head of a document is an ordinary YAML or JSON Page Spec the CLI can
 * render. Its history lives beside it in a hidden folder:
 *
 *   report.yaml
 *   .ak-docs/report.yaml/revisions/00000001-r-….json
 *   .ak-docs/report.yaml/backup/            bytes replaced by a save
 *   .ak-docs/lock                           (at the root only) writer lock
 *
 * A save records the revision first and replaces the file second, both with
 * atomic writes, and notes its intent so an interrupted save is completed on
 * the next open. A file edited by another program is recorded as a revision of
 * its own, so a save made on the older revision is refused. Node only: this
 * module is not part of the browser or Worker bundles.
 */

import { isUtf8 } from 'node:buffer';
import {
  accessSync,
  constants,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
} from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import type { Diagnostic } from '../diagnostics.js';
import { isPlainObject, type JsonValue } from '../json.js';
import { parseSpec } from '../spec/parse.js';
import { specHash } from '../spec/spec-hash.js';
import { documentIdFrom, isDocumentId, revisionIdOf } from './document-identity.js';
import { documentIdsOf, isDeckSpec, isDocumentShape, nameDocumentIds } from './document-kind.js';
import {
  DEFAULT_MIGRATION_HOOK,
  type MigrationHook,
  migrateDocumentSpec,
  type PreparedSpec,
  prepareDocumentSpec,
  UNNAMED_TITLE,
} from './document-spec.js';
import {
  type DocumentActor,
  type DocumentId,
  type DocumentStore,
  type ListRevisionsOptions,
  type ListRevisionsResult,
  type LoadResult,
  NOT_WRITABLE_NEXT,
  type RevisionMeta,
  type SaveRequest,
  type SaveResult,
  type StoreError,
  type StoreErrorCode,
} from './document-types.js';
import {
  asStoreError,
  atomicWrite,
  confine,
  errnoOf,
  FileStoreError,
  fileSha,
  oneOperation,
  ownedDirectory,
  ownedDirectoryInTurn,
  refused,
  relativeDocumentPath,
  resolveRoot,
  statOf,
  withLock,
} from './file-store-fs.js';
import { fileText } from './file-text.js';
import { heldMessage } from './held-message.js';
import { clearMarks, copyReleased, marked, RETIRED_DIR, retire, setMark } from './history-marks.js';
import { createMemo, fileStamp } from './parse-memo.js';
import {
  type RecordIndex,
  type RecordSummary,
  readIndexText,
  writeIndexText,
} from './record-index.js';
import {
  couldBe,
  createContentCache,
  keepNotes,
  named,
  searchRenamed,
  signatureOf,
  type Unlinked,
} from './rename-search.js';
import { showTitle } from './stand-in-title.js';
import { isMoveJournal, isPendingSave, isRevisionShape, readState } from './state-files.js';
import { namesAtTop } from './top-level.js';

export { FileStoreError, type FileStoreErrorCode } from './file-store-fs.js';

const HISTORY_DIR = '.ak-docs';
const REVISION_FORMAT = 'ak-doc-revision/1';
const REVISION_FILE = /^(\d{8})-(r-[a-z0-9]+)\.json$/u;
const SPEC_FILE = /\.(?:ya?ml|json)$/iu;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u;
const MAX_DEPTH = 8;
const MAX_ENTRIES = 20_000;
const MAX_SPEC_BYTES = 32 * 1024 * 1024;
const BOM = /^\uFEFF/u;
/** Text editing would turn every other byte into U+FFFD, so it is not parsed. */
const NOT_UTF8 =
  'the file is not UTF-8 text, so it is left untouched; save it as UTF-8 and try again';
const TEMPORARY = /^\.(?:.+\.(?:ya?ml|json)|r-[a-z0-9]+\.json|id)\.[0-9a-f]{12}\.tmp$/iu;

const STALE_TEMPORARY_MS = 10 * 60_000;

/** A file's text without the byte order mark some editors write. */
const unmarked = (bytes: Buffer) => bytes.toString('utf8').replace(BOM, '');

export interface FileDocumentStoreOptions {
  /** The approved folder. Nothing outside it is read or written. */
  root: string;
  /** For a caller at this machine's shell: commands it is told name the folder. */
  namesRoot?: boolean;
  /** Limit the store to these paths under the root (documents opened by name). */
  only?: readonly string[];
  clock?: () => string;
  migration?: MigrationHook;
  /** Lock timing; the defaults suit local disks. */
  lock?: { staleMs?: number; timeoutMs?: number };
  /**
   * For a caller that must not stall its thread: a file above `bytes` is never
   * parsed to be listed, and is parsed to be read or written only when
   * `mayParse` says it is known to validate.
   */
  large?: {
    bytes: number;
    mayParse: (path: string) => boolean;
    /** Whether the file as it is has been checked and found not to validate. */
    invalid?: (path: string) => boolean;
  };
}

/** The message of a revision an export made. */
const EXPORTED = 'exported copy';

/** Said of a file that is shown but could not be recorded. */
export const UNRECORDED = 'not recorded yet: the folder cannot be written';

const MOST_HANDED_OUT = 1000;

/** What a listing tells a person to do about a file with no `version`. */
export const UNVERSIONED_NEXT = 'no version in this file: add `version: 1` and `meta.title` to it';

/**
 * How the file on disk compares with the newest revision: `clean` (the same
 * content), `changed` (edited elsewhere and not recorded yet), `invalid`
 * (edited into something that does not validate), `missing`, `untracked`
 * (a spec no store has opened yet), or `damaged` (the newest revision record
 * cannot be read and the file is not the one before it; see `recoverHistory`).
 * `unreadable` is a file that cannot be opened at all; `reason` says why.
 */
export type FileStatus =
  | 'clean'
  | 'changed'
  | 'invalid'
  | 'missing'
  | 'untracked'
  | 'damaged'
  | 'unreadable';

export interface FileDocumentInfo {
  id: DocumentId;
  /** Path under the root, with `/` separators. */
  path: string;
  title: string;
  status: FileStatus;
  /** The newest revision; null while untracked. */
  revision: RevisionMeta | null;
  revisions: number;
  /** With `unreadable`, and with `invalid` in another encoding: what is wrong. */
  reason?: string;
  /** The number of the revision a write must be based on; 0 before the first. */
  headRevision: number;
  /** Why a rename was not followed here. */
  note?: string;
  /** The files that note concerns that are there. */
  noteFiles?: string[];
  /** With `damaged`: what also stops the history being recovered from the file. */
  file?: 'missing' | 'invalid';
  /** With `missing` or `damaged`: what stands where the file was, such as `a folder`. */
  blocked?: string;
  /** A slide deck: what only edits pages says so and names what does. */
  deck?: true;
  /** The file was too large to parse here; `status` is not yet judged. */
  unparsed?: true;
  /** The file names no `version`; it is read as a bare list of blocks. */
  unversioned?: true;
  /** A missing file whose history is only ever exports: nothing to keep. */
  spentCopy?: true;
  /** The file cannot be written where it is. */
  unwritable?: true;
}

/** What parsing a file told a listing, kept while the file is unchanged. */
type Verdict =
  | { is: 'other' | 'invalid' | 'clean' }
  | { is: 'broken'; reason: string }
  | { is: 'untracked'; title: string | undefined; records: boolean; deck: boolean }
  | { is: 'changed'; title: string | undefined };

export interface FileSaveRequest extends SaveRequest {
  /**
   * Consent to replace a file that was edited elsewhere into something that
   * does not validate, or deleted. The old bytes are kept under `backup/`.
   */
  overwriteExternal?: boolean;
  /** Written inside the revision this save makes; see `findIdempotent`. */
  idempotency?: IdempotencyMark;
}

/** What a caller needs to recognise a retried save: 1 to 200 characters each. */
export interface IdempotencyMark {
  key: string;
  fingerprint: string;
}

export interface IdempotentRevision {
  fingerprint: string;
  revision: RevisionMeta;
  sequence: number;
  /** As the save answered: the file lost its comments and layout. */
  layout?: { backup?: string };
}

/**
 * `SaveResult`, plus whether the file kept its comments and layout. When it did
 * not, `backup` is where the earlier bytes are, relative to the root.
 */
export type FileSaveResult =
  | (Extract<SaveResult, { ok: true }> & { preserved: boolean; backup?: string })
  | StoreError;

export interface RecoverHistoryRequest {
  actor: DocumentActor;
  message?: string;
  at?: string;
}

export interface CreateDocumentRequest {
  path: string;
  spec: unknown;
  actor: DocumentActor;
  message?: string;
  at?: string;
  idempotency?: IdempotencyMark;
}

/** A history that was set aside, as far as its drafts need it. */
export interface RetiredDocument {
  id: string;
  /** The file it was the history of. */
  path: string;
  firstRevision: string;
}

/** A history as one look at the folder saw it. */
export interface HistorySnapshot {
  list: ListRevisionsResult;
  sequences: ReadonlyMap<string, number>;
  /** The newest record is unreadable and is not written over. */
  damaged: boolean;
}

export interface FileDocumentStore extends DocumentStore {
  /** The real path of the approved folder. */
  readonly root: string;
  save(request: FileSaveRequest): Promise<FileSaveResult>;
  /** Documents, sorted by path; `query` matches title, path and text. */
  list(options?: {
    query?: string;
    /** Results, by position, whose unrecorded edits are recorded now. */
    record?: { from: number; count: number };
  }): Promise<FileDocumentInfo[]>;
  /**
   * Each revision's id to the number it was saved as, oldest first, from 1. A
   * damaged record keeps its number. Empty for a document this store lacks.
   */
  sequences(reference: string): Promise<ReadonlyMap<string, number>>;
  /** Every revision and its number, as one look at the folder saw them. */
  snapshot(reference: string): Promise<HistorySnapshot>;
  /** The histories set aside under `.ak-docs/retired/`. Nothing is moved. */
  retired(): Promise<RetiredDocument[]>;
  /** What to say of `path`, a name the history of a deleted file holds. */
  sayHeld(path: string): string;
  /**
   * Write a copy of a document as a document of its own, with its history
   * started first, so it is never taken for a renamed file. False when `path`
   * is one the store never lists, and nothing was written; else the text now
   * in the file. Without `replace` the file must not exist, and a file that
   * changes during the write is left as it is. Both are refusals.
   */
  writeExport(
    path: string,
    spec: JsonValue,
    actor: DocumentActor,
    replace: boolean,
  ): Promise<string | false>;
  /**
   * The newest revision a save made under `key`, or undefined. A save that
   * changed nothing made no revision, so its key is not found.
   */
  findIdempotent(reference: string, key: string): Promise<IdempotentRevision | undefined>;
  /** Every block, slide and object id of every readable revision, removed ones included. */
  usedIds(reference: string): Promise<ReadonlySet<string>>;
  /**
   * For a `damaged` document only, and only when asked: record the file as a
   * new revision on the newest readable one and move the unreadable records to
   * the history's `damaged/` folder.
   */
  recoverHistory(reference: string, request: RecoverHistoryRequest): Promise<FileSaveResult>;
  /** A document by id or by path under the root. */
  find(reference: string): Promise<FileDocumentInfo | undefined>;
  /** Create a new file and its first revision; never overwrites. */
  create(request: CreateDocumentRequest): Promise<FileSaveResult>;
  /** Move a document and its history within the root; never overwrites. */
  rename(id: DocumentId, path: string): Promise<{ ok: true; info: FileDocumentInfo } | StoreError>;
}

interface RevisionRecord {
  format: typeof REVISION_FORMAT;
  meta: RevisionMeta;
  /** SHA-256 of the file's bytes when this revision was the file. */
  fileSha256: string;
  spec: JsonValue;
  idempotency?: IdempotencyMark;
  /** Set when this save could not keep the file's comments and layout. */
  layout?: { backup?: string };
}

interface Entry {
  id: DocumentId;
  path: string;
  file: string;
  folder: string;
  /** Revision file names, oldest first; empty while untracked. */
  names: string[];
  /**
   * The id the history's records carry. It is `id` too, unless two histories
   * claim it; then neither is addressed by it.
   */
  own: DocumentId;
  /** Why the history cannot be read at all. */
  broken?: string;
  /** Why a rename was not followed here. */
  note?: string;
  noteFiles?: string[];
  /** Said with the head shown here, when nothing can follow a rename. */
  moved?: string;
  head?: RevisionRecord;
}

interface PendingSave {
  revision: string;
  /** SHA-256 of the file the save replaces; null when there was none. */
  before: string | null;
}

export function createFileDocumentStore(options: FileDocumentStoreOptions): FileDocumentStore {
  const root = resolveRoot(options.root);
  const only = options.only === undefined ? undefined : options.only.map(relativeDocumentPath);
  const clock = options.clock ?? (() => new Date().toISOString());
  const hook = options.migration ?? DEFAULT_MIGRATION_HOOK;
  const lockOptions = {
    staleMs: options.lock?.staleMs ?? 30_000,
    timeoutMs: options.lock?.timeoutMs ?? 10_000,
    label: `${HISTORY_DIR}/lock`,
  };

  const verdicts = createMemo<Verdict>();
  const large = options.large;

  /** A path as errors name it: relative to the root. */
  const shown = (path: string) => relative(root, path) || 'the documents folder';
  const writeDurably = (path: string, data: string | Uint8Array, check?: () => void) =>
    atomicWrite(path, data, check, shown(path));

  /** Run under the writer lock; `writable` is false in a folder we cannot write. */
  async function locked<T>(task: (writable: boolean) => T): Promise<T> {
    // A lock refused past its own retries, or a folder for it that cannot be made.
    let ran = false;
    try {
      await ownedDirectoryInTurn(join(root, HISTORY_DIR));
      return await withLock(join(root, HISTORY_DIR, 'lock'), lockOptions, () => {
        ran = true;
        return oneOperation(() => task(true));
      });
    } catch (error) {
      if (!ran && error instanceof FileStoreError && error.code === 'PERMISSION_DENIED') {
        return task(false);
      }
      throw asStoreError(error, shown(root));
    }
  }

  function readFile(path: string): Buffer | undefined {
    try {
      const found = statOf(path);
      if (found === undefined || !found.isFile()) return undefined;
      if (found.size > MAX_SPEC_BYTES) {
        throw new FileStoreError(
          'IO_ERROR',
          `${shown(path)} is too large to be a document (the limit is 32 MB); make it smaller or replace it`,
        );
      }
      return readFileSync(path);
    } catch (error) {
      throw asStoreError(error, `cannot read ${shown(path)}`);
    }
  }

  function entriesOf(folder: string) {
    try {
      return readdirSync(folder, { withFileTypes: true });
    } catch (error) {
      if (errnoOf(error) === 'ENOENT') return [];
      throw asStoreError(error, `cannot list ${shown(folder)}`);
    }
  }

  function revisionNames(folder: string): string[] {
    const found = statOf(join(folder, 'revisions'));
    if (found === undefined || found.isSymbolicLink()) return [];
    return entriesOf(join(folder, 'revisions'))
      .filter((entry) => entry.isFile() && REVISION_FILE.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  }

  /**
   * A record that reads and belongs where it lies: its revision id is the one
   * in its file name. Which document it names is settled by `identify`, never
   * by setting an intact record aside.
   */
  function recordIn(bytes: Buffer, name: string) {
    const value = readState<RevisionRecord>(bytes, isRevisionShape);
    if (value?.format !== REVISION_FORMAT) return undefined;
    return value.meta.id === REVISION_FILE.exec(name)?.[2] ? value : undefined;
  }

  /** A record's bytes; one too large to be a document is as good as damaged. */
  function recordBytes(folder: string, name: string): Buffer | undefined {
    const path = join(folder, 'revisions', name);
    return Number(statOf(path)?.size ?? 0) > MAX_SPEC_BYTES ? undefined : readFile(path);
  }

  function readRevision(folder: string, name: string): RevisionRecord | undefined {
    const bytes = recordBytes(folder, name);
    return bytes === undefined ? undefined : recordIn(bytes, name);
  }

  /**
   * What each record holds, by file name, oldest first; a damaged one is left
   * out. Only a record whose bytes the index has not seen is parsed.
   */
  function summaries(
    entry: Pick<Entry, 'folder' | 'names'>,
    writable: boolean,
  ): Map<string, RecordSummary> {
    const file = join(entry.folder, 'index.json');
    const known = readIndexText(attempt(() => readFile(file)?.toString('utf8')));
    const next: RecordIndex = {};
    const found = new Map<string, RecordSummary>();
    let stale = false;
    for (const name of entry.names) {
      const bytes = recordBytes(entry.folder, name);
      if (bytes === undefined) continue;
      const sha = fileSha(bytes);
      let summary = known[name]?.[0] === sha ? known[name][1] : undefined;
      if (summary === undefined) {
        const read = recordIn(bytes, name);
        if (read === undefined) continue;
        stale = true;
        summary = {
          meta: read.meta,
          blocks: documentIdsOf(read.spec),
          ...(read.idempotency === undefined ? {} : { idempotency: read.idempotency }),
          ...(read.layout === undefined ? {} : { layout: read.layout }),
        };
      }
      next[name] = [sha, summary];
      found.set(name, summary);
    }
    if (writable && stale) {
      // Only a cache: the save or read in hand must not fail over it, and one
      // too large to read back is not written.
      const text = writeIndexText(next, MAX_SPEC_BYTES);
      if (text !== undefined) attempt(() => writeDurably(file, text));
    }
    return found;
  }

  /** The newest readable revision. A damaged file is skipped, never deleted. */
  function headOf(folder: string, names: readonly string[]): RevisionRecord | undefined {
    for (let index = names.length - 1; index >= 0; index -= 1) {
      const record = readRevision(folder, names[index] as string);
      if (record !== undefined) return record;
    }
    return undefined;
  }

  /**
   * Whether `spec`, read from the file, holds what `head` does, block ids
   * aside; else the spec to record, its ids carried over from `head`.
   */
  function against(head: RevisionRecord, spec: JsonValue, hash: string, used?: Set<string>) {
    if (hash === head.meta.hash) return undefined;
    const before = nameDocumentIds(head.spec);
    const carried = nameDocumentIds(spec, before, used === undefined ? {} : { used });
    return specHash(carried) === specHash(before) ? undefined : carried;
  }

  /** Ids each history ever held, so only a record not seen yet is looked at. */
  const spent = new Map<string, { names: Set<string>; ids: Set<string> }>();
  // A history is told apart by its first record, should its folder be used again.
  const historyKey = ({ folder, names }: Entry) => `${folder}/${names[0] ?? ''}`;

  function idsEverUsed(entry: Entry, writable: boolean): Set<string> {
    const key = historyKey(entry);
    let known = spent.get(key);
    if (known === undefined || !entry.names.every((name) => known?.names.has(name))) {
      known ??= { names: new Set(), ids: new Set() };
      for (const [name, { blocks }] of summaries(entry, writable)) {
        known.names.add(name);
        for (const id of blocks) known.ids.add(id);
      }
      spent.set(key, known);
    }
    return new Set(known.ids);
  }

  /** Add the revision just saved, so the next edit need not read it back. */
  function spend(entry: Entry, spec: JsonValue): void {
    const key = historyKey(entry);
    const first = entry.names.length === 1;
    const known = spent.get(key) ?? (first ? { names: new Set(), ids: new Set() } : undefined);
    const name = entry.names.at(-1);
    if (known === undefined || name === undefined) return;
    known.names.add(name);
    for (const id of documentIdsOf(spec)) known.ids.add(id);
    spent.set(key, known);
  }

  const tooLarge = (bytes: Buffer) => large !== undefined && bytes.length > large.bytes;
  /** A large file nobody has yet shown to validate elsewhere. */
  const unparsable = (path: string, bytes: Buffer) => tooLarge(bytes) && !large?.mayParse(path);

  function parsed(bytes: Buffer): PreparedSpec {
    if (!isUtf8(bytes)) {
      const diagnostic = { code: 'SPEC_PARSE_ERROR', severity: 'error', path: '$' } as const;
      return { ok: false, applied: [], diagnostics: [{ ...diagnostic, message: NOT_UTF8 }] };
    }
    return prepareDocumentSpec(unmarked(bytes), hook);
  }

  /**
   * What an interrupted atomic write left behind; only the lock holder calls
   * this. History folders are written under the lock alone. Beside documents an
   * export may be writing right now, so there only an old file is a leftover.
   */
  function sweep(folder: string, minAgeMs = 0): void {
    for (const stray of attempt(() => entriesOf(folder)) ?? []) {
      if (!stray.isFile() || !TEMPORARY.test(stray.name)) continue;
      const path = join(folder, stray.name);
      attempt(() => {
        const found = minAgeMs > 0 ? statOf(path) : undefined;
        if (found !== undefined && Date.now() - Number(found.mtimeMs) < minAgeMs) return;
        rmSync(path, { force: true });
      });
    }
  }

  const moveJournal = join(root, HISTORY_DIR, 'move.json');

  /** Move a state file that cannot be used out of the way, its bytes intact. */
  function setAside(path: string, folder: string): void {
    const bytes = readFile(path);
    if (bytes === undefined) return;
    ownedDirectory(join(folder, 'damaged'));
    const name = `${basename(path)}.${fileSha(bytes).slice(0, 16)}`;
    try {
      renameSync(path, join(folder, 'damaged', name));
    } catch (error) {
      throw refused(error, `cannot set aside ${basename(path)}`);
    }
  }

  /** Finish a move that stopped between the file and its history. */
  function finishMove(): void {
    const bytes = readFile(moveJournal);
    if (bytes === undefined) return;
    const move = readState<{ from: string; to: string }>(bytes, isMoveJournal);
    let source: string;
    let target: string;
    try {
      source = relativeDocumentPath(move?.from);
      target = relativeDocumentPath(move?.to);
    } catch (error) {
      if (!(error instanceof FileStoreError)) throw error;
      setAside(moveJournal, join(root, HISTORY_DIR));
      return;
    }
    if (
      statOf(confine(root, source)) === undefined &&
      statOf(confine(root, target)) !== undefined &&
      statOf(dirname(folderOf(source)))?.isDirectory() === true &&
      statOf(folderOf(source)) !== undefined &&
      statOf(folderOf(target)) === undefined
    ) {
      ownedDirectory(join(root, dirname(target), HISTORY_DIR));
      renameSync(folderOf(source), folderOf(target));
    }
    rmSync(moveJournal, { force: true });
  }

  /** The histories set aside in a directory, each as `<file path>.<n>`. */
  function retiredIn(directory: string): string[] {
    const held = join(root, directory, HISTORY_DIR);
    if (statOf(held)?.isDirectory() !== true) return [];
    const aside = join(held, RETIRED_DIR);
    if (statOf(aside)?.isDirectory() !== true) return [];
    return entriesOf(aside)
      .filter((entry) => entry.isDirectory())
      .map((entry) => (directory === '' ? entry.name : `${directory}/${entry.name}`));
  }

  /** Records moved aside by a recovery, which keep their numbers. */
  function movedAside(folder: string): string[] {
    return entriesOf(join(folder, 'damaged'))
      .map((found) => found.name)
      .filter((name) => REVISION_FILE.test(name));
  }

  /** Who a set-aside history was: what its drafts are filed under. */
  function retiredCopy(name: string): RetiredDocument | undefined {
    const path = name.replace(/\.\d+$/u, '');
    if (only !== undefined && !only.includes(path)) return undefined;
    const folder = join(root, dirname(path), HISTORY_DIR, RETIRED_DIR, basename(name));
    const all = [...revisionNames(folder), ...movedAside(folder)].sort();
    const first = all.map((file) => REVISION_FILE.exec(file)).find((match) => match !== null)?.[2];
    const noted = attempt(() => readFile(join(folder, 'id'))?.toString('utf8').trim());
    const id = noted || headOf(folder, revisionNames(folder))?.meta.documentId;
    return first === undefined || id === undefined ? undefined : { id, path, firstRevision: first };
  }

  /** Every spec file and history folder under the root, without following links. */
  function walk(): { files: string[]; histories: string[]; aside: string[] } {
    const files: string[] = [];
    const aside: string[] = [];
    const histories: string[] = [];
    let seen = 0;
    const visit = (relative: string, depth: number) => {
      const folder = join(root, relative);
      for (const entry of entriesOf(folder)) {
        seen += 1;
        if (seen > MAX_ENTRIES) return;
        const path = relative === '' ? entry.name : `${relative}/${entry.name}`;
        if (entry.isDirectory()) {
          if (entry.name === HISTORY_DIR) {
            aside.push(...retiredIn(relative));
            for (const history of entriesOf(join(folder, HISTORY_DIR))) {
              if (history.isDirectory() && SPEC_FILE.test(history.name)) {
                histories.push(relative === '' ? history.name : `${relative}/${history.name}`);
              }
            }
          } else if (
            !entry.name.startsWith('.') &&
            entry.name !== 'node_modules' &&
            depth < MAX_DEPTH
          ) {
            visit(path, depth + 1);
          }
        } else if (entry.isFile() && SPEC_FILE.test(entry.name) && !entry.name.startsWith('.')) {
          files.push(path);
        }
      }
    };
    if (only === undefined) visit('', 0);
    else {
      for (const directory of new Set(only.map((path) => dirname(path)))) {
        aside.push(...retiredIn(directory === '.' ? '' : directory));
      }
      for (const path of only) {
        if (statOf(confine(root, path))?.isFile() === true) files.push(path);
        const held = join(root, dirname(path), HISTORY_DIR);
        // As the full walk does: a linked history folder is someone else's.
        if (statOf(held)?.isDirectory() !== true) continue;
        if (statOf(join(held, basename(path)))?.isDirectory() === true) histories.push(path);
      }
    }
    return { files: files.sort(), histories: histories.sort(), aside: aside.sort() };
  }

  function folderOf(path: string): string {
    return join(root, dirname(path), HISTORY_DIR, basename(path));
  }

  /** Remove a pending note, keeping aside one that is not a note at all. */
  function discardPending(folder: string): void {
    const pending = join(folder, 'pending.json');
    const bytes = readFile(pending);
    if (bytes === undefined) return;
    if (readState(bytes, isPendingSave) === undefined) setAside(pending, folder);
    else rmSync(pending, { force: true });
  }

  /**
   * The result of `task`, or undefined when the filesystem refuses it. For
   * reads that have a fallback and repairs a later scan can make again, never
   * for the writes of a save.
   */
  function attempt<T>(task: () => T): T | undefined {
    try {
      return task();
    } catch (error) {
      if (error instanceof FileStoreError || errnoOf(error) !== undefined) return undefined;
      throw error;
    }
  }

  /** The id kept beside the history, for when no record in it can be read. */
  function notedId(folder: string): string | undefined {
    const noted = attempt(() => readFile(join(folder, 'id'))?.toString('utf8').trim());
    return noted !== undefined && isDocumentId(noted) ? noted : undefined;
  }

  /**
   * A file renamed outside the store leaves its history behind. When exactly
   * one new file holds what exactly one orphaned history last saw, the history
   * follows the file.
   */
  /**
   * Which document a history is. The records decide: when they agree and the
   * `id` file says otherwise, that file is kept aside and rewritten. When they
   * name several (a copied folder written on), the `id` file picks among them.
   * When it cannot, the history has no claim and `named` lists what it says.
   */
  function identify(
    folder: string,
    names: string[],
    head: RevisionRecord | undefined,
    writable: boolean,
  ): { claim?: DocumentId; named?: DocumentId[] } {
    const file = join(folder, 'id');
    // Undefined when the file is there but cannot be read: then leave it alone.
    const read = attempt(() => ({ text: readFile(file)?.toString('utf8').trim() }));
    const noted = read?.text !== undefined && isDocumentId(read.text) ? read.text : undefined;
    if (head === undefined) return noted === undefined ? {} : { claim: noted };
    // The usual case, without reading the rest of the history.
    if (noted === head.meta.documentId) return { claim: noted };
    const all = summaries({ folder, names }, writable);
    const named = [...new Set([...all.values()].map((found) => found.meta.documentId))];
    if (noted !== undefined && named.includes(noted)) return { claim: noted };
    if (named.length > 1) return { named };
    const claim = head.meta.documentId;
    if (writable && read !== undefined) {
      attempt(() => {
        setAside(file, folder);
        writeDurably(file, `${claim}\n`);
      });
    }
    return { claim };
  }

  const candidateContent = createContentCache();

  /**
   * Whether a history holds nothing but exports. Once its file is gone it is
   * no one's work: not what a new file was renamed from, nor in the way of
   * exporting to the name again.
   */
  function onlyExported(folder: string, names: string[], writable: boolean): boolean {
    if (names.length === 0 || headOf(folder, names)?.meta.message !== EXPORTED) return false;
    if (names.length === 1) return true;
    const all = [...summaries({ folder, names }, writable).values()];
    return all.length === names.length && all.every((found) => found.meta.message === EXPORTED);
  }

  /** A history of exports only. One that cannot be read is not known to be. */
  function spentCopy(path: string): boolean {
    const folder = folderOf(path);
    return attempt(() => onlyExported(folder, revisionNames(folder), true)) === true;
  }

  /**
   * Who may own each name that has both a history and a claim against it,
   * settled before anything is matched. A document whose file is back is no
   * longer ambiguous. An exported copy whose file is gone holds nothing, and a
   * file found at its name may be somebody else's: that history is retired and
   * the file is judged as new. Returns what to say where the bytes cannot tell.
   */
  function settleNames(
    files: readonly string[],
    histories: string[],
    /** Histories this session does not list, which still have a say. */
    others: readonly string[] = [],
  ): Unlinked[] {
    const present = new Set(files);
    const unlinked: Unlinked[] = [];
    let heads: Map<string, RevisionRecord> | undefined;
    const headAt = (path: string) =>
      attempt(() => headOf(folderOf(path), revisionNames(folderOf(path))));
    const missing = () => {
      heads ??= new Map(
        [...new Set([...histories, ...others])].flatMap((path) => {
          if (present.has(path) || statOf(join(root, path)) !== undefined) return [];
          if (spentCopy(path)) return [];
          const head = headAt(path);
          return head === undefined ? [] : [[path, head] as const];
        }),
      );
      return heads;
    };
    const without = new Set(
      [...histories, ...others].filter((path) => !present.has(path)).map((p) => dirname(p)),
    );
    for (const path of [...histories]) {
      const folder = folderOf(path);
      if (present.has(path)) {
        clearMarks(folder, 'ambiguous');
        // Nothing can dispute a file unless the copy was gone, or a file beside it is.
        if (!marked(folder, 'gone') && !without.has(dirname(path))) continue;
      }
      if (!spentCopy(path)) continue;
      // A walk cut short leaves files out, so the disk is asked, not the list.
      if (statOf(join(root, path)) === undefined) setMark(folder, 'gone');
      if (!present.has(path)) continue;
      const bytes = attempt(() => readFile(join(root, path)));
      const copy = headAt(path);
      if (bytes === undefined || copy === undefined) continue;
      const sha = fileSha(bytes);
      const beside = [...missing()].filter(([other]) => dirname(other) === dirname(path));
      const theirs = beside.map(([, head]) => head);
      let found: PreparedSpec | undefined;
      const holds = (head: RevisionRecord) => {
        // The copy as it was written needs no parsing to say what it holds.
        if (sha === copy.fileSha256) return head.meta.hash === copy.meta.hash;
        if (unparsable(path, bytes)) return false;
        found ??= parsed(bytes);
        if (found.spec === undefined || found.hash === undefined) return false;
        return against(head, found.spec, found.hash) === undefined;
      };
      if (copyReleased(marked(folder, 'gone'), sha, copy, theirs, holds)) {
        attempt(() => {
          retire(folder);
          histories.splice(histories.indexOf(path), 1);
        });
        continue;
      }
      clearMarks(folder, 'gone');
      for (const [other, head] of beside) {
        if (head.fileSha256 !== sha && !holds(head)) continue;
        const why = `${named([other])} last held what ${named([path])} holds now`;
        unlinked.push({ why, missing: other, paths: [path] });
      }
    }
    return unlinked;
  }

  /**
   * Whether a name whose file is not there is free for another document. An
   * exported copy that is gone lets go of it, its history kept aside; a deleted
   * document does not.
   */
  function freeName(path: string): boolean {
    const folder = folderOf(path);
    const found = statOf(folder);
    if (found === undefined) return true;
    if (!found.isDirectory()) return false;
    // A save killed before its first revision left nothing to hold the name.
    if (attempt(() => revisionNames(folder).length) === 0) return true;
    if (statOf(join(root, path)) !== undefined || !spentCopy(path)) return false;
    return (
      attempt(() => {
        retire(folder);
        return true;
      }) === true
    );
  }

  function sayHeld(path: string): string {
    const newest = revisionNames(folderOf(path)).at(-1) ?? '';
    const revision = REVISION_FILE.exec(newest)?.[2];
    return heldMessage(path, revision, options.namesRoot === true ? root : undefined);
  }

  /** Why a new document cannot take the name of a deleted one, and what can. */
  function heldByHistory(path: string): FileStoreError {
    const error = new FileStoreError('ALREADY_EXISTS', sayHeld(path));
    error.held = path;
    return error;
  }

  /** Every history in a directory, listed by this session or not. */
  function historiesIn(directory: string): string[] {
    const held = join(root, directory, HISTORY_DIR);
    // As the full walk does: a linked history folder is someone else's.
    if (statOf(held)?.isDirectory() !== true) return [];
    return entriesOf(held)
      .filter((entry) => entry.isDirectory() && SPEC_FILE.test(entry.name))
      .map((entry) => (directory === '.' ? entry.name : `${directory}/${entry.name}`));
  }

  /** Whether content with these hashes is what `head` recorded, block ids aside. */
  function sameAs(head: RevisionRecord, sha: string, spec: JsonValue, hash: string): boolean {
    if (head.fileSha256 === sha || head.meta.hash === hash) return true;
    if (signatureOf(spec) !== signatureOf(head.spec)) return false;
    return against(head, spec, hash) === undefined;
  }

  /** A missing neighbour that held what is about to be recorded here is in doubt. */
  function markNeighbours(path: string, meta: RevisionMeta, spec: JsonValue): void {
    for (const other of historiesIn(dirname(path))) {
      if (other === path || statOf(join(root, other)) !== undefined || spentCopy(other)) continue;
      const folder = folderOf(other);
      const head = attempt(() => headOf(folder, revisionNames(folder)));
      if (head !== undefined && sameAs(head, '', spec, meta.hash)) setMark(folder, 'ambiguous');
    }
  }

  /**
   * What this session has seen of which files stood beside which documents,
   * by scan number. A file that was already there while a document still had
   * its own file is not that document renamed.
   */
  let scans = 0;
  const appeared = new Map<string, number>();
  const lastWithFile = new Map<string, number>();
  /** Missing documents already compared with every history beside them. */
  const compared = new Set<string>();

  function observe(files: readonly string[], histories: readonly string[]): void {
    scans += 1;
    const there = new Set(files);
    for (const path of appeared.keys()) if (!there.has(path)) appeared.delete(path);
    for (const path of files) if (!appeared.has(path)) appeared.set(path, scans);
    for (const path of histories) if (there.has(path)) lastWithFile.set(path, scans);
  }

  function seenBeside(path: string, orphan: string): boolean {
    return (appeared.get(path) ?? scans) <= (lastWithFile.get(orphan) ?? 0);
  }

  /** Files with a history of their own that hold what `head` last did. */
  function rivalsOf(orphan: string, head: RevisionRecord, present: readonly string[]): string[] {
    return present.filter((path) => {
      if (dirname(path) !== dirname(orphan)) return false;
      const folder = folderOf(path);
      const theirs = attempt(() => headOf(folder, revisionNames(folder)));
      if (theirs && sameAs(head, theirs.fileSha256, theirs.spec, theirs.meta.hash)) return true;
      const bytes = attempt(() => readFile(join(root, path)));
      return bytes !== undefined && fileSha(bytes) === head.fileSha256;
    });
  }

  /**
   * Where no history can follow a rename now: the new names, each with the one
   * earlier name that holds the same bytes. A file two histories or two files
   * could explain is given none.
   */
  function movedHere(files: readonly string[], histories: readonly string[]) {
    const found = new Map<string, string>();
    const gone = histories.filter((path) => !files.includes(path) && !spentCopy(path));
    if (gone.length === 0) return found;
    const fresh = files.filter((path) => !histories.includes(path));
    const tracked = files.filter((path) => histories.includes(path));
    const held = new Map(
      fresh.flatMap((path) => {
        const bytes = attempt(() => readFile(join(root, path)));
        return bytes === undefined ? [] : [[path, fileSha(bytes)] as const];
      }),
    );
    const claims = new Map<string, string[]>();
    for (const orphan of gone) {
      const folder = folderOf(orphan);
      const head = attempt(() => headOf(folder, revisionNames(folder)));
      if (head === undefined || marked(folder, 'ambiguous')) continue;
      const matches = fresh.filter(
        (path) => dirname(path) === dirname(orphan) && held.get(path) === head.fileSha256,
      );
      const [match] = matches;
      if (match === undefined) continue;
      // Nothing is observed here, so only what was really seen counts.
      const sure =
        matches.length === 1 &&
        !((appeared.get(match) ?? Infinity) <= (lastWithFile.get(orphan) ?? 0)) &&
        rivalsOf(orphan, head, tracked).length === 0;
      for (const path of matches) push(claims, path, sure ? orphan : '');
    }
    for (const [path, [first, ...others]] of claims) {
      if (first && others.length === 0) found.set(path, first);
    }
    return found;
  }

  /** Follow a rename only when one new file and one history can explain it. */
  function adoptMoved(files: string[], histories: string[]): Unlinked[] {
    const spent = (path: string) => spentCopy(path);
    observe(files, histories);
    const unlinked = settleNames(files, histories);
    const orphans = histories.filter((path) => !files.includes(path) && !spent(path));
    if (orphans.length === 0) return unlinked;
    const fresh = files.filter((path) => !histories.includes(path));
    const tracked = files.filter((path) => histories.includes(path));
    const heads = new Map<string, RevisionRecord>();
    /** A history that cannot be read now may be the one that was renamed. */
    const unsure = new Map<string, string[]>();
    for (const orphan of orphans) {
      const read = attempt(() => {
        const folder = folderOf(orphan);
        return { head: headOf(folder, revisionNames(folder)) };
      });
      if (read === undefined) push(unsure, dirname(orphan), orphan);
      else if (read.head !== undefined) heads.set(orphan, read.head);
    }
    const found = searchRenamed(root, heads, fresh, candidateContent, {
      parsed,
      may: (path, bytes) => {
        if (!unparsable(path, bytes)) return 'parse';
        const meant = looksLikeSpec(unmarked(bytes)) && !large?.invalid?.(path);
        return meant ? 'pending' : 'never';
      },
      same: (head, spec, hash) => against(head, spec, hash) === undefined,
    });
    for (const orphan of orphans) {
      const matches = found.matches.get(orphan) ?? [];
      const rivals = [...new Set(matches.flatMap((path) => found.holders.get(path) ?? []))];
      const unread = found.unreadable.filter((path) => couldBe(path, orphan));
      const waiting = found.pending.filter((path) => couldBe(path, orphan));
      const hidden = unsure.get(dirname(orphan));
      const blocked = hidden !== undefined || unread.length > 0 || waiting.length > 0;
      // Once it could have been more than one file, it is never taken for any.
      const folder = folderOf(orphan);
      // Equal content is never proof: another file that holds it, with a
      // history or seen beside this one, leaves the rename in doubt for good.
      const head = heads.get(orphan);
      const known = `${orphan} ${head?.meta.id}`;
      let doubted = matches.some((path) => seenBeside(path, orphan));
      // Looked at when first missing, and again before anything is moved.
      if (head && !marked(folder, 'ambiguous') && (matches.length === 1 || !compared.has(known))) {
        compared.add(known);
        const theirs = rivalsOf(orphan, head, tracked);
        if (theirs.length > 0) {
          doubted = true;
          rivals.push(...theirs.filter((path) => matches.length > 0 && !rivals.includes(path)));
        }
      }
      if (doubted || matches.length > 1 || rivals.length > 1) setMark(folder, 'ambiguous');
      if (!marked(folder, 'ambiguous') && !blocked && matches.length === 1 && rivals.length === 1) {
        const target = matches[0] as string;
        // A history that cannot follow now is tried again on a later scan.
        attempt(() => {
          renameSync(folderOf(orphan), folderOf(target));
          histories[histories.indexOf(orphan)] = target;
        });
        continue;
      }
      // Names only: what an unread file holds is not for a reply to repeat.
      if (unread.length > 0 || waiting.length > 0) {
        const files = unread.length > 0 ? unread : waiting;
        const reason = unread.length > 0 ? 'cannot be read' : 'is still being checked';
        const why = `${named(files)} ${reason} and may be this file renamed`;
        const paths = [orphan, ...matches, ...files];
        unlinked.push({ why, missing: orphan, paths, passing: true });
      } else if (matches.length === 0) continue;
      else {
        const why = hidden
          ? `the history of ${named(hidden)} cannot be read`
          : `${named(rivals)} last held what ${named(matches)} holds now`;
        unlinked.push({ why, missing: orphan, paths: [...matches, ...rivals] });
      }
    }
    return unlinked;
  }

  /** Ids the last scan found claimed twice, with the paths that claim them. */
  let contested = new Map<string, string[]>();
  /** Ids named by a history that cannot be told to be any of them. */
  let disputed = new Map<string, string[]>();

  /** One history, its entry and what it claims kept together. */
  interface Examined {
    entry: Omit<Entry, 'id' | 'own'>;
    claim?: DocumentId;
    /** Ids it names when it cannot be told to be any of them. */
    named?: DocumentId[];
  }

  /** Undefined when the history holds no document. */
  function examine(path: string, writable: boolean): Examined | undefined {
    const folder = folderOf(path);
    const place = { path, file: join(root, path), folder };
    if (writable) {
      sweep(folder);
      sweep(join(folder, 'revisions'));
      sweep(dirname(join(root, path)), STALE_TEMPORARY_MS);
    }
    // One history that cannot be read is that document's problem alone.
    let head: RevisionRecord | undefined;
    try {
      const names = revisionNames(folder);
      if (names.length === 0) {
        // A save killed before its first revision: the note leads nowhere.
        if (writable) attempt(() => discardPending(folder));
        return undefined;
      }
      head = headOf(folder, names);
      const entry = { ...place, names, ...(head === undefined ? {} : { head }) };
      return { entry, ...identify(folder, names, head, writable) };
    } catch (error) {
      const broken = error instanceof Error ? error.message : String(error);
      const claim = notedId(folder) ?? head?.meta.documentId;
      return {
        entry: { ...place, names: [], broken },
        ...(claim === undefined ? {} : { claim }),
      };
    }
  }

  function scan(writable: boolean): Entry[] {
    // A move that cannot be finished now keeps its journal for later.
    if (writable) attempt(finishMove);
    const { files, histories } = walk();
    if (writable) sweep(join(root, HISTORY_DIR));
    // A session of named files moves nothing, but still minds who was here.
    if (writable && only !== undefined) {
      settleNames(files, histories, [...new Set(only.map(dirname))].flatMap(historiesIn));
    }
    const unlinked = writable && only === undefined ? adoptMoved(files, histories) : [];
    const notes = keepNotes(
      {
        historyFolder: (directory) => join(root, directory, HISTORY_DIR),
        write: (file, text) => writeDurably(file, text),
        // A store that sees only some files cannot tell which notes are over.
        writable: writable && only === undefined,
      },
      files,
      histories,
      unlinked,
    );
    const found = histories.flatMap((path) => examine(path, writable) ?? []);
    disputed = new Map();
    for (const { entry, named } of found) {
      for (const id of named ?? []) disputed.set(id, [...(disputed.get(id) ?? []), entry.path]);
    }
    // An id two histories claim, as after a folder was copied, names neither.
    contested = new Map();
    const holders = new Map<DocumentId, string[]>();
    for (const { entry, claim } of found) {
      if (claim === undefined) continue;
      holders.set(claim, [...(holders.get(claim) ?? []), entry.path]);
    }
    for (const [id, paths] of holders) if (paths.length > 1) contested.set(id, paths);
    const taken = new Set<string>([...holders.keys(), ...disputed.keys()]);
    const derived = (path: string): DocumentId => {
      let id = documentIdFrom(path);
      for (let n = 2; taken.has(id); n += 1) id = documentIdFrom(`${path}#${n}`);
      taken.add(id);
      return id;
    };
    const entries: Entry[] = found.map(({ entry, claim }) => {
      const id = claim === undefined || contested.has(claim) ? derived(entry.path) : claim;
      return { ...entry, id, own: claim ?? id };
    });
    const tracked = new Set(entries.map((entry) => entry.path));
    for (const path of files) {
      if (tracked.has(path)) continue;
      const id = derived(path);
      entries.push({
        id,
        own: id,
        path,
        file: join(root, path),
        folder: folderOf(path),
        names: [],
      });
    }
    if (!writable && only === undefined) {
      const moved = movedHere(files, histories);
      for (const entry of entries) {
        const from = moved.get(entry.path);
        if (from === undefined) continue;
        entry.moved = `this may be ${from} renamed; its history is attached once the folder can be written`;
        entry.note = `${UNRECORDED}; ${entry.moved}`;
        entry.noteFiles = [from];
      }
    }
    for (const entry of entries) {
      const note = notes.get(entry.path);
      if (note === undefined) continue;
      entry.note = note.text;
      entry.noteFiles = note.files.filter((path) => path !== entry.path);
    }
    return entries.sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /** Keep `bytes` aside; returns where, relative to the root. */
  function backup(entry: Entry, bytes: Buffer): string {
    const folder = join(entry.folder, 'backup');
    ownedDirectory(folder);
    const extension = entry.path.slice(entry.path.lastIndexOf('.'));
    const target = join(folder, `${fileSha(bytes).slice(0, 16)}${extension}`);
    writeDurably(target, bytes);
    return relative(root, target).split(sep).join('/');
  }

  /** Whether the newest record is unreadable and the file may not be replaced. */
  function damaged(entry: Entry, bytes: Buffer | undefined): boolean {
    const newest = entry.names.at(-1);
    if (newest === undefined || readRevision(entry.folder, newest) !== undefined) return false;
    return (
      entry.head === undefined || bytes === undefined || fileSha(bytes) !== entry.head.fileSha256
    );
  }

  function prepareFolder(entry: Entry): void {
    ownedDirectory(join(root, dirname(entry.path), HISTORY_DIR));
    ownedDirectory(entry.folder);
    ownedDirectory(join(entry.folder, 'revisions'));
    const file = join(entry.folder, 'id');
    const noted = notedId(entry.folder);
    if (noted === entry.own) return;
    // The records carry the id too, so a save does not depend on this file.
    attempt(() => {
      // Another id is replaced outright only when it names nothing: what a
      // killed create left. Otherwise its bytes are kept.
      if (statOf(file) !== undefined && (noted === undefined || entry.names.length > 0)) {
        setAside(file, entry.folder);
      }
      writeDurably(file, `${entry.own}\n`);
    });
  }

  function writeRevision(entry: Entry, record: RevisionRecord): void {
    const last = entry.names.at(-1);
    const sequence = last === undefined ? 1 : Number(REVISION_FILE.exec(last)?.[1]) + 1;
    const name = `${String(sequence).padStart(8, '0')}-${record.meta.id}.json`;
    writeDurably(join(entry.folder, 'revisions', name), `${JSON.stringify(record)}\n`);
    entry.names.push(name);
    entry.head = record;
  }

  /** `fileText` over the bytes there; ones that are not UTF-8 are written anew, never edited. */
  function editedText(
    path: string,
    spec: JsonValue,
    current: Buffer | undefined,
    recorded?: JsonValue,
  ) {
    if (current !== undefined && !isUtf8(current)) {
      return { ...fileText(path, spec, undefined), preserved: false };
    }
    return fileText(path, spec, current?.toString('utf8'), recorded);
  }

  /** Whether the file no longer holds what `head` does. */
  function changedSince(head: RevisionRecord | undefined, current: Buffer | undefined): boolean {
    if (head === undefined) return current !== undefined;
    if (current === undefined) return true;
    if (fileSha(current) === head.fileSha256) return false;
    const found = parsed(current);
    if (!found.ok || found.spec === undefined || found.hash === undefined) return true;
    return against(head, found.spec, found.hash) !== undefined;
  }

  /**
   * Record a revision and, unless the file already holds it, edit the file.
   * `source` is the text a new file may take as written. Returns undefined
   * when the file changed between the check and the rename, else whether its
   * comments and layout were kept.
   */
  function commit(
    entry: Entry,
    meta: RevisionMeta,
    spec: JsonValue,
    options: {
      held?: Buffer;
      source?: string;
      idempotency?: IdempotencyMark;
      /** The person agreed to write over a file that cannot be used. */
      replace?: boolean;
      /** The file must not exist. */
      absent?: boolean;
    } = {},
  ): { preserved: boolean; backup?: string } | undefined {
    // Whoever asks, a history is only started where none is.
    if (entry.names.length === 0 && revisionNames(entry.folder).length > 0) {
      throw new FileStoreError(
        'ALREADY_EXISTS',
        `${entry.path} already has a history; choose another file name`,
      );
    }
    // A session that sees one file settles nothing later, so it says now.
    if (only !== undefined && entry.names.length === 0) markNeighbours(entry.path, meta, spec);
    prepareFolder(entry);
    const { held, source, idempotency, replace = false, absent = false } = options;
    const mark = idempotency === undefined ? {} : { idempotency };
    const record = (bytes: Buffer | string, lost?: RevisionRecord['layout']): RevisionRecord => ({
      format: REVISION_FORMAT,
      meta,
      fileSha256: fileSha(bytes),
      spec,
      ...mark,
      ...(lost === undefined ? {} : { layout: lost }),
    });
    if (held !== undefined) {
      writeRevision(entry, record(held));
      spend(entry, spec);
      clearMarks(entry.folder, 'ambiguous', 'gone');
      return { preserved: true };
    }
    const current = readFile(entry.file);
    const before = current === undefined ? null : fileSha(current);
    // Edited or deleted since it was checked: that is for the caller to see.
    if (absent && current !== undefined) return undefined;
    if (!absent && !replace && changedSince(entry.head, current)) return undefined;
    const { text, preserved } =
      current === undefined && source !== undefined && holds(source, spec, hook)
        ? { text: source, preserved: true }
        : editedText(entry.path, spec, current, entry.head?.spec);
    // Bytes the history cannot rebuild (another program's, or a layout this
    // save could not keep) are kept aside.
    let kept: string | undefined;
    if (current !== undefined && (before !== entry.head?.fileSha256 || !preserved)) {
      kept = backup(entry, current);
    }
    const pending = join(entry.folder, 'pending.json');
    const last = { names: entry.names.length, head: entry.head };
    // A save that fails is reported as not made, so nothing may stay behind
    // that would apply it later. Only a killed process leaves `pending.json`.
    // The note goes first: without it the revision can never reach the file.
    const withdraw = () => {
      rmSync(pending, { force: true });
      for (const name of entry.names.splice(last.names)) {
        rmSync(join(entry.folder, 'revisions', name), { force: true });
      }
      if (last.head === undefined) delete entry.head;
      else entry.head = last.head;
    };
    const moved = new FileStoreError('IO_ERROR', 'changed during the save');
    try {
      writeDurably(pending, JSON.stringify({ revision: meta.id, before } satisfies PendingSave));
      const lost = kept === undefined ? {} : { backup: kept };
      writeRevision(entry, record(text, preserved ? undefined : lost));
      writeDurably(entry.file, text, () => {
        const now = readFile(entry.file);
        if ((now === undefined ? null : fileSha(now)) !== before) throw moved;
      });
    } catch (error) {
      try {
        withdraw();
      } catch {
        // The first failure is the one to report.
      }
      if (error !== moved) throw error;
      return undefined;
    }
    // Only now is the file back, or written anew, under this history.
    spend(entry, spec);
    clearMarks(entry.folder, 'ambiguous', 'gone');
    // The save is made. A note left behind is cleared by the next reader.
    try {
      rmSync(pending, { force: true });
    } catch {
      // Nothing to report: the caller's change is in the file.
    }
    const tell = kept !== undefined && (!preserved || replace);
    return { preserved, ...(tell ? { backup: kept as string } : {}) };
  }

  /**
   * Finish a save that was interrupted between its revision and its file.
   * False when it could not be and is left for later; a caller that is about to
   * write gets the failure instead.
   */
  function recover(entry: Entry, writing = false): boolean {
    const finish = () => {
      const bytes = readFile(join(entry.folder, 'pending.json'));
      if (bytes === undefined) return true;
      const intent = readState<PendingSave>(bytes, isPendingSave);
      const head = entry.head;
      if (intent !== undefined && head?.meta.id === intent.revision) {
        const current = readFile(entry.file);
        // Only when nobody else wrote the file since: then finish the save.
        if ((current === undefined ? null : fileSha(current)) === intent.before) {
          writeDurably(entry.file, editedText(entry.path, head.spec, current).text);
        }
      }
      return true;
    };
    if (writing) finish();
    else if (attempt(finish) !== true) return false;
    attempt(() => discardPending(entry.folder));
    return true;
  }

  function metaFor(
    entry: Entry,
    spec: JsonValue,
    hash: string,
    actor: DocumentActor,
    at: string,
  ): RevisionMeta {
    const parent = entry.head?.meta.id ?? null;
    return {
      id: revisionIdOf({ documentId: entry.own, parent, hash, actor, at }),
      documentId: entry.own,
      parent,
      hash,
      specVersion: isPlainObject(spec) && typeof spec.version === 'number' ? spec.version : 1,
      actor: { ...actor },
      at,
    };
  }

  type External = 'changed' | 'invalid' | 'missing' | 'damaged';

  type Sync = { ok: true; external?: External; diagnostics?: Diagnostic[] } | StoreError;

  /**
   * Bring a document up to date with its file: finish an interrupted save,
   * record a first revision, and record edits made outside the store.
   */
  function reconcile(entry: Entry, writable: boolean, writing = false): Sync {
    if (entry.broken !== undefined) throw new FileStoreError('IO_ERROR', entry.broken);
    const unfinished = writable && entry.head !== undefined && !recover(entry, writing);
    const bytes = readFile(entry.file);
    const head = entry.head;
    // Recording over an unreadable record is for `recoverHistory` to decide.
    if (damaged(entry, bytes)) return { ok: true, external: 'damaged' };
    // The file still holds what the save replaces: not an edit to record.
    if (unfinished || (!writable && awaited(entry, bytes))) return { ok: true };
    if (bytes === undefined) {
      return head === undefined
        ? failure('DOCUMENT_NOT_FOUND', `no document at ${entry.path}`)
        : { ok: true, external: 'missing' };
    }
    if (head !== undefined && fileSha(bytes) === head.fileSha256) return { ok: true };
    if (unparsable(entry.path, bytes)) {
      return head === undefined
        ? failure('INVALID_DOCUMENT', `${entry.path} has not been shown to validate`)
        : { ok: true, external: 'invalid' };
    }
    const found = parsed(bytes);
    if (!found.ok || found.spec === undefined || found.hash === undefined) {
      return head === undefined
        ? failure('INVALID_DOCUMENT', `${entry.path} does not validate`, found.diagnostics)
        : { ok: true, external: 'invalid', diagnostics: found.diagnostics };
    }
    const spec =
      head === undefined
        ? nameDocumentIds(found.spec)
        : against(head, found.spec, found.hash, idsEverUsed(entry, writable));
    if (spec === undefined) return { ok: true };
    const hash = specHash(spec);
    const meta = metaFor(
      entry,
      spec,
      hash,
      { kind: 'system', name: head === undefined ? 'file' : 'external edit' },
      clock(),
    );
    if (head !== undefined) meta.message = 'edited outside AK Render';
    if (writable) {
      try {
        commit(entry, meta, spec, { held: bytes });
        return { ok: true };
      } catch (error) {
        // A read goes on where this document's folder keeps refusing; a write says so.
        if (writing || !(error instanceof FileStoreError && error.refusedWrite)) {
          throw error;
        }
      }
    }
    // Show the file as it is without recording it. The time is the file's, so
    // that every read names the same revision.
    const moved = entry.moved === undefined ? '' : `; ${entry.moved}`;
    const note = meta.message === undefined ? UNRECORDED : `${meta.message}; ${UNRECORDED}`;
    entry.head = {
      format: REVISION_FORMAT,
      meta: {
        ...metaFor(entry, spec, hash, meta.actor, changedAt(entry)),
        message: `${note}${moved}`,
        unrecorded: true,
      },
      fileSha256: fileSha(bytes),
      spec,
    };
    remember(entry, entry.head);
    return { ok: true };
  }

  /** The bytes each unrecorded revision this store handed out was read from. */
  const handedOut = new Map<string, { path: string; sha: string }>();

  function remember(entry: Entry, shown: RevisionRecord): void {
    handedOut.delete(shown.meta.id);
    handedOut.set(shown.meta.id, { path: entry.path, sha: shown.fileSha256 });
    for (const id of handedOut.keys()) {
      if (handedOut.size <= MOST_HANDED_OUT) break;
      handedOut.delete(id);
    }
  }

  /**
   * Whether `base` is what the file was called before it could be recorded,
   * and the file and its newest record still hold exactly what was shown then.
   * Recording it gave the same content a new name; nobody has changed it.
   */
  function sameAsShown(entry: Entry, base: string | null): boolean {
    const shown = base === null ? undefined : handedOut.get(base);
    if (shown === undefined || shown.path !== entry.path) return false;
    const bytes = readFile(entry.file);
    return (
      bytes !== undefined && fileSha(bytes) === shown.sha && entry.head?.fileSha256 === shown.sha
    );
  }

  /** The time a file that was not recorded is shown under. */
  const changedAt = (entry: Entry) =>
    new Date(Number(statOf(entry.file)?.mtimeMs ?? 0)).toISOString();

  /**
   * The head, when `revision` is what it was called before it could be
   * recorded: the folder turned writable between two steps of one answer.
   */
  function sinceRecorded(entry: Entry, revision: string): RevisionRecord | undefined {
    const meta = entry.head?.meta;
    if (meta === undefined) return undefined;
    const { documentId, parent, hash, actor } = meta;
    const shown = revisionIdOf({ documentId, parent, hash, actor, at: changedAt(entry) });
    return shown === revision ? entry.head : undefined;
  }

  /** Whether an interrupted save still has to replace these bytes. */
  function awaited(entry: Entry, bytes: Buffer | undefined): boolean {
    const note = attempt(() => readFile(join(entry.folder, 'pending.json')));
    const intent = note === undefined ? undefined : readState<PendingSave>(note, isPendingSave);
    return (
      intent !== undefined &&
      intent.revision === entry.head?.meta.id &&
      (bytes === undefined ? null : fileSha(bytes)) === intent.before
    );
  }

  function readOnly(): FileStoreError {
    const error = new FileStoreError(
      'PERMISSION_DENIED',
      `permission denied: the documents folder is not writable; ${NOT_WRITABLE_NEXT}`,
    );
    error.refusedWrite = true;
    return error;
  }

  /**
   * Whether history could be kept here, asked before there is any: a folder of
   * a name nobody else uses is made and taken away again.
   */
  function canStart(): boolean {
    const probe = join(root, `${HISTORY_DIR}.probe-${process.pid}-${probes++}`);
    try {
      mkdirSync(probe);
    } catch {
      return false;
    }
    attempt(() => rmdirSync(probe));
    return true;
  }
  let probes = 0;

  /**
   * Whether a write of this file is bound to fail: no lock can be taken here,
   * or the folder's mode says so. Nothing is written to find out.
   */
  function sealed(entry: Entry, writable: boolean): boolean {
    if (!writable) return true;
    try {
      accessSync(dirname(entry.file), constants.W_OK);
      return false;
    } catch (error) {
      return ['EACCES', 'EPERM', 'EROFS'].includes(errnoOf(error) ?? '');
    }
  }

  function notFound(id: string): StoreError {
    const paths = contested.get(id);
    const unsure = disputed.get(id);
    const why =
      paths !== undefined
        ? `: ${paths.join(' and ')} both claim that id; name one by its path`
        : unsure !== undefined
          ? `: the history of ${unsure.join(' and ')} names more than one document; name it by its path`
          : '';
    return failure('DOCUMENT_NOT_FOUND', `no document "${id}"${why}`);
  }

  const taken = (id: string) =>
    failure('REVISION_CONFLICT', `ALREADY_EXISTS: document "${id}" already exists`);

  function unreadableInfo(entry: Entry, reason: string): FileDocumentInfo {
    return {
      id: entry.id,
      path: entry.path,
      title: titleOf(undefined, entry.path),
      status: 'unreadable',
      revision: null,
      revisions: entry.names.length,
      headRevision: entry.names.length,
      reason,
    };
  }

  /** One file that cannot be read is reported, never a failure of the whole list. */
  function examined(
    entry: Entry,
    remembered: boolean,
  ): { info: FileDocumentInfo; records: boolean } | undefined {
    const failed = (reason: string) => ({ info: unreadableInfo(entry, reason), records: false });
    if (entry.broken !== undefined) return failed(entry.broken);
    try {
      return describeEntry(entry, remembered);
    } catch (error) {
      return failed(error instanceof Error ? error.message : String(error));
    }
  }

  /** One document as it is now: what a write may be decided on. */
  const infoOf = (entry: Entry) => examined(entry, false)?.info;

  /** What the text of a file without history is to a listing. */
  function judgeUntracked(bytes: Buffer): Verdict {
    let value: unknown;
    const content = unmarked(bytes);
    try {
      value = parseSpec(content);
    } catch (error) {
      // Say what is wrong with a file that was meant to be a Page Spec.
      return looksLikeSpec(content)
        ? { is: 'broken', reason: (error as Error).message }
        : { is: 'other' };
    }
    // Only files that look like a Page Spec or a deck are documents.
    if (isDeckSpec(value)) {
      if (!isDocumentShape(value)) return { is: 'other' };
    } else {
      if (!isPlainObject(value) || !Array.isArray(value.blocks)) return { is: 'other' };
      // With no `version`, only blocks that name their type tell a page apart.
      const typed = value.blocks.every(
        (block) => isPlainObject(block) && typeof block.type === 'string',
      );
      if (value.version === undefined && (value.blocks.length === 0 || !typed)) {
        return { is: 'other' };
      }
    }
    const spec = value as JsonValue;
    if (!isUtf8(bytes)) return { is: 'broken', reason: NOT_UTF8 };
    const records = parsed(bytes).ok;
    return { is: 'untracked', title: titleIn(spec), records, deck: isDeckSpec(value) };
  }

  /** What a file that no longer has the head's bytes is to a listing. */
  function judgeEdited(bytes: Buffer, head: RevisionRecord): Verdict {
    const found = parsed(bytes);
    if (!found.ok) return { is: 'invalid' };
    const changed = against(head, found.spec as JsonValue, found.hash as string) !== undefined;
    return changed ? { is: 'changed', title: titleIn(found.spec) } : { is: 'clean' };
  }

  function describeEntry(
    entry: Entry,
    remembered: boolean,
  ): { info: FileDocumentInfo; records: boolean } | undefined {
    // Taken before the read: a change after it shows in the next stamp.
    const stamp = fileStamp(entry.file);
    const bytes = readFile(entry.file);
    const head = entry.head;
    const key = stamp === undefined ? undefined : `${stamp} ${head?.meta.id ?? ''}`;
    const judged = (judge: () => Verdict) =>
      remembered ? verdicts(entry.path, key, judge) : judge();
    let status: FileStatus = 'clean';
    let title = head === undefined ? undefined : titleIn(head.spec);
    let records = false;
    let deck = isDeckSpec(head?.spec);
    // A large file is not parsed to be listed, however new it is.
    let unparsed = false;
    let unfit: 'missing' | 'invalid' | undefined;
    let reason: string | undefined;
    if (damaged(entry, bytes)) {
      status = 'damaged';
      unparsed = bytes !== undefined && tooLarge(bytes);
      const found = bytes === undefined || unparsed ? undefined : parsed(bytes);
      if (found?.ok) title = titleIn(found.spec);
      if (bytes === undefined) unfit = 'missing';
      else if (found === undefined ? large?.invalid?.(entry.path) === true : !found.ok) {
        unfit = 'invalid';
      }
    } else if (head === undefined && bytes !== undefined && tooLarge(bytes)) {
      const content = unmarked(bytes);
      if (!looksLikeSpec(content) && !namesAtTop(content, 'blocks')) return undefined;
      status = 'untracked';
      unparsed = true;
      deck = saysDeck(content);
    } else if (head === undefined) {
      if (bytes === undefined) return undefined;
      const found = judged(() => judgeUntracked(bytes));
      if (found.is === 'broken') {
        const info = unreadableInfo(entry, found.reason);
        if (saysDeck(unmarked(bytes))) info.deck = true;
        return { info, records: false };
      }
      if (found.is !== 'untracked') return undefined;
      status = 'untracked';
      title = found.title;
      records = found.records;
      deck = found.deck;
    } else if (bytes === undefined) status = 'missing';
    else if (fileSha(bytes) !== head.fileSha256 && tooLarge(bytes)) {
      status = 'changed';
      unparsed = true;
    } else if (fileSha(bytes) !== head.fileSha256) {
      const found = judged(() => judgeEdited(bytes, head));
      if (found.is === 'invalid') {
        status = 'invalid';
        if (!isUtf8(bytes)) reason = NOT_UTF8;
      } else if (found.is === 'changed') {
        status = 'changed';
        title = found.title;
        records = true;
      }
    }
    const info: FileDocumentInfo = {
      id: entry.id,
      path: entry.path,
      title: ownTitle(title, bytes) ?? titleOf(undefined, entry.path),
      status,
      revision: head === undefined ? null : { ...head.meta, documentId: entry.id },
      revisions: entry.names.length,
      headRevision: headNumber(entry, status === 'damaged'),
      ...(entry.note === undefined ? {} : { note: entry.note, noteFiles: entry.noteFiles ?? [] }),
      ...(unparsed ? { unparsed: true as const } : {}),
      ...(deck ? { deck: true as const } : {}),
      ...(status === 'missing' && attempt(() => onlyExported(entry.folder, entry.names, false))
        ? { spentCopy: true as const }
        : {}),
      ...(bytes !== undefined && status !== 'damaged' && !namesAtTop(unmarked(bytes), 'version')
        ? { unversioned: true as const }
        : {}),
      ...(unfit === undefined ? {} : { file: unfit }),
      ...(reason === undefined ? {} : { reason }),
    };
    // Something that is no file stands where the file was; nothing can be written.
    const there = status === 'missing' || status === 'damaged' ? standing(entry.file) : undefined;
    if (there !== undefined) info.blocked = there;
    return { info, records };
  }

  /** What stands at `file` that is no file, if anything. */
  function standing(file: string): string | undefined {
    const there = statOf(file);
    if (there === undefined || there.isFile()) return undefined;
    if (there.isSymbolicLink()) return 'a symbolic link';
    return there.isDirectory() ? 'a folder' : 'not a regular file';
  }

  /** Nothing is written over, or moved with, what only stands in a file's place. */
  function refuseBlocked(entry: Entry, writable: boolean): void {
    const there = standing(entry.file);
    if (there === undefined) return;
    // A damaged history also needs its file back before anything can be written.
    const next = damaged(entry, undefined)
      ? `, then recreate ${entry.path} and recover the history`
      : '';
    // Nothing can be taken out of the way in a folder that cannot be written.
    const first = sealed(entry, writable) ? 'Make the folder writable, then remove' : 'Remove';
    throw new FileStoreError(
      'FILE_BLOCKED',
      `${entry.path} is ${there}, not a file; nothing was changed. ${first} or move it${next}`,
    );
  }

  /** The number `sequences` gives the revision a write would build on. */
  function headNumber(entry: Entry, lost: boolean): number {
    const number = (name: string) => Number(REVISION_FILE.exec(name)?.[1]);
    const newest = entry.names.at(-1);
    if (lost) return newest === undefined ? 0 : number(newest);
    const head = entry.head;
    if (head === undefined || head.meta.unrecorded) return 0;
    const name = entry.names.find((found) => REVISION_FILE.exec(found)?.[2] === head.meta.id);
    return name === undefined ? entry.names.length + 1 : number(name);
  }

  function lookup(entries: Entry[], reference: string): Entry | undefined {
    return (
      entries.find((entry) => entry.id === reference) ??
      entries.find((entry) => entry.path === reference)
    );
  }

  function record(entry: Entry, revision: string): RevisionRecord | undefined {
    const name = entry.names.find((candidate) => REVISION_FILE.exec(candidate)?.[2] === revision);
    return name === undefined ? undefined : readRevision(entry.folder, name);
  }

  /**
   * Whether the entry answers to `id` on its own evidence: its newest record,
   * its `id` file, or its path. Only the second needs a read.
   */
  function names(entry: Entry, id: string): boolean {
    if (entry.head?.meta.documentId === id || notedId(entry.folder) === id) return true;
    for (let n = 1; n <= 100; n += 1) {
      if (documentIdFrom(n === 1 ? entry.path : `${entry.path}#${n}`) === id) return true;
    }
    return false;
  }

  /** Refuse to write a history that another document's id led to. */
  function misaddressed(entry: Entry): StoreError | undefined {
    const stray = [entry.id, entry.own].find((id) => !names(entry, id));
    return stray === undefined
      ? undefined
      : failure(
          'INVALID_DOCUMENT',
          `the history of ${entry.path} does not name "${stray}"; nothing was changed`,
        );
  }

  function checkRequest(id: string, at: string): StoreError | undefined {
    const bad = (path: string, message: string) =>
      failure('INVALID_DOCUMENT', message, [
        { code: 'SPEC_VALIDATION_ERROR', severity: 'error', message, path },
      ]);
    if (!isDocumentId(id))
      return bad('id', 'a document id is 1 to 64 lowercase letters, digits or dashes');
    if (!ISO_TIMESTAMP.test(at)) return bad('at', 'at must be an ISO 8601 UTC timestamp');
    return undefined;
  }

  const headMeta = (entry: Entry): RevisionMeta => ({
    ...(entry.head as RevisionRecord).meta,
    documentId: entry.id,
  });

  const unreadable = (entry: Entry) =>
    failure(
      'INVALID_DOCUMENT',
      `the newest history record of ${entry.path} cannot be read; nothing was changed. Recover the history to record the file as a new revision`,
    );

  /** Validate and write a new revision on an entry whose base already matched. */
  function write(
    entry: Entry,
    request: FileSaveRequest | CreateDocumentRequest,
    at: string,
    external: External | undefined,
    writable: boolean,
  ): FileSaveResult {
    const prepared = prepareDocumentSpec(request.spec, hook);
    if (!prepared.ok || prepared.spec === undefined || prepared.hash === undefined) {
      return failure('INVALID_DOCUMENT', 'the spec does not validate', prepared.diagnostics);
    }
    if (!writable) throw readOnly();
    const warnings = prepared.diagnostics.filter((item) => item.severity !== 'error');
    const head = entry.head;
    const mark = request.idempotency;
    const fits = (text: unknown) =>
      typeof text === 'string' && text.length > 0 && text.length <= 200;
    if (mark !== undefined && !(fits(mark.key) && fits(mark.fingerprint))) {
      return failure(
        'INVALID_DOCUMENT',
        'an idempotency key and fingerprint are 1 to 200 characters',
      );
    }
    const done = (
      meta: RevisionMeta,
      unchanged: boolean,
      kept: { preserved: boolean; backup?: string } = { preserved: true },
    ): FileSaveResult => ({
      ok: true,
      ...kept,
      document: {
        id: entry.id,
        spec: structuredClone(unchanged && head ? head.spec : (prepared.spec as JsonValue)),
        revision: { ...meta, documentId: entry.id },
      },
      unchanged,
      diagnostics: warnings,
    });
    if (head !== undefined && head.meta.hash === prepared.hash) {
      if (external === undefined) return done(head.meta, true);
      const current = readFile(entry.file);
      const saved = current === undefined ? undefined : backup(entry, current);
      const rewritten = editedText(entry.path, head.spec, current);
      writeDurably(entry.file, rewritten.text);
      // Same revision, but the file was written: not an unchanged answer.
      return done(head.meta, false, {
        preserved: rewritten.preserved,
        ...(saved === undefined ? {} : { backup: saved }),
      });
    }
    const meta = metaFor(entry, prepared.spec, prepared.hash, request.actor, at);
    if (prepared.applied.length > 0 && prepared.from !== undefined) {
      meta.migratedFrom = prepared.from;
    }
    if (request.message !== undefined) meta.message = request.message.slice(0, 200);
    const written = commit(entry, meta, prepared.spec, {
      ...(external === undefined ? {} : { replace: true }),
      ...(typeof request.spec === 'string' ? { source: request.spec } : {}),
      ...(mark === undefined
        ? {}
        : { idempotency: { key: mark.key, fingerprint: mark.fingerprint } }),
    });
    if (written === undefined) {
      reconcile(entry, true);
      return {
        ...failure(
          'REVISION_CONFLICT',
          `${entry.path} changed while it was being saved; load it again and reapply the edit`,
        ),
        ...(entry.head === undefined ? {} : { head: headMeta(entry) }),
      };
    }
    return done(meta, false, written);
  }

  /** The revisions of a reconciled document, newest first. */
  function listed(
    entry: Entry,
    id: string,
    listOptions: ListRevisionsOptions,
    limit: number,
    writable: boolean,
  ): ListRevisionsResult {
    let newest = entry.names.length - 1;
    // A folder that cannot be written can hold a file newer than its history.
    const unrecorded = entry.head?.meta.unrecorded ? headMeta(entry) : undefined;
    if (listOptions.before !== undefined && listOptions.before !== unrecorded?.id) {
      const index = entry.names.findIndex(
        (name) => REVISION_FILE.exec(name)?.[2] === listOptions.before,
      );
      if (index === -1) {
        return failure(
          'DOCUMENT_NOT_FOUND',
          `document "${id}" has no revision "${listOptions.before}"`,
        );
      }
      newest = index - 1;
    }
    const revisions: RevisionMeta[] =
      unrecorded !== undefined && listOptions.before === undefined ? [unrecorded] : [];
    const records = summaries(entry, writable);
    for (let index = newest; index >= 0 && revisions.length < limit; index -= 1) {
      const found = records.get(entry.names[index] as string);
      if (found !== undefined) revisions.push({ ...found.meta, documentId: entry.id });
    }
    return { ok: true, revisions };
  }

  /** Each record's number; 0 for what is shown without being recorded. */
  function numbered(entry: Entry): Map<string, number> {
    const numbers = new Map<string, number>();
    for (const name of [...movedAside(entry.folder), ...entry.names].sort()) {
      const [, sequence, id] = REVISION_FILE.exec(name) as RegExpExecArray;
      numbers.set(id as string, Number(sequence));
    }
    // No number: a save must never be based on what was not recorded.
    if (entry.head?.meta.unrecorded) numbers.set(entry.head.meta.id, 0);
    return numbers;
  }

  const store: FileDocumentStore = {
    root,

    async load(id, loadOptions = {}): Promise<LoadResult> {
      return locked((writable): LoadResult => {
        const entry = lookup(scan(writable), id);
        if (entry === undefined) return notFound(id);
        const synced = reconcile(entry, writable);
        if (!synced.ok) return synced;
        const { revision } = loadOptions;
        // What was not recorded has no record to read; it is the head in hand.
        const shown = entry.head?.meta.unrecorded ? entry.head : undefined;
        const stored =
          revision === undefined
            ? entry.head
            : revision === shown?.meta.id
              ? shown
              : (record(entry, revision) ?? sinceRecorded(entry, revision));
        if (synced.external === 'damaged' && loadOptions.revision === undefined) {
          return unreadable(entry);
        }
        if (stored === undefined) {
          return failure(
            'DOCUMENT_NOT_FOUND',
            `document "${id}" has no revision "${loadOptions.revision}"`,
          );
        }
        const migrated = migrateDocumentSpec(structuredClone(stored.spec), hook);
        if ('diagnostics' in migrated) {
          return failure(
            'INVALID_DOCUMENT',
            'the stored spec cannot be migrated',
            migrated.diagnostics,
          );
        }
        return {
          ok: true,
          document: {
            id: entry.id,
            spec: migrated.spec,
            revision: { ...stored.meta, documentId: entry.id },
          },
          hash: specHash(migrated.spec),
          migrated: migrated.applied,
        };
      });
    },

    async save(request): Promise<FileSaveResult> {
      const at = request.at ?? clock();
      const refused = checkRequest(request.id, at);
      if (refused !== undefined) return refused;
      return locked((writable): FileSaveResult => {
        // Without this a folder that cannot record an outside edit would
        // answer every save with a conflict no reload can settle.
        if (!writable) throw readOnly();
        const entries = scan(writable);
        let entry = entries.find((item) => item.id === request.id);
        if (entry === undefined && (contested.has(request.id) || disputed.has(request.id))) {
          return request.baseRevision === null ? taken(request.id) : notFound(request.id);
        }
        // Refused before anything is recorded, so the history stays as it is.
        if (entry !== undefined && request.baseRevision === null && entry.names.length > 0) {
          return {
            ...taken(request.id),
            ...(entry.head === undefined ? {} : { head: headMeta(entry) }),
          };
        }
        let external: External | undefined;
        // Why a file in another encoding cannot be used, which "does not validate" hides.
        let encoding: Diagnostic[] = [];
        if (entry === undefined) {
          if (request.baseRevision !== null) {
            return failure(
              'DOCUMENT_NOT_FOUND',
              `document "${request.id}" does not exist yet; save it with baseRevision null`,
            );
          }
          let path = relativeDocumentPath(`${request.id}.yaml`);
          if (statOf(confine(root, path)) !== undefined) {
            return failure(
              'REVISION_CONFLICT',
              `${path} already exists and is not document "${request.id}"; choose another id, or move the file`,
            );
          }
          // The id is free and only the folder name is taken: use the next one.
          for (let n = 2; !freeName(path) || (n > 2 && statOf(confine(root, path))); n += 1) {
            path = relativeDocumentPath(`${request.id}-${n}.yaml`);
          }
          if (only !== undefined && !only.includes(path)) {
            throw new FileStoreError('PATH_NOT_ALLOWED', `${path} was not opened in this session`);
          }
          const file = confine(root, path);
          const fresh = { id: request.id, own: request.id, path, file };
          entry = { ...fresh, folder: folderOf(path), names: [] };
        } else {
          const refusal = misaddressed(entry);
          if (refusal !== undefined) return refusal;
          refuseBlocked(entry, writable);
          confine(root, entry.path);
          const synced = reconcile(entry, writable, true);
          if (!synced.ok) return synced;
          external = synced.external;
          encoding = synced.diagnostics?.filter((item) => item.message === NOT_UTF8) ?? [];
          if (external === 'damaged') return unreadable(entry);
        }
        const headId = entry.head?.meta.id ?? null;
        if (request.baseRevision !== headId && !sameAsShown(entry, request.baseRevision)) {
          return {
            ...failure(
              'REVISION_CONFLICT',
              `document "${request.id}" is at ${headId}, not ${String(request.baseRevision)}; load it again and reapply the edit`,
            ),
            ...(entry.head === undefined ? {} : { head: headMeta(entry) }),
          };
        }
        if (
          (external === 'invalid' || external === 'missing') &&
          request.overwriteExternal !== true
        ) {
          return {
            ...failure(
              'REVISION_CONFLICT',
              external === 'missing'
                ? `${entry.path} was deleted outside AK Render; nothing was written. Bring the file back, or restore a revision and confirm that the file is written again`
                : `${entry.path} was edited outside AK Render and does not validate${encoding.length > 0 ? ` (${NOT_UTF8})` : ''}; nothing was written. Fix the file, or restore a revision and confirm that it is replaced`,
              encoding,
            ),
            ...(entry.head === undefined ? {} : { head: headMeta(entry) }),
          };
        }
        return write(entry, request, at, external, writable);
      });
    },

    async revisions(id, listOptions = {}): Promise<ListRevisionsResult> {
      return locked((writable): ListRevisionsResult => {
        const entry = lookup(scan(writable), id);
        if (entry === undefined) return notFound(id);
        const synced = reconcile(entry, writable);
        if (!synced.ok) return synced;
        const requested = listOptions.limit;
        const limit =
          typeof requested === 'number' && Number.isFinite(requested)
            ? Math.min(Math.max(Math.trunc(requested), 1), 500)
            : 50;
        return listed(entry, id, listOptions, limit, writable);
      });
    },

    async snapshot(reference) {
      return locked((writable): HistorySnapshot => {
        const none = (list: ListRevisionsResult): HistorySnapshot => ({
          list,
          sequences: new Map(),
          damaged: false,
        });
        const entry = lookup(scan(writable), reference);
        if (entry === undefined) return none(notFound(reference));
        const synced = reconcile(entry, writable);
        if (!synced.ok) return none(synced);
        return {
          list: listed(entry, reference, {}, Number.POSITIVE_INFINITY, writable),
          sequences: numbered(entry),
          damaged: synced.external === 'damaged',
        };
      });
    },

    async list(listOptions = {}) {
      return locked((writable) => {
        const query = fold(listOptions.query ?? '').trim();
        const found: FileDocumentInfo[] = [];
        for (const entry of scan(writable)) {
          if (writable && entry.head !== undefined) recover(entry);
          const described = examined(entry, true);
          if (described === undefined) continue;
          let { info } = described;
          if (query !== '') {
            const content =
              entry.head?.spec ?? attempt(() => readFile(entry.file)?.toString('utf8'));
            const shown = isPlainObject(content) ? showTitle(content, info.title) : content;
            const text = `${info.title}\n${info.path}\n${textOf(shown)}`;
            if (!fold(text).includes(query)) continue;
          }
          const { from = 0, count = 0 } = listOptions.record ?? {};
          const wanted = found.length >= from && found.length < from + count;
          // Recording reads and checks the file again; nothing kept decides it.
          if (wanted && described.records) {
            try {
              if (reconcile(entry, writable).ok) {
                info.headRevision = headNumber(entry, false);
                if (entry.head?.meta.unrecorded) info.note ??= UNRECORDED;
              }
            } catch (error) {
              info = unreadableInfo(entry, error instanceof Error ? error.message : String(error));
            }
          }
          // In a folder that cannot be written, a file ahead of its history stays so.
          if (!writable && (info.status === 'untracked' || info.status === 'changed')) {
            info.note ??= UNRECORDED;
          }
          if (sealed(entry, writable)) info.unwritable = true;
          found.push(info);
        }
        return found;
      });
    },

    async retired() {
      return locked(() => walk().aside.flatMap((name) => attempt(() => retiredCopy(name)) ?? []));
    },

    sayHeld,

    async sequences(reference) {
      return locked((writable) => {
        const entry = lookup(scan(writable), reference);
        if (entry === undefined || !reconcile(entry, writable).ok) return new Map();
        return numbered(entry);
      });
    },

    async findIdempotent(reference, key) {
      return locked((writable): IdempotentRevision | undefined => {
        const entry = lookup(scan(writable), reference);
        if (entry === undefined || !reconcile(entry, writable).ok) return undefined;
        for (const [name, found] of [...summaries(entry, writable)].reverse()) {
          if (found.idempotency?.key !== key) continue;
          return {
            fingerprint: found.idempotency.fingerprint,
            revision: { ...found.meta, documentId: entry.id },
            sequence: Number(REVISION_FILE.exec(name)?.[1]),
            ...(found.layout === undefined ? {} : { layout: found.layout }),
          };
        }
        return undefined;
      });
    },

    async usedIds(reference) {
      return locked((writable) => {
        const entry = lookup(scan(writable), reference);
        return entry === undefined ? new Set<string>() : idsEverUsed(entry, writable);
      });
    },

    async recoverHistory(reference, request): Promise<FileSaveResult> {
      const at = request.at ?? clock();
      return locked((writable): FileSaveResult => {
        if (!writable) {
          throw readOnly();
        }
        const entry = lookup(scan(writable), reference);
        if (entry === undefined) return notFound(reference);
        const refusal = misaddressed(entry);
        if (refusal !== undefined) return refusal;
        refuseBlocked(entry, writable);
        confine(root, entry.path);
        const bytes = readFile(entry.file);
        if (!damaged(entry, bytes)) {
          return failure('INVALID_DOCUMENT', `the history of ${entry.path} needs no recovery`);
        }
        const found =
          bytes === undefined || unparsable(entry.path, bytes) ? undefined : parsed(bytes);
        if (!found?.ok || found.spec === undefined || bytes === undefined) {
          return failure(
            'INVALID_DOCUMENT',
            `${entry.path} must exist and validate before its history can be recovered: ${found === undefined && bytes === undefined ? 'recreate' : 'fix'} it first. A readable revision can still be exported (document export, with --revision)`,
            found?.diagnostics,
          );
        }
        const broken = entry.names.filter((name) => readRevision(entry.folder, name) === undefined);
        const head = entry.head;
        const spec =
          head === undefined
            ? nameDocumentIds(found.spec)
            : (against(head, found.spec, found.hash as string, idsEverUsed(entry, writable)) ??
              nameDocumentIds(head.spec));
        const meta = metaFor(entry, spec, specHash(spec), request.actor, at);
        meta.message = (request.message ?? 'history recovered from the file').slice(0, 200);
        // The new record first: a stop in between leaves the document readable.
        commit(entry, meta, spec, { held: bytes });
        const aside = join(entry.folder, 'damaged');
        for (const name of broken) {
          attempt(() => {
            ownedDirectory(aside);
            renameSync(join(entry.folder, 'revisions', name), join(aside, name));
            entry.names.splice(entry.names.indexOf(name), 1);
          });
        }
        return {
          ok: true,
          preserved: true,
          unchanged: false,
          diagnostics: found.diagnostics.filter((item) => item.severity !== 'error'),
          document: {
            id: entry.id,
            spec: structuredClone(spec),
            revision: { ...meta, documentId: entry.id },
          },
        };
      });
    },

    async writeExport(path, spec, actor, replace) {
      const parts = path.split('/');
      const hidden = parts.some((part) => part.startsWith('.') || part === 'node_modules');
      if (hidden || parts.length > MAX_DEPTH + 1 || !SPEC_FILE.test(path)) return false;
      const target = relativeDocumentPath(path);
      return locked((writable) => {
        if (!writable) throw readOnly();
        const entries = scan(writable);
        const prepared = prepareDocumentSpec(spec, hook);
        if (!prepared.ok || prepared.spec === undefined || prepared.hash === undefined) {
          throw new FileStoreError('IO_ERROR', 'the exported spec does not validate');
        }
        const file = confine(root, target, true);
        const there = statOf(file);
        if (!replace && there !== undefined) {
          throw new FileStoreError('ALREADY_EXISTS', `${target} exists; nothing was written`);
        }
        const at = clock();
        // The name of an earlier copy that is gone continues that history.
        const earlier = entries.find((entry) => entry.path === target && entry.names.length > 0);
        let entry =
          there === undefined && earlier && onlyExported(earlier.folder, earlier.names, writable)
            ? earlier
            : undefined;
        if (there === undefined && entry === undefined && !freeName(target)) {
          throw heldByHistory(target);
        }
        if (entry === undefined) {
          const taken = new Set(entries.map((other) => other.id));
          let id = documentIdFrom(`${target}|${at}`);
          for (let n = 2; taken.has(id); n += 1) id = documentIdFrom(`${target}|${at}|${n}`);
          entry = { id, own: id, path: target, file, folder: folderOf(target), names: [] };
        }
        const meta = metaFor(entry, prepared.spec, prepared.hash, actor, at);
        meta.message = EXPORTED;
        if (!commit(entry, meta, prepared.spec, { replace, absent: !replace })) {
          throw new FileStoreError(
            'IO_ERROR',
            `${target} changed during the export; nothing was written. Run the export again`,
          );
        }
        return readFile(file)?.toString('utf8') ?? '';
      });
    },

    async find(reference) {
      const look = (writable: boolean, able = writable) => {
        const entry = lookup(scan(writable), reference);
        const info = entry === undefined ? undefined : infoOf(entry);
        if (entry !== undefined && info !== undefined && sealed(entry, able)) {
          info.unwritable = true;
        }
        return info;
      };
      // Asking about a file creates nothing: with no history there is nothing
      // to lock, move or tidy.
      if (statOf(join(root, HISTORY_DIR)) === undefined) return look(false, canStart());
      return locked(look);
    },

    async create(request): Promise<FileSaveResult> {
      const path = relativeDocumentPath(request.path);
      if (only !== undefined && !only.includes(path)) {
        throw new FileStoreError('PATH_NOT_ALLOWED', `${path} was not opened in this session`);
      }
      const at = request.at ?? clock();
      return locked((writable): FileSaveResult => {
        if (!writable) {
          throw readOnly();
        }
        const file = confine(root, path);
        const entries = scan(writable);
        if (statOf(file) !== undefined) {
          throw new FileStoreError('ALREADY_EXISTS', `${path} already exists`);
        }
        if (!freeName(path)) throw heldByHistory(path);
        const taken = new Set([
          ...entries.map((entry) => entry.id),
          ...contested.keys(),
          ...disputed.keys(),
        ]);
        let id = documentIdFrom(`${path}|${at}`);
        for (let n = 2; taken.has(id); n += 1) id = documentIdFrom(`${path}|${at}|${n}`);
        const refused = checkRequest(id, at);
        if (refused !== undefined) return refused;
        const prepared = prepareDocumentSpec(request.spec, hook);
        if (!prepared.ok) {
          return failure('INVALID_DOCUMENT', 'the spec does not validate', prepared.diagnostics);
        }
        confine(root, path, true);
        return write(
          { id, own: id, path, file, folder: folderOf(path), names: [] },
          request,
          at,
          undefined,
          writable,
        );
      });
    },

    async rename(id, target) {
      const path = relativeDocumentPath(target);
      if (only !== undefined && !only.includes(path)) {
        throw new FileStoreError('PATH_NOT_ALLOWED', `${path} was not opened in this session`);
      }
      return locked((writable) => {
        if (!writable) {
          throw readOnly();
        }
        const entry = lookup(scan(writable), id);
        if (entry === undefined) return notFound(id);
        const refusal = misaddressed(entry);
        if (refusal !== undefined) return refusal;
        refuseBlocked(entry, writable);
        const synced = reconcile(entry, writable, true);
        if (!synced.ok) return synced;
        const file = confine(root, path, true);
        if (statOf(file) !== undefined) {
          throw new FileStoreError('ALREADY_EXISTS', `${path} already exists`);
        }
        // Freeing its own name would set aside the history being renamed.
        if (path === entry.path) {
          throw new FileStoreError('ALREADY_EXISTS', `${path} is already its name`);
        }
        if (!freeName(path)) throw heldByHistory(path);
        ownedDirectory(join(root, dirname(path), HISTORY_DIR));
        // What a killed create left there would be in the history's way.
        if (statOf(folderOf(path)) !== undefined) retire(folderOf(path));
        // Something may have taken the file's name since it was first looked at.
        refuseBlocked(entry, writable);
        // Noted first: a stop between the two renames is finished on next open.
        writeDurably(moveJournal, JSON.stringify({ from: entry.path, to: path }));
        try {
          if (statOf(entry.file) !== undefined) renameSync(entry.file, file);
        } catch (error) {
          attempt(() => rmSync(moveJournal, { force: true }));
          throw refused(error, `cannot rename ${entry.path}`);
        }
        try {
          renameSync(entry.folder, folderOf(path));
        } catch (error) {
          throw refused(error, `cannot rename the history of ${entry.path}`);
        }
        rmSync(moveJournal, { force: true });
        const moved = { ...entry, path, file, folder: folderOf(path) };
        const info = infoOf(moved);
        return info === undefined ? notFound(id) : { ok: true as const, info };
      });
    },
  };
  return store;
}

function failure(
  code: StoreErrorCode,
  message: string,
  diagnostics: StoreError['diagnostics'] = [],
): StoreError {
  return { ok: false, code, message, diagnostics };
}

/** Whether `text` reads back as exactly `spec`. */
function holds(text: string, spec: JsonValue, hook: MigrationHook): boolean {
  const found = prepareDocumentSpec(text.replace(BOM, ''), hook);
  return found.hash === specHash(spec);
}

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

function titleIn(spec: JsonValue | undefined): string | undefined {
  return isPlainObject(spec) && isPlainObject(spec.meta) && typeof spec.meta.title === 'string'
    ? spec.meta.title
    : undefined;
}

function titleOf(spec: JsonValue | undefined, path: string): string {
  return titleIn(spec) ?? basename(path).replace(SPEC_FILE, '');
}

/** Lowercase without diacritics, so "bao cao" finds "Báo cáo". */
function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/gu, 'd').toLowerCase();
}

/** Whether the text reads as if it was meant to be a Page Spec. */
/**
 * The title a document was given. A file with no version is recorded under a
 * stand-in title it does not have, so it keeps being listed by its file name.
 */
function ownTitle(title: string | undefined, bytes: Buffer | undefined): string | undefined {
  return title === UNNAMED_TITLE && bytes?.includes(UNNAMED_TITLE) !== true ? undefined : title;
}

/** For a file that is not parsed: whether a top-level key says it is a deck. */
function saysDeck(text: string): boolean {
  return /^(?:kind\s*:\s*["']?deck\b|\{?\s{0,4}"kind"\s*:\s*"deck")/mu.test(text);
}

function looksLikeSpec(text: string): boolean {
  if (!/(^|[{,])\s*"?version"?\s*:/mu.test(text)) return false;
  if (/"?blocks"?\s*:/u.test(text)) return true;
  return /"?kind"?\s*:\s*["']?deck\b/u.test(text) && /"?slides"?\s*:/u.test(text);
}

/** The prose of a spec for search; embedded files are left out. */
function textOf(value: unknown): string {
  if (typeof value === 'string') return value.startsWith('data:') ? '' : value;
  if (Array.isArray(value)) return value.map(textOf).join(' ');
  if (isPlainObject(value)) return Object.values(value).map(textOf).join(' ');
  return '';
}
