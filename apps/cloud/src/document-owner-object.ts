/**
 * The listing index and quota counter of one document owner (a user or a Workspace), as a Durable
 * Object (ADR 0006, owner question 6: a per-scope Durable Object rather than
 * D1, decided in #297).
 *
 * Each document is its own `DocumentObject`, so no document can see how many
 * documents or bytes its owner holds. One `DocumentOwnerObject` per owner
 * (named by a digest of the owner scope, never the user id itself) keeps one
 * entry per document: id, title, timestamps, head revision and stored bytes.
 * It enforces `documentsPerOwner` and `storedBytesPerOwner`, answers `list`
 * with a cursor, and remembers create and import idempotency keys.
 *
 *   POST /reserve { documentId, bytes, idempotencyKey?, fingerprint?, idempotencyScope? }
 *                         → { ok, documentId, replay, reserved? } | DOC_QUOTA | DOC_BAD_REQUEST
 *                         (a replay whose entry is gone reserves again, under quota)
 *   POST /charge  { documentId, bytes, entry? } → { ok } | DOC_QUOTA (bytes may be negative;
 *                         `entry` recreates a listing that was lost)
 *   POST /sync    { entry }                  → { ok }  (after a document commits)
 *   POST /forget  { documentId }             → { ok }  (purge, or a failed create)
 *   POST /list    { cursor?, limit?, deleted? } → { documents, nextCursor? }
 *
 * A Workspace index is shared, so each member's idempotency keys are a value
 * of their own (`idem:<digest>`, the same cap each): one member cannot push
 * another's out.
 *
 * Storage schema 1: the listing under `index`. With the default quota it stays
 * far below the 128 KiB a stored value may hold.
 */

import { sha256Hex } from '../../../src/hash.js';
import type { DurableObjectNamespace, DurableObjectState, Env } from './bindings.js';
import {
  DOC_ERROR_STATUS,
  DOCUMENT_LIMITS,
  type DocRefusal,
  type DocumentOwner,
  docRefusal,
  isDocRefusal,
  refusalStatus,
} from './document-contract.js';
import { Mutex } from './mutex.js';

const INDEX_KEY = 'index';
/** A reserved entry whose document never committed is dropped after this long. */
const PENDING_TTL_MS = 10 * 60 * 1000;

/** One document as the listing shows it. */
export interface OwnerEntry {
  canvas?: true;
  documentId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  headRevision: number;
  storedBytes: number;
  deletedAt?: string;
}

interface IndexState {
  schema: 1;
  documents: Record<string, OwnerEntry & { pendingSince?: number }>;
  idempotency: Record<string, { fingerprint: string; documentId: string; at: number }>;
}

/**
 * The index object's name for one owner scope: a digest, so no user or
 * Workspace id is a name. Personal names are those #297 already wrote.
 */
export async function ownerIndexName(owner: DocumentOwner): Promise<string> {
  const id = owner.kind === 'personal' ? owner.userId : owner.workspaceId;
  return `${owner.kind}:${await sha256Hex(`doc-owner\u0000${owner.kind}\u0000${id}`)}`;
}

