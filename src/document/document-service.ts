/**
 * Revision-safe reads and edits over any `DocumentStore`, shared by the local
 * MCP `document` tool and `ak-render document`.
 *
 * The action names, argument names and `DOC_*` refusals follow the hosted
 * `document` tool, so an agent learns one contract. Revisions are numbered
 * from 1 in the order they were saved, and a number never moves when an older
 * record is lost; the store's `r-…` id is accepted wherever a number is.
 *
 * Every answer is compact: outlines, named blocks, ids and diagnostics, never
 * HTML. A write names the revision it was made on; a stale one is refused with
 * the head and the blocks that changed since, and nothing is stored unless the
 * whole edit applies and validates.
 */

import type { LockOverride } from '../deck/agent/scoped-edit.js';
import { pinLockedCards } from '../deck/agent/scoped-edit.js';
import { deckOutline, deckTargets } from '../deck/outline.js';
import type { Diagnostic } from '../diagnostics.js';
import { canonicalStringify, isPlainObject, type JsonValue } from '../json.js';
import { blockSites, materializeIds } from '../spec/block-identity.js';
import { parseSpec } from '../spec/parse.js';
import { patch } from '../spec/patch.js';
import { specHash } from '../spec/spec-hash.js';
import { binds, blocksOf, isBlock, readBlocks, restoreBlocks } from './block-access.js';
import type { SpecDiff } from './block-diff.js';
import { documentIdFrom, isDocumentId } from './document-identity.js';
import {
  diffByKind,
  isDeckSpec,
  lockedChanges,
  nameDocumentIds,
  namedLocks,
  overriddenLocks,
} from './document-kind.js';
import { prepareDocumentSpec, UNNAMED_TITLE } from './document-spec.js';
import {
  type DocumentActor,
  type DocumentStore,
  type ListRevisionsResult,
  NOT_WRITABLE_NEXT,
  type RevisionMeta,
  type SaveResult,
  type StoreError,
} from './document-types.js';
import { keepStandIn, showTitle } from './stand-in-title.js';

export type DocErrorCode =
  | 'DOC_BAD_REQUEST'
  | 'DOC_FORBIDDEN'
  | 'DOC_NOT_FOUND'
  | 'DOC_CONFLICT'
  | 'DOC_REJECTED'
  /** The spec file cannot be written until the person replaces or fixes it. */
  | 'DOC_FILE_INVALID'
  | 'DOC_FILE_MISSING';

/** The call the caller should make next, in tool-argument form. */
export type NextCall = Record<string, unknown> & { action: string };

export interface DocRefusal {
  ok: false;
  code: DocErrorCode;
  message: string;
  currentRevision?: number;
  changedBlocks?: string[];
  changedDatasets?: string[];
  /** Deck slides and objects the write took away. */
  removedBlocks?: string[];
  changedFrame?: boolean;
  /** DOC_CONFLICT: blocks the refused edit targets that also changed. */
  overlap?: string[];
  diagnostics?: Diagnostic[];
  /** A restore or undo to be confirmed: the locks it would override. */
  overriddenLocks?: LockOverride[];
  next?: NextCall;
}

/** What a file-backed save may add: whether the file kept its layout. */
export interface SavedLayout {
  preserved?: boolean;
  /** The old file, relative to the documents directory. */
  backup?: string;
}

/** Said in the reply when a rewrite dropped what only the old file held. */
function layoutLost(backup: string | undefined): Record<string, unknown> {
  return {
    preserved: false,
    ...(backup === undefined ? {} : { backup }),
    message: `the comments, anchors or layout of the file could not be kept${
      backup === undefined ? '' : `; the file as it was is in ${backup}`
    }`,
  };
}

export type DocAnswer = DocRefusal | ({ ok: true } & Record<string, unknown>);

export interface IdempotencyRecord {
  fingerprint: string;
  answer: DocAnswer;
}

/** Remembers the outcome of a keyed write, so a retry replays it. */
export interface IdempotencyLog {
  get(key: string): IdempotencyRecord | undefined;
  set(key: string, record: IdempotencyRecord): void;
}

export const IDEMPOTENCY_KEYS = 64;

export function createMemoryIdempotencyLog(): IdempotencyLog {
  const records = new Map<string, IdempotencyRecord>();
  return {
    get: (key) => records.get(key),
    set: (key, record) => {
      records.delete(key);
      records.set(key, record);
      const oldest = records.keys().next().value;
      if (records.size > IDEMPOTENCY_KEYS && oldest !== undefined) records.delete(oldest);
    },
  };
}

export interface DocumentServiceOptions {
  store: DocumentStore;
  actor: DocumentActor;
  idempotency?: IdempotencyLog;
  /**
   * Revision id to the number the store saved it as, including records it can
   * no longer read. Without it numbers are positions in an unbroken history.
   */
  sequences?: (documentId: string) => Promise<ReadonlyMap<string, number>>;
  /**
   * The revisions, their numbers and `damaged`, read in one step. Separate
   * reads of a folder can see different things and pass for damage.
   */
  snapshot?: (documentId: string) => Promise<{
    list: ListRevisionsResult;
    sequences: ReadonlyMap<string, number>;
    damaged: boolean;
  }>;
  /** The revision a save made under this key, for a store that keeps keys. */
  findKey?: (
    documentId: string,
    key: string,
  ) => Promise<
    | {
        fingerprint: string;
        revision: RevisionMeta;
        sequence: number;
        layout?: { backup?: string };
      }
    | undefined
  >;
  /**
   * Every block id of every revision. Without it each readable revision is
   * loaded to collect them.
   */
  usedIds?: (documentId: string) => Promise<ReadonlySet<string>>;
  /** What the file of a document looks like now, for stores backed by files. */
  fileState?: (reference: string) => Promise<
    | {
        status: string;
        path: string;
        /** What the list calls it. */
        title?: string;
        note?: string;
        blocked?: string;
        /** With `damaged`: what also stops a recovery. */
        file?: 'missing' | 'invalid';
        /** With `invalid`: why, when "does not validate" would not say it. */
        reason?: string;
        /** The file cannot be written where it is. */
        unwritable?: true;
        /** A slide deck, the only kind with locks. */
        deck?: true;
      }
    | undefined
  >;
  /**
   * Whether the newest record is unreadable and the store will not write over
   * it. Assumed so when not given.
   */
  damaged?: (documentId: string) => Promise<boolean>;
  /** Make a damaged document writable again. */
  recover?: (documentId: string, actor: DocumentActor) => Promise<SaveResult>;
}

/** A keyed write, as the store keeps it in the revision it made. */
export interface RequestStamp {
  key: string;
  /** Hash of the whole request, so a key is not reused for another one. */
  fingerprint: string;
}

export const DOCUMENT_SERVICE_LIMITS = {
  summaryChars: 200,
  idempotencyKeyChars: 128,
  blocksPerRead: 50,
  outlineTextChars: 80,
  diagnostics: 10,
  pageDefault: 20,
  pageMax: 100,
} as const;

