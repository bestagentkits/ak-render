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
import { deckNodes, deckOutline, deckTargets } from '../deck/outline.js';
import type { Diagnostic } from '../diagnostics.js';
import { canonicalStringify, isPlainObject, type JsonValue } from '../json.js';
import { materializeIds } from '../spec/block-identity.js';
import { parseSpec } from '../spec/parse.js';
import { patch } from '../spec/patch.js';
import { specHash } from '../spec/spec-hash.js';
import type { SpecDiff } from './block-diff.js';
import { documentIdFrom, isDocumentId } from './document-identity.js';
import {
  diffByKind,
  isDeckSpec,
  lockedChanges,
  nameDocumentIds,
  overriddenLocks,
} from './document-kind.js';
import { prepareDocumentSpec } from './document-spec.js';
import type {
  DocumentActor,
  DocumentStore,
  RevisionMeta,
  SaveResult,
  StoreError,
} from './document-types.js';

export type DocErrorCode =
  | 'DOC_BAD_REQUEST'
  | 'DOC_FORBIDDEN'
  | 'DOC_NOT_FOUND'
  | 'DOC_CONFLICT'
  | 'DOC_REJECTED';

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
  /** The revision a save made under this key, for a store that keeps keys. */
  findKey?: (
    documentId: string,
    key: string,
  ) => Promise<{ fingerprint: string; revision: RevisionMeta; sequence: number } | undefined>;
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
  specAt(
    args: Record<string, unknown>,
  ): Promise<DocRefusal | { ok: true; documentId: string; revision: number; spec: JsonValue }>;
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
  return refusal(
    'DOC_FORBIDDEN',
    `${what} needs confirm: true; ask the person first, then repeat the call`,
    { next: { ...next, confirm: true } },
  );
}

const keyReused = (): DocRefusal =>
  refusal('DOC_BAD_REQUEST', 'this idempotencyKey was already used for a different request');

/** A document id, or whatever else the store finds a document by, such as a path. */
const isReference = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && value.length <= 400;

const badReference = (): DocRefusal =>
  refusal('DOC_BAD_REQUEST', 'documentId names a document: its id or its file path');

const isRefusal = (value: unknown): value is DocRefusal =>
  isPlainObject(value) && value.ok === false;

function fromStore(error: StoreError): DocRefusal {
  if (error.code === 'DOCUMENT_NOT_FOUND') return refusal('DOC_NOT_FOUND', error.message);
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
  const found = await allRevisions(options.store, reference);
  if (isRefusal(found)) return found;
  const documentId = found[0]?.documentId ?? reference;
  const metas = new Map<number, RevisionMeta>();
  const sequences = await options.sequences?.(documentId);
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
  // An unreadable newest record only matters if the file moved on from the one
  // before it; otherwise that one is what the document holds.
  const current =
    metas.has(last) || ((await options.damaged?.(documentId)) ?? true)
      ? last
      : Math.max(0, ...metas.keys());
  return { documentId, head: current, last, metas };
}

function numberOf(history: History, value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 1 && value <= history.last ? value : undefined;
  }
  if (typeof value !== 'string') return undefined;
  for (const [number, meta] of history.metas) if (meta.id === value) return number;
  // The CLI passes numbers as text.
  return /^[1-9][0-9]*$/u.test(value) ? numberOf(history, Number(value)) : undefined;
}

function publicRevision(meta: RevisionMeta, revision: number): Record<string, unknown> {
  return {
    revision,
    id: meta.id,
    at: meta.at,
    actor: meta.actor,
    ...(meta.message === undefined ? {} : { summary: meta.message }),
  };
}

function isBlock(value: unknown): value is Record<string, JsonValue> & {
  id: string;
  type: string;
} {
  return isPlainObject(value) && typeof value.id === 'string' && typeof value.type === 'string';
}

interface FoundBlock {
  block: Record<string, JsonValue> & { id: string; type: string };
  parent?: string;
  /** What a read returns when that is not `block` itself. */
  value?: Record<string, JsonValue>;
}