function reply(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Call one index operation; a failed or unreadable call is DOC_UNAVAILABLE. */
export async function callOwnerIndex<T>(
  namespace: DurableObjectNamespace,
  name: string,
  op: 'reserve' | 'charge' | 'sync' | 'forget' | 'list',
  body: Record<string, unknown>,
): Promise<T | DocRefusal> {
  try {
    const stub = namespace.get(namespace.idFromName(name));
    const response = await stub.fetch(
      new Request(`https://doc-owner.internal/${op}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    const value = (await response.json()) as unknown;
    if (isDocRefusal(value)) return { ...value, status: response.status };
    if (!response.ok) return docRefusal('DOC_UNAVAILABLE', 'the document index is unavailable; retry shortly');
    return value as T;
  } catch {
    return docRefusal('DOC_UNAVAILABLE', 'the document index is unavailable; retry shortly');
  }
}

export class DocumentOwnerObject {
  private readonly mutex = new Mutex();

  constructor(
    private readonly state: DurableObjectState,
    _env: Env,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private async load(): Promise<IndexState> {
    const stored = await this.state.storage.get<IndexState>(INDEX_KEY);
    return stored ?? { schema: 1, documents: {}, idempotency: {} };
  }

  private async save(index: IndexState): Promise<void> {
    await this.state.storage.put(INDEX_KEY, index);
  }

  /** Drop expired idempotency keys and reservations that never committed. */
  private prune(index: IndexState, now: number): void {
    const keep = DOCUMENT_LIMITS.idempotencyHours * 3600 * 1000;
    for (const [key, entry] of Object.entries(index.idempotency)) {
      if (now - entry.at > keep) delete index.idempotency[key];
    }
    const keys = Object.entries(index.idempotency).sort(([, a], [, b]) => b.at - a.at);
    for (const [key] of keys.slice(DOCUMENT_LIMITS.idempotencyKeys)) delete index.idempotency[key];
    for (const [id, entry] of Object.entries(index.documents)) {
      if (entry.pendingSince !== undefined && now - entry.pendingSince > PENDING_TTL_MS) {
        delete index.documents[id];
      }
    }
  }

  private static totalBytes(index: IndexState, except?: string): number {
    return Object.values(index.documents).reduce(
      (sum, entry) => sum + (entry.documentId === except ? 0 : entry.storedBytes),
      0,
    );
  }

  private static bytesRefusal(): DocRefusal {
    return docRefusal(
      'DOC_QUOTA',
      `the owner's documents may store at most ${DOCUMENT_LIMITS.storedBytesPerOwner} bytes; delete documents to make room`,
    );
  }

  private reserve(index: IndexState, body: Record<string, unknown>, now: number): unknown {
    const { documentId, bytes, idempotencyKey, fingerprint } = body;
    if (typeof documentId !== 'string' || typeof bytes !== 'number' || bytes < 0) {
      return docRefusal('DOC_BAD_REQUEST', 'reserve needs documentId and bytes');
    }
    if (typeof idempotencyKey === 'string') {
      const known = index.idempotency[idempotencyKey];
      if (known !== undefined) {
        if (known.fingerprint !== fingerprint) {
          return docRefusal('DOC_BAD_REQUEST', 'this idempotencyKey was already used for a different request');
        }
        if (index.documents[known.documentId] !== undefined) {
          return { ok: true, documentId: known.documentId, replay: true };
        }
        // The first attempt failed and its entry was forgotten (or expired):
        // the replay is a new reservation and passes the same quota checks.
        const refused = DocumentOwnerObject.quotaRefusal(index, bytes);
        if (refused !== undefined) return refused;
        index.documents[known.documentId] = DocumentOwnerObject.pending(known.documentId, bytes, now);
        return { ok: true, documentId: known.documentId, replay: true, reserved: true };
      }
    }
    const refused = DocumentOwnerObject.quotaRefusal(index, bytes);
    if (refused !== undefined) return refused;
    index.documents[documentId] = DocumentOwnerObject.pending(documentId, bytes, now);
    if (typeof idempotencyKey === 'string' && typeof fingerprint === 'string') {
      index.idempotency[idempotencyKey] = { fingerprint, documentId, at: now };
    }
    return { ok: true, documentId, replay: false };
  }

  private static quotaRefusal(index: IndexState, bytes: number): DocRefusal | undefined {
    if (Object.keys(index.documents).length >= DOCUMENT_LIMITS.documentsPerOwner) {
      return docRefusal(
        'DOC_QUOTA',
        `an owner holds at most ${DOCUMENT_LIMITS.documentsPerOwner} documents, deleted ones included until they are purged`,
        { status: 429 },
      );
    }
    if (DocumentOwnerObject.totalBytes(index) + bytes > DOCUMENT_LIMITS.storedBytesPerOwner) {
      return DocumentOwnerObject.bytesRefusal();
    }
    return undefined;
  }

  private static pending(documentId: string, bytes: number, now: number): OwnerEntry & { pendingSince: number } {
    const at = new Date(now).toISOString();
    return { documentId, title: '', createdAt: at, updatedAt: at, headRevision: 0, storedBytes: bytes, pendingSince: now };
  }

  private charge(index: IndexState, body: Record<string, unknown>): unknown {
    const { documentId, bytes } = body;
    if (typeof documentId !== 'string' || typeof bytes !== 'number') {
      return docRefusal('DOC_BAD_REQUEST', 'charge needs documentId and bytes');
    }
    // A live document whose reservation expired or whose sync was lost is listed again.
    if (index.documents[documentId] === undefined && (body.entry as OwnerEntry | undefined)?.documentId === documentId) {
      this.sync(index, body);
    }
    const entry = index.documents[documentId];
    if (entry === undefined) return docRefusal('DOC_NOT_FOUND', 'no such document');
    if (bytes > 0 && DocumentOwnerObject.totalBytes(index) + bytes > DOCUMENT_LIMITS.storedBytesPerOwner) {
      return DocumentOwnerObject.bytesRefusal();
    }
    entry.storedBytes = Math.max(0, entry.storedBytes + bytes);
    return { ok: true };
  }

  private sync(index: IndexState, body: Record<string, unknown>): unknown {
    const entry = body.entry as OwnerEntry | undefined;
    if (entry === undefined || typeof entry.documentId !== 'string') {
      return docRefusal('DOC_BAD_REQUEST', 'sync needs an entry');
    }
    const current = index.documents[entry.documentId];
    // A late sync never moves an entry back to an older head.
    if (current !== undefined && current.pendingSince === undefined && current.headRevision > entry.headRevision) {
      return { ok: true };
    }
    index.documents[entry.documentId] = {
      documentId: entry.documentId,
      title: entry.title,
      ...(entry.canvas ? {canvas:true} : {}),
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      headRevision: entry.headRevision,
      storedBytes: entry.storedBytes,
      ...(entry.deletedAt === undefined ? {} : { deletedAt: entry.deletedAt }),
    };
    return { ok: true };
  }

  private list(index: IndexState, body: Record<string, unknown>): unknown {
    const limit =
      typeof body.limit === 'number' && Number.isInteger(body.limit) && body.limit > 0
        ? Math.min(body.limit, DOCUMENT_LIMITS.pageMax)
        : DOCUMENT_LIMITS.pageDefault;
    const deleted = body.deleted === true;
    // Newest first by creation, a stable order: an edit never moves a
    // document between pages while a caller pages through.
    const order = (entry: OwnerEntry) => `${entry.createdAt}|${entry.documentId}`;
    const rows = Object.values(index.documents)
      .filter((entry) => entry.pendingSince === undefined && (entry.deletedAt !== undefined) === deleted &&
        !(entry.canvas && body.excludeCanvas === true))
      .sort((a, b) => (order(a) < order(b) ? 1 : order(a) > order(b) ? -1 : 0));
    const cursor = typeof body.cursor === 'string' ? body.cursor : undefined;
    const start = cursor === undefined ? 0 : rows.findIndex((entry) => order(entry) < cursor);
    const page = start < 0 ? [] : rows.slice(start, start + limit);
    const more = start >= 0 && start + limit < rows.length;
    const last = page[page.length - 1];
    return {
      documents: page.map(({ pendingSince: _p, ...entry }: OwnerEntry & { pendingSince?: number }) => entry),
      ...(more && last !== undefined ? { nextCursor: order(last) } : {}),
    };
  }

  async fetch(request: Request): Promise<Response> {
    const op = new URL(request.url).pathname.slice(1);
    if (request.method !== 'POST' || !['reserve', 'charge', 'sync', 'forget', 'list'].includes(op)) {
      return reply(docRefusal('DOC_NOT_FOUND', 'no such operation'), DOC_ERROR_STATUS.DOC_NOT_FOUND);
    }
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return reply(docRefusal('DOC_BAD_REQUEST', 'the body must be JSON'), 400);
    }
    return this.mutex.run(async () => {
      const now = this.clock().getTime();
      const index = await this.load();
      if (op === 'list') return reply(this.list(index, body));
      this.prune(index, now);
      let outcome: unknown;
      // A scoped reserve works on that member's keys and the shared listing.
      const scope = op === 'reserve' && typeof body.idempotencyScope === 'string' ? body.idempotencyScope : undefined;
      const scopeKey = scope === undefined ? undefined : `idem:${await sha256Hex(`doc-idem\u0000${scope}`)}`;
      let scoped: IndexState | undefined;
      if (scopeKey !== undefined) {
        const keys = (await this.state.storage.get<IndexState['idempotency']>(scopeKey)) ?? {};
        scoped = { ...index, idempotency: keys };
        this.prune(scoped, now);
      }
      if (op === 'reserve') outcome = this.reserve(scoped ?? index, body, now);
      else if (op === 'charge') outcome = this.charge(index, body);
      else if (op === 'sync') outcome = this.sync(index, body);
      else {
        if (typeof body.documentId === 'string') delete index.documents[body.documentId];
        outcome = { ok: true };
      }
      if (isDocRefusal(outcome)) return reply(outcome, refusalStatus(outcome));
      if (scopeKey === undefined || scoped === undefined) await this.save(index);
      else await this.state.storage.put({ [INDEX_KEY]: index, [scopeKey]: scoped.idempotency });
      return reply(outcome);
    });
  }

  async alarm(): Promise<void> {
    // The index sets no alarm; present so the platform class is complete.
  }
}