export interface OutlineEntry {
  key: string;
  type: string;
  /** The block's title or text, shortened. */
  text?: string;
  /** The containing block's key, for a nested block. */
  in?: string;
}

export interface DocumentService {
  create(args: Record<string, unknown>): Promise<DocAnswer>;
  /** Outline by default; `blocks` reads those blocks; `includeSpec` the spec. */
  get(args: Record<string, unknown>): Promise<DocAnswer>;
  patch(args: Record<string, unknown>): Promise<DocAnswer>;
  history(args: Record<string, unknown>): Promise<DocAnswer>;
  diff(args: Record<string, unknown>): Promise<DocAnswer>;
  restore(args: Record<string, unknown>): Promise<DocAnswer>;
  undo(args: Record<string, unknown>): Promise<DocAnswer>;
  /** Needs `confirm`, and a store that can recover. */
  recover(args: Record<string, unknown>): Promise<DocAnswer>;
  /** The spec at a revision, for an exporter. It never goes into a reply. */
  specAt(args: Record<string, unknown>): Promise<
    | DocRefusal
    | {
        ok: true;
        documentId: string;
        revision: number;
        spec: JsonValue;
        /** Set when a named revision stands in for a file that cannot be used. */
        file?: string;
        warning?: string;
      }
  >;
}

export function refusal(
  code: DocErrorCode,
  message: string,
  extra: Omit<DocRefusal, 'ok' | 'code' | 'message'> = {},
): DocRefusal {
  return { ok: false, code, message, ...extra };
}

/** Restoring and overwriting change what a person wrote, so they are never implied. */
export function confirmRequired(what: string, next: NextCall): DocRefusal {
  // The next call only looks: an approval is the person's to add, never offered.
  return refusal(
    'DOC_FORBIDDEN',
    `${what} needs confirm: true (--confirm); ask the person first, then repeat this call with it`,
    { next },
  );
}

/** The same edit sent under another documentId counts as a different request. */
const keyReused = (documentId: string): DocRefusal =>
  refusal(
    'DOC_BAD_REQUEST',
    'this idempotencyKey was already used for a different request (another documentId counts). Read the document first (get), then send what is still missing with a new idempotencyKey',
    { next: { action: 'get', documentId } },
  );

/** A document id, or whatever else the store finds a document by, such as a path. */
const isReference = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && value.length <= 400;

const badReference = (): DocRefusal =>
  refusal('DOC_BAD_REQUEST', 'documentId names a document: its id or its file path');

const isRefusal = (value: unknown): value is DocRefusal =>
  isPlainObject(value) && value.ok === false;

function fromStore(error: StoreError): DocRefusal {
  if (error.code === 'DOCUMENT_NOT_FOUND') {
    return refusal('DOC_NOT_FOUND', error.message, { next: { action: 'list' } });
  }
  return refusal('DOC_REJECTED', error.message, { diagnostics: capped(error.diagnostics) });
}

function capped(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  return diagnostics.slice(0, DOCUMENT_SERVICE_LIMITS.diagnostics);
}

interface History {
  documentId: string;
  /** The number a write must be based on. */
  head: number;
  /** The newest number ever saved; past `head` when that record was lost. */
  last: number;
  /** The readable revisions by number; a damaged record leaves a gap. */
  metas: ReadonlyMap<number, RevisionMeta>;
}

/** Every readable revision, newest first. */
async function allRevisions(
  store: DocumentStore,
  id: string,
): Promise<RevisionMeta[] | DocRefusal> {
  const newestFirst: RevisionMeta[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await store.revisions(id, {
      limit: 500,
      ...(before === undefined ? {} : { before }),
    });
    if (!page.ok) return fromStore(page);
    newestFirst.push(...page.revisions);
    const last = page.revisions.at(-1);
    if (last === undefined || last.parent === null) break;
    before = last.id;
  }
  return newestFirst;
}

const damaged = (why: string): DocRefusal =>
  refusal('DOC_REJECTED', `the revision history is damaged: ${why}; nothing was written`);

/**
 * Number the revisions. A position in what is left would shift when a record
 * is lost, and a stale base would then pass for the head.
 */
async function historyOf(
  options: DocumentServiceOptions,
  reference: string,
): Promise<History | DocRefusal> {
  const shot = await options.snapshot?.(reference);
  if (shot !== undefined && !shot.list.ok) return fromStore(shot.list);
  const found = shot?.list.ok ? shot.list.revisions : await allRevisions(options.store, reference);
  if (isRefusal(found)) return found;
  const documentId = found[0]?.documentId ?? reference;
  const metas = new Map<number, RevisionMeta>();
  const sequences = shot?.sequences ?? (await options.sequences?.(documentId));
  if (sequences === undefined || sequences.size === 0) {
    const oldestFirst = [...found].reverse();
    for (const [index, meta] of oldestFirst.entries()) {
      if (meta.parent !== (oldestFirst[index - 1]?.id ?? null)) {
        return damaged('a revision is missing');
      }
      metas.set(index + 1, meta);
    }
    return { documentId, head: metas.size, last: metas.size, metas };
  }
  for (const meta of found) {
    const number = sequences.get(meta.id);
    if (number === undefined || metas.has(number)) return damaged('two records share a number');
    metas.set(number, meta);
  }
  const last = Math.max(0, ...sequences.values());
  // What a store shows without recording it is numbered 0: once it can be
  // recorded it gets a real number, and a save based on 0 is refused.
  if (metas.has(0)) return { documentId, head: 0, last, metas };
  // An unreadable newest record only matters if the file moved on from the one
  // before it; otherwise that one is what the document holds.
  const current =
    metas.has(last) || (shot?.damaged ?? (await options.damaged?.(documentId)) ?? true)
      ? last
      : Math.max(0, ...metas.keys());
  return { documentId, head: current, last, metas };
}

function numberOf(history: History, value: unknown): number | undefined {
  if (typeof value === 'number') {
    if (value === 0) return history.metas.has(0) ? 0 : undefined;
    return Number.isSafeInteger(value) && value >= 1 && value <= history.last ? value : undefined;
  }
  if (typeof value !== 'string') return undefined;
  for (const [number, meta] of history.metas) if (meta.id === value) return number;
  // The CLI passes numbers as text.
  return /^(?:0|[1-9][0-9]*)$/u.test(value) ? numberOf(history, Number(value)) : undefined;
}

function publicRevision(meta: RevisionMeta, revision: number): Record<string, unknown> {
  return {
    revision,
    id: meta.id,
    at: meta.at,
    actor: meta.actor,
    ...(meta.unrecorded ? { unrecorded: true } : {}),
    ...(meta.message === undefined ? {} : { summary: meta.message }),
  };
}

function plain(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return undefined;
  const spans = value.map((span) => (isPlainObject(span) ? span.text : undefined));
  return spans.every((span) => typeof span === 'string') ? spans.join('') : undefined;
}