/** Every id-bearing block in reading order, nested ones after their parent. */
function blocksOf(spec: JsonValue): FoundBlock[] {
  if (isDeckSpec(spec)) return deckNodes(spec);
  const found: FoundBlock[] = [];
  const walk = (value: unknown, parent: string | undefined): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item, parent);
    } else if (isBlock(value)) {
      found.push(parent === undefined ? { block: value } : { block: value, parent });
      for (const child of Object.values(value)) walk(child, value.id);
    } else if (isPlainObject(value)) {
      for (const child of Object.values(value)) walk(child, parent);
    }
  };
  if (isPlainObject(spec)) walk(spec.blocks, undefined);
  return found;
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

/** Whether `value` binds one of these datasets itself, not through a child block. */
function binds(value: unknown, datasets: readonly string[]): boolean {
  if (Array.isArray(value)) return value.some((item) => !isBlock(item) && binds(item, datasets));
  if (!isPlainObject(value)) return false;
  if (typeof value.dataRef === 'string' && datasets.includes(value.dataRef)) return true;
  return Object.values(value).some((child) => !isBlock(child) && binds(child, datasets));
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

interface WriteArgs {
  documentId: string;
  baseRevision: unknown;
  summary: string | undefined;
  key: string | undefined;
  stamp?: RequestStamp;
}

export function createDocumentService(options: DocumentServiceOptions): DocumentService {
  const { store, actor } = options;
  const idempotency = options.idempotency ?? createMemoryIdempotencyLog();

  async function open(args: Record<string, unknown>): Promise<History | DocRefusal> {
    const reference = args.documentId;
    if (!isReference(reference)) return badReference();
    // A store may also find a document by its path; the history carries its id.
    return historyOf(options, reference);
  }

  async function load(history: History, revision: number): Promise<JsonValue | DocRefusal> {
    const meta = history.metas.get(revision);
    if (meta === undefined) {
      return refusal('DOC_REJECTED', `revision ${revision} cannot be read`);
    }
    const loaded = await store.load(history.documentId, { revision: meta.id });
    if (!loaded.ok) return fromStore(loaded);
    // A file written by hand may leave ids out; address its blocks by the
    // derived ids, which the first patch writes into it.
    const identified = withIds(loaded.document.spec);
    return isRefusal(identified) ? identified : identified.spec;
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
      return refusal('DOC_NOT_FOUND', `no revision ${String(args[name])}; the head is ${head}`);
    }
    if (revision === head && !history.metas.has(head)) return unreadableHead(history);
    const spec = await load(history, revision);
    return isRefusal(spec) ? spec : { history, revision, spec };
  }

  /** The newest record is lost and the file holds something newer. */
  function unreadableHead({ documentId, head }: History): DocRefusal {
    const refused = damaged(`revision ${head}, the newest, cannot be read`);
    return options.recover === undefined
      ? refused
      : { ...refused, next: { action: 'recover', documentId, confirm: true } };
  }

  function documentView(id: string, spec: JsonValue, head: number): Record<string, unknown> {
    return { documentId: id, title: titleOf(spec), headRevision: head };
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
    if (found.fingerprint !== stamp.fingerprint) return keyReused();
    const history = await historyOf(options, reference);
    if (isRefusal(history)) return history;
    const number = found.sequence;
    const spec = await load(history, number);
    if (isRefusal(spec)) return spec;
    const before = number > 1 ? await load(history, number - 1) : spec;
    // A restore or undo went over the revision before it: what it overrode can be told again.
    const overridden =
      (action === 'restore' || action === 'undo') && !isRefusal(before)
        ? overriddenLocks(before, spec)
        : [];
    return {
      ...(overridden.length > 0 ? { overriddenLocks: overridden } : {}),
      ok: true,
      replay: true,
      document: documentView(history.documentId, spec, history.head),
      revision: {
        ...publicRevision(found.revision, number),
        ...(isRefusal(before) ? {} : changesBetween(before, spec, diffByKind(before, spec))),
      },
      ...(number === 1 ? { outline: outline(spec) } : {}),
    };
  }

  /**
   * A stale write that changes nothing on its own base is answered ok: an edit
   * like that made no revision, so its retry has no key to be found by.
   */
  async function nothingToDo(
    parsed: WriteArgs,
    refused: DocRefusal,
    apply: (base: JsonValue) => JsonValue | DocRefusal,
  ): Promise<DocAnswer> {
    if (parsed.stamp === undefined || refused.code !== 'DOC_CONFLICT') return refused;
    const history = await open({ documentId: parsed.documentId });
    if (isRefusal(history)) return refused;
    const base = numberOf(history, parsed.baseRevision);
    const meta = base === undefined ? undefined : history.metas.get(base);
    if (base === undefined || meta === undefined) return refused;
    const before = await load(history, base);
    if (isRefusal(before)) return refused;
    const after = apply(before);
    if (isRefusal(after) || canonicalStringify(after) !== canonicalStringify(before)) {
      return refused;
    }
    const now = await load(history, history.head);
    if (isRefusal(now)) return refused;
    return {
      ok: true,
      unchanged: true,
      document: documentView(history.documentId, now, history.head),
      revision: { ...publicRevision(meta, base), changedBlocks: [] },
    };
  }

  /** What `ops`, or a whole `spec`, make of `base`. */
  function edited(
    base: JsonValue,
    ops: unknown,
    spec: unknown,
    used: ReadonlySet<string>,
  ): JsonValue | DocRefusal {
    if (ops !== undefined) {
      const result = patch(base, ops, { stableIds: true, used });
      if (!result.ok) {
        return refusal('DOC_REJECTED', 'nothing was written: the edit does not apply cleanly', {
          diagnostics: capped(result.diagnostics.filter((d) => d.severity === 'error')),
        });
      }
      // An operation that adds a block means a new block.
      return nameDocumentIds(result.spec as JsonValue, base, { used, carry: false });
    }
    // A node sent without an id keeps the one of the node it continues. A spec
    // that cannot be read passes through for the store to report.
    const next = nameDocumentIds(readSpec(spec) as JsonValue, base, { used });
    const locked = lockedChanges(base, next);
    return locked.length === 0
      ? next
      : refusal('DOC_REJECTED', 'nothing was written: the change breaks a lock', {
          diagnostics: capped(locked),
        });
  }

  const usedIds = async (id: string): Promise<ReadonlySet<string>> =>
    (await store.usedIds?.(id)) ?? new Set<string>();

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
    const known = idempotency.get(key);
    if (known !== undefined) {
      return known.fingerprint === fingerprint ? known.answer : keyReused();
    }
    const stamp = { key, fingerprint };
    let answer = await replayed(documentId, stamp, request.action);
    if (answer === undefined) {
      answer = await write({ ...parsed, stamp });
      // The same request may have been saved by another caller meanwhile.
      if (!answer.ok) answer = (await replayed(documentId, stamp, request.action)) ?? answer;
    }
    if (answer.ok) idempotency.set(key, { fingerprint, answer });
    return answer;
  }

  /** Append `spec` on the head the caller read. */
  async function commit(
    parsed: WriteArgs,
    history: History,
    before: JsonValue,
    spec: JsonValue,
    ops: unknown,
  ): Promise<DocAnswer> {
    const { head, documentId: id } = history;
    const saved = await store.save({
      id,
      spec,
      baseRevision: history.metas.get(head)?.id as string,
      actor,
      ...(parsed.summary === undefined ? {} : { message: parsed.summary }),
      ...(parsed.stamp === undefined ? {} : { idempotency: parsed.stamp }),
    });
    if (!saved.ok) {
      // Another writer saved between the read and this save.
      if (saved.code !== 'REVISION_CONFLICT') return fromStore(saved);
      const latest = await historyOf(options, id);
      if (isRefusal(latest)) return latest;
      // Refused with the same head: the store's own reason, such as a file
      // edited elsewhere into something invalid.
      return latest.head === head
        ? refusal('DOC_CONFLICT', saved.message, { currentRevision: head })
        : conflict(latest, head, ops);
    }
    const revision = saved.unchanged
      ? head
      : ((await options.sequences?.(id))?.get(saved.document.revision.id) ?? head + 1);
    const { preserved, backup } = saved as SavedLayout;
    return {
      ok: true,
      ...(preserved === false ? { layout: layoutLost(backup) } : {}),
      ...(saved.unchanged ? { unchanged: true } : {}),
      document: documentView(id, saved.document.spec, revision),
      revision: {
        ...publicRevision(saved.document.revision, revision),
        ...changesBetween(before, saved.document.spec, diffByKind(before, saved.document.spec)),
      },
      ...(saved.diagnostics.length > 0 ? { diagnostics: capped(saved.diagnostics) } : {}),
    };
  }

  /** The head, or a conflict when `baseRevision` is older than it. */
  async function atBase(
    parsed: WriteArgs,
    ops: unknown,
  ): Promise<DocRefusal | { history: History; spec: JsonValue }> {
    const history = await open({ documentId: parsed.documentId });
    if (isRefusal(history)) return history;
    const { head } = history;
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
    const next = edited(current.spec, ops, spec, await usedIds(documentId));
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
      document: documentView(documentId, next, head),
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
    const history = await open({ documentId });
    if (isRefusal(history)) return [];
    const target = restoreTarget(history, args, action);
    if (target === undefined || target < 1) return [];
    const head = await load(history, history.head);
    const wanted = await load(history, target);
    return isRefusal(head) || isRefusal(wanted) ? [] : overriddenLocks(head, wanted);
  }

  async function restoreTo(
    args: Record<string, unknown>,
    action: 'restore' | 'undo',
  ): Promise<DocAnswer> {
    const parsed = writeArgs(args);
    if (isRefusal(parsed)) return parsed;
    if (args.confirm !== true) {
      const locks = await locksAtStake(parsed.documentId, args, action);
      const named = locks
        .slice(0, 10)
        .map(({ object, locks }) => `the ${locks.join(' and ')} lock of "${object}"`);
      const more = locks.length > 10 ? ` and those of ${locks.length - 10} more objects` : '';
      const overriding = locks.length === 0 ? '' : `, overrides ${named.join(', ')}${more},`;
      const refused = confirmRequired(
        `${action} brings back an earlier revision${overriding} and`,
        {
          ...(args as Record<string, unknown>),
          action,
        },
      );
      return locks.length === 0 ? refused : { ...refused, overriddenLocks: locks };
    }
    return once(parsed, parsed.documentId, { ...args, action }, async (keyed) => {
      const current = await atBase(keyed, undefined);
      if (isRefusal(current)) {
        const history = await open({ documentId: keyed.documentId });
        const wanted = isRefusal(history) ? undefined : numberOf(history, args.revision);
        if (isRefusal(history) || wanted === undefined) return current;
        const spec = await load(history, wanted);
        return isRefusal(spec) ? current : nothingToDo(keyed, current, () => spec);
      }
      const { head } = current.history;
      const target = restoreTarget(current.history, args, action);
      if (target === undefined || target < 1) {
        return refusal(
          'DOC_BAD_REQUEST',
          action === 'undo'
            ? 'there is no earlier revision to undo to'
            : `restore needs the revision to bring back, 1 to ${head}`,
        );
      }
      const spec = await load(current.history, target);
      if (isRefusal(spec)) return spec;
      const summary =
        parsed.summary ??
        (action === 'undo' ? `Undo revision ${head}` : `Restore revision ${target}`);
      const overridden = overriddenLocks(current.spec, spec);
      const answer = await commit(
        { ...keyed, summary },
        current.history,
        current.spec,
        spec,
        undefined,
      );
      return answer.ok && overridden.length > 0
        ? { ...answer, overriddenLocks: overridden }
        : answer;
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
          return saved.code === 'REVISION_CONFLICT'
            ? refusal('DOC_BAD_REQUEST', `document "${id}" already exists`, {
                next: { action: 'get', documentId: id },
              })
            : fromStore(saved);
        }
        return {
          ok: true,
          document: documentView(id, saved.document.spec, 1),
          revision: publicRevision(saved.document.revision, 1),
          outline: outline(saved.document.spec),
        };
      });
    },

    async get(args) {
      const { blocks } = args;
      const max = DOCUMENT_SERVICE_LIMITS.blocksPerRead;
      if (
        blocks !== undefined &&
        (!Array.isArray(blocks) ||
          blocks.length === 0 ||
          blocks.length > max ||
          !blocks.every((key) => typeof key === 'string'))
      ) {
        return refusal('DOC_BAD_REQUEST', `blocks is a list of 1 to ${max} block ids`);
      }
      const at = await read(args);
      if (isRefusal(at)) return at;
      const head = {
        ok: true as const,
        document: documentView(at.history.documentId, at.spec, at.history.head),
        revision: publicRevision(at.history.metas.get(at.revision) as RevisionMeta, at.revision),
      };
      if (args.includeSpec === true) return { ...head, spec: at.spec };
      if (blocks === undefined) return { ...head, outline: outline(at.spec) };
      const all = blocksOf(at.spec);
      const wanted: Record<string, JsonValue>[] = [];
      const datasets: Record<string, JsonValue> = {};
      const shared =
        isPlainObject(at.spec) && isPlainObject(at.spec.datasets) ? at.spec.datasets : {};
      for (const key of blocks as string[]) {
        const found = all.find(({ block }) => block.id === key);
        if (found === undefined) {
          return refusal('DOC_NOT_FOUND', `no block "${key}" in revision ${at.revision}`, {
            next: { action: 'get', documentId: at.history.documentId },
          });
        }
        wanted.push(found.value ?? found.block);
        for (const [name, rows] of Object.entries(shared)) {
          if (binds(found.block, [name])) datasets[name] = rows;
        }
      }
      return {
        ...head,
        blocks: wanted,
        ...(Object.keys(datasets).length > 0 ? { datasets } : {}),
      };
    },

    async patch(args) {
      const parsed = writeArgs(args);
      if (isRefusal(parsed)) return parsed;
      const { ops, spec } = args;
      if ((ops === undefined) === (spec === undefined)) {
        return refusal('DOC_BAD_REQUEST', 'send exactly one of ops or spec');
      }
      if (args.confirm !== true && replacesAll(ops, spec)) {
        return confirmRequired('replacing the whole document', {
          action: 'patch',
          documentId: parsed.documentId,
          baseRevision: parsed.baseRevision,
        });
      }
      if (args.dryRun === true) return preview(parsed, ops, spec);
      return once(parsed, parsed.documentId, { ...args, action: 'patch' }, async (keyed) => {
        const current = await atBase(keyed, ops);
        if (isRefusal(current)) {
          const known = await open({ documentId: keyed.documentId });
          if (isRefusal(known)) return current;
          const used = await usedIds(known.documentId);
          return nothingToDo(keyed, current, (base) => edited(base, ops, spec, used));
        }
        const used = await usedIds(current.history.documentId);
        const next = edited(current.spec, ops, spec, used);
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
      const cursor = args.cursor === undefined ? head + 1 : Number(args.cursor);
      if (!Number.isSafeInteger(cursor)) {
        return refusal('DOC_BAD_REQUEST', 'cursor must come from a previous history answer');
      }
      const revisions: Record<string, unknown>[] = [];
      let revision = Math.min(cursor - 1, head);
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
      const from =
        args.from === undefined ? Math.max(1, to.revision - 1) : numberOf(to.history, args.from);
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
        return confirmRequired('recover sets aside the unreadable record and', {
          action: 'recover',
          documentId,
        });
      }
      const recovered = await options.recover(documentId, actor);
      if (!recovered.ok) return fromStore(recovered);
      const history = await historyOf(options, documentId);
      if (isRefusal(history)) return history;
      const { id } = recovered.document.revision;
      const number = [...history.metas].find(([, meta]) => meta.id === id)?.[0] ?? history.head;
      return {
        ok: true,
        document: documentView(history.documentId, recovered.document.spec, history.head),
        revision: publicRevision(recovered.document.revision, number),
      };
    },

    restore: (args) => restoreTo(args, 'restore'),
    undo: (args) => restoreTo(args, 'undo'),

    async specAt(args) {
      const at = await read(args);
      if (isRefusal(at)) return at;
      return {
        ok: true,
        documentId: at.history.documentId,
        revision: at.revision,
        spec: at.spec,
      };
    },
  };
}