export function outline(spec: JsonValue): OutlineEntry[] {
  if (isDeckSpec(spec)) return deckOutline(spec);
  return blocksOf(spec).map(({ block, parent }) => {
    const text = plain(block.title) ?? plain(block.text) ?? plain(block.label);
    const max = DOCUMENT_SERVICE_LIMITS.outlineTextChars;
    return {
      key: block.id,
      type: block.type,
      ...(text === undefined
        ? {}
        : { text: text.length > max ? `${text.slice(0, max - 1)}…` : text }),
      ...(parent === undefined ? {} : { in: parent }),
    };
  });
}

function titleOf(spec: JsonValue): string {
  const meta = isPlainObject(spec) && isPlainObject(spec.meta) ? spec.meta : undefined;
  return typeof meta?.title === 'string' ? meta.title : '';
}

/** Give every block an id, so later edits and conflicts can name it. */
function withIds(spec: unknown): { spec: JsonValue } | DocRefusal {
  const parsed = readSpec(spec);
  if (isDeckSpec(parsed)) return { spec: nameDocumentIds(parsed as JsonValue) };
  const result = materializeIds(spec);
  if (result.ok) return { spec: result.spec };
  return refusal('DOC_REJECTED', 'the spec could not be read', {
    diagnostics: capped(result.diagnostics),
  });
}

/** Parsed text or data; unreadable input is passed on for the store to report. */
function readSpec(spec: unknown): unknown {
  try {
    return parseSpec(spec);
  } catch {
    return spec;
  }
}

/** Give each added block an id that no revision of the document had. */
function nameAddedBlocks(spec: JsonValue, everUsed: ReadonlySet<string>): JsonValue {
  const next = structuredClone(spec);
  const sites = blockSites(next);
  const used = new Set(everUsed);
  for (const { block } of sites) if (typeof block.id === 'string') used.add(block.id);
  for (const { block, id: derived } of sites) {
    if (typeof block.id === 'string') continue;
    let id = derived;
    for (let n = 2; used.has(id); n += 1) id = `${derived}-${n}`;
    block.id = id;
    used.add(id);
  }
  return next;
}

/**
 * The blocks a patch pointer reaches in `spec`: every `@id` it names, the
 * innermost block on the way, and everything inside when it ends on a block or
 * a list of blocks.
 */
function blocksAt(spec: JsonValue, pointer: string): string[] {
  const segments = pointer
    .split('/')
    .slice(1)
    .map((segment) => segment.replace(/~1/gu, '/').replace(/~0/gu, '~'));
  if (segments[0] === 'datasets') return readersOf(spec, segments.slice(1, 2));
  if (segments.length > 0 && segments[0] !== 'blocks') return [];
  const ids = new Set<string>();
  let value: unknown = spec;
  let innermost: string | undefined;
  for (const segment of segments) {
    if (segment.startsWith('@')) {
      const id = segment.slice(1);
      ids.add(id);
      value = blocksOf(spec).find(({ block }) => block.id === id)?.block;
    } else if (Array.isArray(value)) value = value[Number(segment)];
    else value = isPlainObject(value) ? value[segment] : undefined;
    if (isBlock(value)) innermost = value.id;
  }
  if (innermost !== undefined) ids.add(innermost);
  if (segments.length === 0 || isBlock(value) || (Array.isArray(value) && value.some(isBlock))) {
    const inside = isPlainObject(value) && !isBlock(value) ? value : { blocks: [value].flat() };
    for (const { block } of blocksOf(inside as JsonValue)) ids.add(block.id);
  }
  return [...ids];
}

function targetsOf(spec: JsonValue, ops: unknown): string[] {
  if (!Array.isArray(ops)) return [];
  const ids = new Set<string>();
  const reached = isDeckSpec(spec) ? deckTargets : blocksAt;
  for (const op of ops) {
    if (!isPlainObject(op)) continue;
    for (const pointer of [op.path, op.from]) {
      if (typeof pointer !== 'string') continue;
      for (const id of reached(spec, pointer)) ids.add(id);
    }
  }
  return [...ids];
}

/** Ids of the blocks that draw on any of these datasets. */
function readersOf(spec: JsonValue, datasets: readonly string[]): string[] {
  return blocksOf(spec)
    .filter(({ block }) => binds(block, datasets))
    .map(({ block }) => block.id);
}

const datasetsOf = (spec: JsonValue): Record<string, JsonValue> =>
  isPlainObject(spec) && isPlainObject(spec.datasets) ? spec.datasets : {};

interface Changes {
  removedBlocks?: string[];
  changedBlocks: string[];
  changedDatasets?: string[];
  changedFrame?: boolean;
}

/** What moved between two specs, counting a block whose data changed. */
function changesBetween(before: JsonValue, after: JsonValue, diff: SpecDiff): Changes {
  const [was, now] = [datasetsOf(before), datasetsOf(after)];
  const datasets = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter(
    (name) => canonicalStringify(was[name] ?? null) !== canonicalStringify(now[name] ?? null),
  );
  const blocks = new Set([
    ...diff.blocks.map((change) => change.id),
    ...readersOf(before, datasets),
    ...readersOf(after, datasets),
  ]);
  // A deck says what an edit took away, above all when it replaces the deck.
  const removed = isDeckSpec(before)
    ? diff.blocks.filter((change) => change.kind === 'removed').map((change) => change.id)
    : [];
  return {
    changedBlocks: [...blocks],
    ...(removed.length > 0 ? { removedBlocks: removed } : {}),
    ...(datasets.length > 0 ? { changedDatasets: datasets } : {}),
    ...(diff.document.length > 0 ? { changedFrame: true } : {}),
  };
}

/** Whether the edit discards what is there, and not only parts of it. */
function replacesAll(ops: unknown, spec: unknown): boolean {
  if (spec !== undefined) return true;
  return (
    Array.isArray(ops) &&
    ops.some(
      (op) =>
        isPlainObject(op) &&
        op.op !== 'test' &&
        (op.path === '' || op.path === '/blocks' || op.path === '/slides'),
    )
  );
}

function badBlocks(blocks: unknown): DocRefusal | undefined {
  const max = DOCUMENT_SERVICE_LIMITS.blocksPerRead;
  return blocks === undefined ||
    (Array.isArray(blocks) &&
      blocks.length > 0 &&
      blocks.length <= max &&
      blocks.every((key) => typeof key === 'string'))
    ? undefined
    : refusal('DOC_BAD_REQUEST', `blocks is a list of 1 to ${max} block ids`);
}

interface BroughtBack {
  spec: JsonValue;
  keptDatasets?: string[];
  keptAssets?: string[];
}

/** `blocks` of `target` over `head`, both as their revisions were written. */
function restoredOver(
  head: JsonValue,
  target: JsonValue,
  blocks: unknown,
  revision: number,
): DocRefusal | (BroughtBack & { unchanged: boolean }) {
  const made = restoreBlocks(head, target, blocks as string[]);
  if (made.ok) {
    const { keptDatasets, keptAssets } = made;
    return {
      spec: made.named,
      unchanged: canonicalStringify(made.spec) === canonicalStringify(head),
      ...(keptDatasets.length > 0 ? { keptDatasets } : {}),
      ...(keptAssets.length > 0 ? { keptAssets } : {}),
    };
  }
  return 'missing' in made
    ? refusal(
        'DOC_NOT_FOUND',
        `no block "${made.missing}" in revision ${revision} to bring back; nothing was written`,
      )
    : refusal('DOC_REJECTED', `nothing was written: ${made.message}`);
}

interface WriteArgs {
  documentId: string;
  baseRevision: unknown;
  summary: string | undefined;
  key: string | undefined;
  stamp?: RequestStamp;
}

export function createDocumentService(options: DocumentServiceOptions): DocumentService {
  const { store, actor } = options;
  // A store that keeps keys in its revisions needs no second record of them.
  const idempotency =
    options.idempotency ??
    (options.findKey === undefined ? createMemoryIdempotencyLog() : undefined);

  async function open(args: Record<string, unknown>): Promise<History | DocRefusal> {
    const reference = args.documentId;
    if (!isReference(reference)) return badReference();
    // A store may also find a document by its path; the history carries its id.
    return historyOf(options, reference);
  }

  /** A revision as it was written, ids left out where it left them out. */
  async function loadWritten(history: History, revision: number): Promise<JsonValue | DocRefusal> {
    const meta = history.metas.get(revision);
    if (meta === undefined) {
      return refusal('DOC_REJECTED', `revision ${revision} cannot be read`);
    }
    const loaded = await store.load(history.documentId, { revision: meta.id });
    if (!loaded.ok) return fromStore(loaded);
    return readSpec(loaded.document.spec) as JsonValue;
  }

  async function load(history: History, revision: number): Promise<JsonValue | DocRefusal> {
    const written = await loadWritten(history, revision);
    if (isRefusal(written)) return written;
    // A file written by hand may leave ids out; address its blocks by the
    // derived ids, which the first patch writes into it.
    const identified = withIds(written);
    return isRefusal(identified) ? identified : identified.spec;
  }

  /**
   * What a restore writes over `head`: the whole of revision `target`, or with
   * `blocks` only those of it.
   */
  async function broughtBack(
    history: History,
    head: JsonValue,
    target: number,
    blocks: unknown,
  ): Promise<DocRefusal | BroughtBack> {
    if (blocks === undefined) {
      const spec = await load(history, target);
      return isRefusal(spec) ? spec : { spec };
    }
    const now = await loadWritten(history, history.head);
    if (isRefusal(now)) return now;
    const then = await loadWritten(history, target);
    if (isRefusal(then)) return then;
    const made = restoredOver(now, then, blocks, target);
    if (isRefusal(made)) return made;
    const { unchanged, ...rest } = made;
    return unchanged ? { ...rest, spec: head } : rest;
  }

  /** The revision named by `args[name]`, or the head when it is not given. */
  async function read(
    args: Record<string, unknown>,
    name = 'revision',
  ): Promise<DocRefusal | { history: History; revision: number; spec: JsonValue }> {
    const history = await open(args);
    if (isRefusal(history)) return history;
    const { head } = history;
    const revision = args[name] === undefined ? head : numberOf(history, args[name]);
    if (revision === undefined) {
      return refusal('DOC_NOT_FOUND', `no revision ${String(args[name])}; the head is ${head}`, {
        next: { action: 'history', documentId: history.documentId },
      });
    }
    if (revision === head && !history.metas.has(head)) return unreadableHead(history);
    const spec = await load(history, revision);
    return isRefusal(spec) ? spec : { history, revision, spec };
  }

  /** The newest record is lost and the file holds something newer. */
  async function unreadableHead({ documentId, head, metas }: History): Promise<DocRefusal> {
    const refused = damaged(`revision ${head}, the newest, cannot be read`);
    if (options.recover === undefined) return refused;
    const info = await options.fileState?.(documentId);
    const openFirst = info?.unwritable ? 'make the folder writable, then ' : '';
    if (info?.file !== undefined) {
      // Recovering records the file, so there is nothing to suggest it for yet.
      const fix =
        info.blocked !== undefined
          ? `${info.path} is ${info.blocked}, not a file: ${openFirst}remove or move it, then recreate ${info.path}`
          : info.file === 'missing'
            ? `${info.path} is missing too: ${openFirst}recreate ${info.path}`
            : `${info.path} does not validate either: ${openFirst}fix ${info.path}`;
      const readable = Math.max(0, ...metas.keys());
      const export_ =
        readable === 0
          ? ''
          : `; revision ${readable} can still be read and exported (export, revision ${readable}, out)`;
      return {
        ...refused,
        message: `${refused.message}. ${fix} first, then recover${export_}`,
        next: { action: 'history', documentId },
      };
    }
    if (info?.unwritable) {
      // Recovering writes, so it is not the next call yet.
      return {
        ...refused,
        message: `${refused.message}. Make the folder writable, then recover: that sets the record aside and records the file as a new revision; ask the person first`,
        next: { action: 'history', documentId },
      };
    }
    return {
      ...refused,
      message: `${refused.message}. Recovering sets that record aside and records the file as a new revision: ask the person first`,
      next: { action: 'recover', documentId },
    };
  }

  /** What a document is called: a file with no title goes by its file name. */
  async function nameOf(id: string, spec: JsonValue): Promise<string> {
    const title = titleOf(spec);
    if (title !== UNNAMED_TITLE) return title;
    return (await options.fileState?.(id))?.title ?? title;
  }

  async function documentView(
    id: string,
    spec: JsonValue,
    head: number,
  ): Promise<Record<string, unknown>> {
    return { documentId: id, title: await nameOf(id, spec), headRevision: head };
  }

  async function conflict(history: History, base: number, ops: unknown): Promise<DocRefusal> {
    const { head, documentId } = history;
    const before = await load(history, base);
    const after = await load(history, head);
    let changes: Changes | undefined;
    let overlap: string[] = [];
    let reread: string[] = [];
    // A damaged record still conflicts; only the list of changes is lost.
    if (!isRefusal(before) && !isRefusal(after)) {
      changes = changesBetween(before, after, diffByKind(before, after));
      const changed = changes.changedBlocks;
      const targets = targetsOf(before, ops);
      overlap = targets.filter((target) => changed.includes(target));
      const present = new Set(blocksOf(after).map(({ block }) => block.id));
      reread = [...new Set([...targets, ...changed])]
        .filter((key) => present.has(key))
        .slice(0, DOCUMENT_SERVICE_LIMITS.blocksPerRead);
    }
    return refusal(
      'DOC_CONFLICT',
      `baseRevision ${base} is not the head ${head}; nothing was written. Re-read, then send your change again with baseRevision ${head}`,
      {
        currentRevision: head,
        ...changes,
        ...(overlap.length > 0 ? { overlap } : {}),
        next: { action: 'get', documentId, ...(reread.length > 0 ? { blocks: reread } : {}) },
      },
    );
  }

  function writeArgs(args: Record<string, unknown>): WriteArgs | DocRefusal {
    const { documentId, baseRevision, summary, idempotencyKey } = args;
    const limits = DOCUMENT_SERVICE_LIMITS;
    if (!isReference(documentId)) return badReference();
    if (
      summary !== undefined &&
      (typeof summary !== 'string' || summary.length > limits.summaryChars)
    ) {
      return refusal('DOC_BAD_REQUEST', `summary is at most ${limits.summaryChars} characters`);
    }
    if (
      idempotencyKey !== undefined &&
      (typeof idempotencyKey !== 'string' ||
        idempotencyKey === '' ||
        idempotencyKey.length > limits.idempotencyKeyChars)
    ) {
      return refusal(
        'DOC_BAD_REQUEST',
        `idempotencyKey must be 1 to ${limits.idempotencyKeyChars} characters`,
      );
    }
    return { documentId, baseRevision, summary, key: idempotencyKey };
  }

  /**
   * The answer of the revision that holds this key. It outlives a caller that
   * died before logging the outcome, and reaches one racing the first.
   */
  async function replayed(
    reference: string,
    stamp: RequestStamp,
    action: unknown,
  ): Promise<DocAnswer | undefined> {
    const found = await options.findKey?.(reference, stamp.key);
    if (found === undefined) return undefined;
    if (found.fingerprint !== stamp.fingerprint) return keyReused(reference);
    const history = await historyOf(options, reference);
    if (isRefusal(history)) return history;
    const problem = await fileProblem(reference);
    const number = found.sequence;
    const spec = await load(history, number);
    if (isRefusal(spec)) return spec;
    const before = number > 1 ? await load(history, number - 1) : spec;
    const moved = history.head !== number;
    const view = await documentView(history.documentId, spec, number);
    const { headRevision: _, ...saved } = view;
    // A restore or undo went over the revision before it: what it overrode can be told again.
    const overridden =
      (action === 'restore' || action === 'undo') && !isRefusal(before)
        ? overriddenLocks(before, spec)
        : [];
    return {
      ...(overridden.length > 0 ? { overriddenLocks: overridden } : {}),
      ok: true,
      replay: true,
      ...fileWarning(problem, history.head),
      // One revision is described. Once others have written, it is not the
      // head, and nothing here may pass for a base to write on.
      ...(moved
        ? {
            headMoved: true,
            currentRevision: history.head,
            message: `this write was saved as revision ${number}; the head has moved to ${history.head} since. Read the document again (get) before writing`,
            next: { action: 'get', documentId: history.documentId },
            document: { ...saved, revision: number },
          }
        : { document: view }),
      revision: {
        ...publicRevision(found.revision, number),
        ...(isRefusal(before) ? {} : changesBetween(before, spec, diffByKind(before, spec))),
      },
      ...(number === 1 ? { outline: outline(spec) } : {}),
      ...(found.layout === undefined ? {} : { layout: layoutLost(found.layout.backup) }),
    };
  }

  /**
   * A stale keyed write is answered ok only when the head already holds what it
   * asks for. Such an edit may have made no revision for its retry to be found
   * by; anything else was not done and stays a conflict.
   */
  async function alreadyHeld(
    parsed: WriteArgs,
    refused: DocRefusal,
    apply: (head: JsonValue, history: History) => Promise<JsonValue | DocRefusal>,
  ): Promise<DocAnswer> {
    if (parsed.stamp === undefined || refused.code !== 'DOC_CONFLICT') return refused;
    const history = await open({ documentId: parsed.documentId });
    if (isRefusal(history)) return refused;
    const meta = history.metas.get(history.head);
    if (meta === undefined) return refused;
    const now = await load(history, history.head);
    if (isRefusal(now)) return refused;
    const after = await apply(now, history);
    if (isRefusal(after) || canonicalStringify(after) !== canonicalStringify(now)) return refused;
    // The history holds the edit, but the file does not.
    const broken = await unusable(history.documentId, history.head);
    if (broken !== undefined) return broken;
    return {
      ok: true,
      unchanged: true,
      document: await documentView(history.documentId, now, history.head),
      revision: { ...publicRevision(meta, history.head), changedBlocks: [] },
    };
  }

  /** Every block id any revision ever had, so that none is given out again. */
  async function idsEverUsed(history: History): Promise<ReadonlySet<string>> {
    if (options.usedIds !== undefined) return options.usedIds(history.documentId);
    const kept = await store.usedIds?.(history.documentId);
    if (kept !== undefined) return kept;
    const used = new Set<string>();
    for (const revision of history.metas.keys()) {
      const spec = await load(history, revision);
      if (!isRefusal(spec)) for (const { block } of blocksOf(spec)) used.add(block.id);
    }
    return used;
  }

  /** What `ops`, or a whole `spec`, make of `base`. */
  async function edited(
    history: History,
    base: JsonValue,
    ops: unknown,
    spec: unknown,
  ): Promise<JsonValue | DocRefusal> {
    if (ops !== undefined) {
      const used = new Set(await idsEverUsed(history));
      // A copy is named by the patch itself, so it is told the spent ids.
      const result = patch(base, ops, { stableIds: true, used });
      if (!result.ok) {
        return refusal('DOC_REJECTED', 'nothing was written: the edit does not apply cleanly', {
          diagnostics: capped(result.diagnostics.filter((d) => d.severity === 'error')),
        });
      }
      // An operation that adds a node means a new node.
      if (isDeckSpec(base)) {
        return nameDocumentIds(result.spec as JsonValue, base, { used, carry: false });
      }
      for (const { block } of blocksOf(base)) used.add(block.id);
      return nameAddedBlocks(keepStandIn(result.spec, base) as JsonValue, used);
    }
    // A node sent without an id keeps the one of the node it continues. A spec
    // that cannot be read passes through for the store to report.
    const title = await nameOf(history.documentId, base);
    const kept = keepStandIn(readSpec(spec), base, title) as JsonValue;
    const next = nameDocumentIds(kept, base, { used: await idsEverUsed(history) });
    pinLockedCards(base, next);
    const locked = lockedChanges(base, next);
    return locked.length === 0
      ? next
      : refusal('DOC_REJECTED', 'nothing was written: the change breaks a lock', {
          diagnostics: capped(locked),
        });
  }

  /** Replay a keyed write; only successful outcomes are remembered. */
  async function once(
    parsed: WriteArgs,
    documentId: string,
    request: Record<string, unknown>,
    write: (keyed: WriteArgs) => Promise<DocAnswer>,
  ): Promise<DocAnswer> {
    const { key } = parsed;
    if (key === undefined) return write(parsed);
    const fingerprint = specHash(JSON.parse(JSON.stringify(request)) as JsonValue);
    const known = idempotency?.get(key);
    if (known !== undefined) {
      if (known.fingerprint !== fingerprint) return keyReused(documentId);
      const problem = await fileProblem(documentId);
      return { ...known.answer, ...fileWarning(problem, 0) } as DocAnswer;
    }
    const stamp = { key, fingerprint };
    let answer = await replayed(documentId, stamp, request.action);
    if (answer === undefined) {
      answer = await write({ ...parsed, stamp });
      // The same request may have been saved by another caller meanwhile.
      if (!answer.ok) answer = (await replayed(documentId, stamp, request.action)) ?? answer;
    }
    if (answer.ok) {
      try {
        idempotency?.set(key, { fingerprint, answer });
      } catch {
        // The write is made; a lost note must not report it as failed.
      }
    }
    return answer;
  }

  /** Append `spec` on the head the caller read. */
  async function commit(
    parsed: WriteArgs,
    history: History,
    before: JsonValue,
    spec: JsonValue,
    ops: unknown,
    overwrite = false,
  ): Promise<DocAnswer> {
    const { head, documentId: id } = history;
    let saved: Awaited<ReturnType<typeof store.save>>;
    try {
      saved = await store.save({
        id,
        spec,
        baseRevision: history.metas.get(head)?.id as string,
        actor,
        ...(parsed.summary === undefined ? {} : { message: parsed.summary }),
        ...(parsed.stamp === undefined ? {} : { idempotency: parsed.stamp }),
        ...(overwrite ? { overwriteExternal: true } : {}),
      });
    } catch (error) {
      // Said with what the person has to do, as a restore says it.
      const blocked = (error as { code?: unknown }).code === 'FILE_BLOCKED';
      const refused = blocked ? await unusable(id, head) : undefined;
      if (refused === undefined) throw error;
      return refused;
    }
    if (!saved.ok) {
      // Another writer saved between the read and this save.
      if (saved.code !== 'REVISION_CONFLICT') return fromStore(saved);
      const latest = await historyOf(options, id);
      if (isRefusal(latest)) return latest;
      // Refused with the same head: the store's own reason, such as a file
      // edited elsewhere into something invalid.
      if (latest.head !== head) return conflict(latest, head, ops);
      return (
        (await unusable(id, head)) ??
        refusal('DOC_CONFLICT', saved.message, {
          currentRevision: head,
          next: { action: 'get', documentId: id },
        })
      );
    }
    // The write is made: a busy store must not turn it into a failure.
    const revision = saved.unchanged
      ? head
      : ((await options.sequences?.(id).catch(() => undefined))?.get(saved.document.revision.id) ??
        head + 1);
    const { preserved, backup } = saved as SavedLayout;
    return {
      ok: true,
      ...(preserved === false ? { layout: layoutLost(backup) } : {}),
      ...(overwrite && backup !== undefined ? { replaced: { backup } } : {}),
      ...(saved.unchanged ? { unchanged: true } : {}),
      document: await documentView(id, saved.document.spec, revision),
      revision: {
        ...publicRevision(saved.document.revision, revision),
        ...changesBetween(before, saved.document.spec, diffByKind(before, saved.document.spec)),
      },
      ...(saved.diagnostics.length > 0 ? { diagnostics: capped(saved.diagnostics) } : {}),
    };
  }

  /** What stops the file of `reference` from being written, if anything. */
  async function fileProblem(reference: string) {
    const info = await options.fileState?.(reference);
    if (info === undefined) return undefined;
    const { status, path, note } = info;
    const { blocked, unwritable: kept } = info;
    const because = info.reason === undefined ? '' : ` (${info.reason})`;
    // A damaged history needs its file back too.
    const then = status === 'damaged' ? `, then recreate ${path} and recover the history` : '';
    const why =
      blocked !== undefined
        ? `${path} is ${blocked}, not a file; ${kept ? 'make the folder writable, then ' : ''}remove or move it${then}`
        : status === 'invalid'
          ? `${path} was edited by hand and does not validate${because}`
          : status === 'missing'
            ? `${path} was deleted outside AK Render`
            : undefined;
    const code: DocErrorCode = status === 'invalid' ? 'DOC_FILE_INVALID' : 'DOC_FILE_MISSING';
    return { status, path, why, note, blocked, code, unwritable: kept };
  }

  /** What an answer from the history says of a file that cannot be used. */
  function fileWarning(problem: Awaited<ReturnType<typeof fileProblem>>, revision: number) {
    if (problem?.why === undefined) return {};
    const source = revision === 0 ? 'the history' : `revision ${revision} from the history`;
    return {
      file: problem.status,
      warning: `${problem.why}; this is ${source}, not what the file holds`,
    };
  }

  /** The refusal of a write to such a file, with the call that replaces it. */
  async function unusable(documentId: string, head: number): Promise<DocRefusal | undefined> {
    const problem = await fileProblem(documentId);
    if (problem?.why === undefined) return undefined;
    const also = problem.note === undefined ? '' : ` (${problem.note})`;
    // Nothing can be written through a link or a folder, a restore included,
    // nor over any file in a folder that cannot be written.
    if (problem.blocked !== undefined || problem.unwritable) {
      const first = problem.blocked === undefined ? `. Make the folder writable first` : '';
      return refusal(problem.code, `${problem.why}; nothing was written${first}${also}`, {
        currentRevision: head,
        next: { action: 'get', documentId },
      });
    }
    return refusal(
      problem.code,
      `${problem.why}; nothing was written. Fix the file, or restore revision ${head} over it once the person agrees${also}`,
      {
        currentRevision: head,
        next: { action: 'restore', documentId, revision: head, baseRevision: head },
      },
    );
  }

  /** A file the folder would not let be recorded: no base can change it. */
  const notRecorded = () =>
    refusal(
      'DOC_REJECTED',
      `permission denied: the documents folder is not writable; ${NOT_WRITABLE_NEXT}`,
    );

  /**
   * That refusal, ahead of asking a person to confirm what cannot be done.
   * Asking records nothing: the answer comes from the file's state, not from
   * opening its history.
   */
  async function unwritable(documentId: string): Promise<DocRefusal | undefined> {
    const info = await options.fileState?.(documentId);
    return info?.unwritable ? notRecorded() : undefined;
  }

  /** The head, or a conflict when `baseRevision` is older than it. */
  async function atBase(
    parsed: WriteArgs,
    ops: unknown,
  ): Promise<DocRefusal | { history: History; spec: JsonValue }> {
    const history = await open({ documentId: parsed.documentId });
    if (isRefusal(history)) return history;
    const { head } = history;
    if (head === 0) return notRecorded();
    const base = numberOf(history, parsed.baseRevision);
    if (base === undefined) {
      return refusal(
        'DOC_BAD_REQUEST',
        `baseRevision must be the revision you last read; the head is ${head}`,
        { next: { action: 'get', documentId: parsed.documentId } },
      );
    }
    if (!history.metas.has(head)) return unreadableHead(history);
    if (base !== head) return conflict(history, base, ops);
    const spec = await load(history, head);
    return isRefusal(spec) ? spec : { history, spec };
  }

  /** What a patch would change, with its diagnostics; nothing is stored. */
  async function preview(parsed: WriteArgs, ops: unknown, spec: unknown): Promise<DocAnswer> {
    const current = await atBase(parsed, ops);
    if (isRefusal(current)) return current;
    const { head, documentId } = current.history;
    if (!isDeckSpec(current.spec)) {
      return refusal('DOC_BAD_REQUEST', 'dryRun previews an edit of a deck; nothing was done', {
        next: { action: 'get', documentId },
      });
    }
    const next = await edited(current.history, current.spec, ops, spec);
    if (isRefusal(next)) return { ...next, currentRevision: head };
    const { ok, diagnostics } = prepareDocumentSpec(next);
    if (!ok) {
      return refusal('DOC_REJECTED', 'nothing was written: the edit would not validate', {
        currentRevision: head,
        diagnostics: capped(diagnostics.filter((d) => d.severity === 'error')),
      });
    }
    return {
      ok: true,
      dryRun: true,
      document: await documentView(documentId, next, head),
      ...changesBetween(current.spec, next, diffByKind(current.spec, next)),
      ...(diagnostics.length > 0 ? { diagnostics: capped(diagnostics) } : {}),
    };
  }

  const restoreTarget = (history: History, args: Record<string, unknown>, action: string) =>
    action === 'undo' ? history.head - 1 : numberOf(history, args.revision);

  /** The locks a restore or undo would override; none when it cannot be told yet. */
  async function locksAtStake(
    documentId: string,
    args: Record<string, unknown>,
    action: string,
  ): Promise<LockOverride[]> {
    // Opening a history records the file, and a question records nothing that
    // it need not: only a deck has locks, and a file never recorded has no
    // earlier revision.
    const info = await options.fileState?.(documentId);
    if (info !== undefined && (info.deck !== true || info.status === 'untracked')) return [];
    const history = await open({ documentId });
    if (isRefusal(history)) return [];
    const target = restoreTarget(history, args, action);
    if (target === undefined || target < 1) return [];
    const head = await load(history, history.head);
    if (isRefusal(head)) return [];
    const made = await broughtBack(history, head, target, args.blocks);
    return isRefusal(made) ? [] : overriddenLocks(head, made.spec);
  }

  async function restoreTo(
    args: Record<string, unknown>,
    action: 'restore' | 'undo',
  ): Promise<DocAnswer> {
    const parsed = writeArgs(args);
    if (isRefusal(parsed)) return parsed;
    const bad = badBlocks(args.blocks);
    if (bad !== undefined) return bad;
    if (action === 'undo' && args.blocks !== undefined) {
      return refusal('DOC_BAD_REQUEST', 'undo takes no blocks; use restore with blocks');
    }
    const only = args.blocks === undefined ? '' : ` of ${(args.blocks as string[]).join(', ')}`;
    const problem = await fileProblem(parsed.documentId);
    if (problem?.blocked !== undefined) {
      const history = await open({ documentId: parsed.documentId });
      if (isRefusal(history)) return history;
      return (await unusable(history.documentId, history.head)) as DocRefusal;
    }
    if (args.confirm !== true) {
      const locks = await locksAtStake(parsed.documentId, args, action);
      const overriding = locks.length === 0 ? '' : `, overrides ${namedLocks(locks)},`;
      const what =
        problem?.why === undefined
          ? `${action}${only} brings back an earlier revision${overriding} and`
          : `${problem.why}. ${action}${only} writes over it, keeping what it holds as a backup${overriding}, and`;
      const kept = await unwritable(parsed.documentId);
      if (kept !== undefined) return kept;
      const refused = confirmRequired(what, { action: 'history', documentId: parsed.documentId });
      return locks.length === 0 ? refused : { ...refused, overriddenLocks: locks };
    }
    return once(parsed, parsed.documentId, { ...args, action }, async (keyed) => {
      const current = await atBase(keyed, undefined);
      if (isRefusal(current)) {
        return alreadyHeld(keyed, current, async (head, history) => {
          const wanted = numberOf(history, args.revision);
          if (wanted === undefined) return current;
          const made = await broughtBack(history, head, wanted, args.blocks);
          return isRefusal(made) ? made : made.spec;
        });
      }
      const { head, documentId } = current.history;
      const refused = await unusable(documentId, head);
      // Only a confirmed restore replaces a file that cannot be used.
      if (refused !== undefined && action === 'undo') return refused;
      const target = restoreTarget(current.history, args, action);
      if (target === undefined || target < 1) {
        return refusal(
          'DOC_BAD_REQUEST',
          action === 'undo'
            ? 'there is no earlier revision to undo to'
            : `restore needs the revision to bring back, 1 to ${head}`,
        );
      }
      const made = await broughtBack(current.history, current.spec, target, args.blocks);
      if (isRefusal(made)) return { ...made, currentRevision: head };
      const { spec, keptDatasets, keptAssets } = made;
      const summary =
        parsed.summary ??
        (action === 'undo'
          ? `Undo revision ${head}`
          : (only === ''
              ? `Restore revision ${target}`
              : `Restore${only} from revision ${target}`
            ).slice(0, DOCUMENT_SERVICE_LIMITS.summaryChars));
      const overridden = overriddenLocks(current.spec, spec);
      const next = { ...keyed, summary };
      const overwrite = refused !== undefined;
      const answer = await commit(next, current.history, current.spec, spec, undefined, overwrite);
      if (!answer.ok) return answer;
      return {
        ...answer,
        ...(overridden.length > 0 ? { overriddenLocks: overridden } : {}),
        ...(keptDatasets === undefined ? {} : { keptDatasets }),
        ...(keptAssets === undefined ? {} : { keptAssets }),
      };
    });
  }

  return {
    async create(args) {
      const { spec: input, summary, idempotencyKey } = args;
      if (input === undefined) return refusal('DOC_BAD_REQUEST', 'create needs a spec');
      if (args.documentId !== undefined && !isDocumentId(args.documentId)) {
        return refusal(
          'DOC_BAD_REQUEST',
          'documentId is 1 to 64 lowercase letters, digits or dashes',
        );
      }
      const parsed = writeArgs({
        documentId: args.documentId ?? 'new',
        summary,
        idempotencyKey,
      });
      if (isRefusal(parsed)) return parsed;
      const identified = withIds(input);
      if (isRefusal(identified)) return identified;
      const id =
        args.documentId === undefined
          ? documentIdFrom(parsed.key ?? canonicalStringify(identified.spec))
          : parsed.documentId;
      return once(parsed, id, { ...args, action: 'create' }, async (keyed) => {
        const saved = await store.save({
          id,
          spec: identified.spec,
          baseRevision: null,
          actor,
          ...(parsed.summary === undefined ? {} : { message: parsed.summary }),
          ...(keyed.stamp === undefined ? {} : { idempotency: keyed.stamp }),
        });
        if (!saved.ok) {
          if (saved.code !== 'REVISION_CONFLICT') return fromStore(saved);
          // The store says what is in the way; only a document is `ALREADY_EXISTS`.
          const readable =
            saved.message.startsWith('ALREADY_EXISTS') &&
            (await store.revisions(id, { limit: 1 })).ok;
          return refusal('DOC_BAD_REQUEST', saved.message, {
            next: readable ? { action: 'get', documentId: id } : { action: 'list' },
          });
        }
        return {
          ok: true,
          document: await documentView(id, saved.document.spec, 1),
          revision: publicRevision(saved.document.revision, 1),
          outline: outline(saved.document.spec),
        };
      });
    },

    async get(args) {
      const { blocks } = args;
      const bad = badBlocks(blocks);
      if (bad !== undefined) return bad;
      // Asked first: reading records an unrecorded file, which ends the note.
      const problem = isReference(args.documentId) ? await fileProblem(args.documentId) : undefined;
      const at = await read(args);
      if (isRefusal(at)) return at;
      const head = {
        ok: true as const,
        ...fileWarning(problem, at.revision),
        ...(problem?.note === undefined ? {} : { note: problem.note }),
        // Why revision 0 is shown, where a reader of `note` sees it.
        ...(at.revision === 0 ? { note: at.history.metas.get(0)?.message } : {}),
        document: await documentView(at.history.documentId, at.spec, at.history.head),
        revision: publicRevision(at.history.metas.get(at.revision) as RevisionMeta, at.revision),
      };
      if (args.includeSpec === true) {
        const title = await nameOf(at.history.documentId, at.spec);
        return { ...head, spec: showTitle(at.spec, title) };
      }
      if (blocks === undefined) return { ...head, outline: outline(at.spec) };
      const found = readBlocks(at.spec, blocks as string[]);
      if ('missing' in found) {
        return refusal('DOC_NOT_FOUND', `no block "${found.missing}" in revision ${at.revision}`, {
          next: { action: 'get', documentId: at.history.documentId },
        });
      }
      return { ...head, ...found };
    },

    async patch(args) {
      const parsed = writeArgs(args);
      if (isRefusal(parsed)) return parsed;
      const { ops, spec } = args;
      if ((ops === undefined) === (spec === undefined)) {
        return refusal('DOC_BAD_REQUEST', 'send exactly one of ops or spec');
      }
      if (args.confirm !== true && replacesAll(ops, spec)) {
        return (
          (await unwritable(parsed.documentId)) ??
          confirmRequired('replacing the whole document', {
            action: 'get',
            documentId: parsed.documentId,
          })
        );
      }
      if (args.dryRun === true) return preview(parsed, ops, spec);
      return once(parsed, parsed.documentId, { ...args, action: 'patch' }, async (keyed) => {
        const current = await atBase(keyed, ops);
        if (isRefusal(current)) {
          return alreadyHeld(keyed, current, (head, history) => edited(history, head, ops, spec));
        }
        const refused = await unusable(current.history.documentId, current.history.head);
        if (refused !== undefined) return refused;
        const next = await edited(current.history, current.spec, ops, spec);
        if (isRefusal(next)) return { ...next, currentRevision: current.history.head };
        return commit(keyed, current.history, current.spec, next, ops);
      });
    },

    async history(args) {
      const history = await open(args);
      if (isRefusal(history)) return history;
      const { pageDefault, pageMax } = DOCUMENT_SERVICE_LIMITS;
      const limit = args.limit === undefined ? pageDefault : Number(args.limit);
      if (!Number.isSafeInteger(limit) || limit < 1) {
        return refusal('DOC_BAD_REQUEST', 'limit must be at least 1');
      }
      const { head, documentId } = history;
      // With the head not recorded (0), the records follow it.
      const newest = head === 0 ? history.last : head;
      const cursor = args.cursor === undefined ? newest + 1 : Number(args.cursor);
      if (!Number.isSafeInteger(cursor)) {
        return refusal('DOC_BAD_REQUEST', 'cursor must come from a previous history answer');
      }
      const revisions: Record<string, unknown>[] = [];
      const unrecorded = args.cursor === undefined ? history.metas.get(0) : undefined;
      if (unrecorded !== undefined) revisions.push(publicRevision(unrecorded, 0));
      let revision = Math.min(cursor - 1, newest);
      for (; revision >= 1 && revisions.length < Math.min(limit, pageMax); revision -= 1) {
        const meta = history.metas.get(revision);
        if (meta !== undefined) revisions.push(publicRevision(meta, revision));
      }
      return {
        ok: true,
        documentId,
        headRevision: head,
        revisions,
        ...(revision >= 1 ? { nextCursor: String(revision + 1) } : {}),
      };
    },

    async diff(args) {
      const to = await read(args, 'to');
      if (isRefusal(to)) return to;
      const previous = to.revision === 0 ? to.history.last : Math.max(1, to.revision - 1);
      const from = args.from === undefined ? previous : numberOf(to.history, args.from);
      if (from === undefined) {
        return refusal('DOC_NOT_FOUND', `no revision ${String(args.from)}`);
      }
      const before = await load(to.history, from);
      if (isRefusal(before)) return before;
      const diff = diffByKind(before, to.spec);
      return {
        ok: true,
        from,
        to: to.revision,
        blocks: diff.blocks,
        ...changesBetween(before, to.spec, diff),
        changedFrame: diff.document.length > 0,
        ...(diff.document.length > 0 ? { frame: diff.document } : {}),
      };
    },

    async recover(args) {
      const { documentId } = args;
      if (!isReference(documentId)) return badReference();
      if (options.recover === undefined) {
        return refusal('DOC_BAD_REQUEST', 'this store cannot recover a document');
      }
      if (args.confirm !== true) {
        return (
          (await unwritable(documentId)) ??
          confirmRequired('recover sets aside the unreadable record and', { action: 'list' })
        );
      }
      const recovered = await options.recover(documentId, actor);
      if (!recovered.ok) return fromStore(recovered);
      const history = await historyOf(options, documentId);
      if (isRefusal(history)) return history;
      const { id } = recovered.document.revision;
      const number = [...history.metas].find(([, meta]) => meta.id === id)?.[0] ?? history.head;
      return {
        ok: true,
        document: await documentView(history.documentId, recovered.document.spec, history.head),
        revision: publicRevision(recovered.document.revision, number),
      };
    },

    restore: (args) => restoreTo(args, 'restore'),
    undo: (args) => restoreTo(args, 'undo'),

    async specAt(args) {
      const problem = isReference(args.documentId) ? await fileProblem(args.documentId) : undefined;
      const at = await read(args);
      if (isRefusal(at)) return at;
      // An older revision never stands in for the file unless it is named.
      if (problem?.why !== undefined && args.revision === undefined) {
        const good = at.history.head;
        return refusal(
          problem.code,
          `${problem.why}; nothing was exported. Fix the file, or name a revision to export: the last good one is revision ${good}, which does not hold what the file does now`,
          { currentRevision: good, next: { action: 'history', documentId: at.history.documentId } },
        );
      }
      return {
        ok: true,
        ...fileWarning(problem, at.revision),
        documentId: at.history.documentId,
        revision: at.revision,
        spec: showTitle(at.spec, await nameOf(at.history.documentId, at.spec)),
      };
    },
  };
}
