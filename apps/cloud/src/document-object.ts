/**
 * One persistent document as a Durable Object (ADR 0006, storage option B).
 *
 * The object owns everything that must be ordered for its document: the head,
 * the append-only revision log and the remembered idempotency keys. Spec
 * bodies live in R2 (`DOCUMENT_BODIES`), content-addressed and create-only,
 * and are read back before the head moves. Every mutating call runs under one
 * mutex, so a `baseRevision` check and its commit are atomic: two writers at
 * the same base get one commit and one `DOC_CONFLICT`, never a lost edit.
 *
 * The Worker authenticates the caller and forwards an internal request naming
 * it (`/internal/<op>`); this object runs `authorizeDocument` against its own
 * metadata, so a document the caller does not own answers like a missing one
 * on every path. It is reachable only through its binding.
 *
 * Storage schema 1:
 *   meta          DocumentMeta
 *   rev:<n>       RevisionRecord, never changed once written
 *   idem          { [key]: { fingerprint, at, status, body } }
 *
 * Retention: delete is soft. The alarm purges the object's storage and its R2
 * bodies `softDeleteDays` after the delete, unless it was undone.
 */

import { sha256Hex } from '../../../src/hash.js';
import { canonicalStringify, type JsonValue } from '../../../src/json.js';
import { outlineOf } from '../../../src/live/live-outline.js';
import type { DurableObjectState, Env, R2Bucket } from './bindings.js';
import {
  authorizeDocument,
  type DocActor,
  type DocRefusal,
  DOCUMENT_EXPORT_SCHEMA,
  DOCUMENT_LIMITS,
  type DocumentAction,
  type DocumentMeta,
  docRefusal,
  isDocRefusal,
  type RevisionKind,
  type RevisionRecord,
  refusalStatus,
  viewOf,
} from './document-contract.js';
import { changedBlocks, documentDiff } from './document-diff.js';
import { callOwnerIndex, type OwnerEntry } from './document-owner-object.js';
import {
  bodyExists,
  discardBodies,
  hashSpec,
  type PreparedSpec,
  prepareSpec,
  readBody,
  storeBody,
  titleOf,
} from './document-spec.js';
import { Mutex } from './mutex.js';

const META_KEY = 'meta';
const IDEM_KEY = 'idem';
const revKey = (revision: number) => `rev:${revision}`;

type Caller = { userId?: string; tier?: 'free' };

/** What the Worker sends with every internal request. */
export interface DocumentInternalBody {
  caller: Caller;
  actor?: DocActor;
  [field: string]: unknown;
}

/** A body for `init`: one revision per entry, already validated by the Worker. */
export interface InitRevision {
  spec: JsonValue;
  summary: string;
  kind: RevisionKind;
}

type IdemStore = Record<string, { fingerprint: string; at: number; status: number; body: unknown }>;

function reply(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function refuse(value: DocRefusal): Response {
  return reply(value, refusalStatus(value));
}

/** A revision as answers show it: the actor's user id stays server-side. */
export function publicRevision(record: RevisionRecord): Omit<RevisionRecord, 'actor'> & {
  actor: Omit<DocActor, 'userId'>;
} {
  const { userId: _userId, ...actor } = record.actor;
  return { ...record, actor };
}

const unavailable = () => docRefusal('DOC_UNAVAILABLE', 'document storage is unavailable; retry shortly');

function wholeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

export class DocumentObject {
  private readonly mutex = new Mutex();

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private get bucket(): R2Bucket | undefined {
    return this.env.DOCUMENT_BODIES;
  }

  private meta(): Promise<DocumentMeta | undefined> {
    return this.state.storage.get<DocumentMeta>(META_KEY);
  }

  private record(revision: number): Promise<RevisionRecord | undefined> {
    return this.state.storage.get<RevisionRecord>(revKey(revision));
  }

  /** Authorize against stored metadata; a deleted document is missing except to undelete. */
  private async open(
    caller: Caller,
    action: DocumentAction,
    allowDeleted = false,
  ): Promise<DocumentMeta | DocRefusal> {
    const meta = await this.meta();
    const allowed = authorizeDocument(caller, action, meta);
    if (isDocRefusal(allowed)) return allowed;
    if (meta === undefined) return docRefusal('DOC_NOT_FOUND', 'no such document');
    if (meta.deletedAt !== undefined && !allowDeleted) return docRefusal('DOC_NOT_FOUND', 'no such document');
    return meta;
  }

  private async specAt(meta: DocumentMeta, revision: number): Promise<{ record: RevisionRecord; spec: JsonValue } | DocRefusal> {
    if (revision < 1 || revision > meta.headRevision) {
      return docRefusal('DOC_NOT_FOUND', `no revision ${revision}; the head is ${meta.headRevision}`);
    }
    const record = await this.record(revision);
    const bucket = this.bucket;
    if (record === undefined || bucket === undefined) return unavailable();
    const spec = await readBody(bucket, meta.documentId, record.specHash);
    return spec === undefined ? unavailable() : { record, spec };
  }

  private ownerEntry(meta: DocumentMeta): OwnerEntry {
    return {
      documentId: meta.documentId,
      title: meta.title,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      headRevision: meta.headRevision,
      storedBytes: meta.storedBytes,
      ...(meta.deletedAt === undefined ? {} : { deletedAt: meta.deletedAt }),
    };
  }

  /** Best effort: the listing is an index, the object is the record. */
  private async syncOwner(meta: DocumentMeta): Promise<void> {
    const owners = this.env.DOCUMENT_OWNERS;
    if (owners === undefined) return;
    await callOwnerIndex(owners, meta.ownerIndex, 'sync', { entry: this.ownerEntry(meta) });
  }

  // --- create and import --------------------------------------------------

  private async init(body: DocumentInternalBody): Promise<Response> {
    const { documentId, ownerIndex, fingerprint, revisions } = body as DocumentInternalBody & {
      documentId: string;
      ownerIndex: string;
      fingerprint: string;
      revisions: InitRevision[];
    };
    const allowed = authorizeDocument(body.caller, 'create');
    if (isDocRefusal(allowed)) return refuse(allowed);
    const existing = await this.meta();
    if (existing !== undefined) {
      // An idempotent replay lands here with the same id and request.
      if (existing.owner.userId === allowed.userId && existing.createFingerprint === fingerprint) {
        return reply({ ok: true, document: viewOf(existing), replay: true });
      }
      return refuse(docRefusal('DOC_BAD_REQUEST', 'this document already exists'));
    }
    const bucket = this.bucket;
    if (bucket === undefined || body.actor === undefined) return refuse(unavailable());
    const now = this.clock().toISOString();
    const stored = new Set<string>();
    let storedBytes = 0;
    let previous: JsonValue | undefined;
    const records: RevisionRecord[] = [];
    for (const [index, entry] of revisions.entries()) {
      const hashed = await hashSpec(entry.spec);
      if (!stored.has(hashed.specHash)) {
        if (!(await storeBody(bucket, documentId, hashed))) {
          // A fresh id owns every key under it: drop what this create wrote,
          // the failed body included, so no body outlives a document that
          // never committed (no meta, so no purge alarm would find it).
          await discardBodies(bucket, documentId, [...stored, hashed.specHash]);
          return refuse(unavailable());
        }
        stored.add(hashed.specHash);
        storedBytes += hashed.specBytes;
      }
      records.push({
        revision: index + 1,
        baseRevision: index,
        actor: body.actor,
        at: now,
        summary: entry.summary,
        specHash: hashed.specHash,
        specBytes: hashed.specBytes,
        kind: entry.kind,
        ...changedBlocks(previous, entry.spec),
      });
      previous = entry.spec;
    }
    for (const record of records) await this.state.storage.put(revKey(record.revision), record);
    const meta: DocumentMeta = {
      schema: 1,
      documentId,
      owner: { kind: 'personal', userId: allowed.userId },
      visibility: 'restricted',
      title: titleOf(previous ?? {}),
      createdAt: now,
      updatedAt: now,
      headRevision: records.length,
      storedBytes,
      ownerIndex,
      createFingerprint: fingerprint,
    };
    await this.state.storage.put(META_KEY, meta);
    await this.syncOwner(meta);
    return reply({ ok: true, document: viewOf(meta), revision: publicRevision(records[records.length - 1] as RevisionRecord) }, 201);
  }

  // --- writes ---------------------------------------------------------------

  private async idempotent(
    key: unknown,
    fingerprint: string,
  ): Promise<{ replay: Response } | { refusal: DocRefusal } | { key?: string }> {
    if (key === undefined) return {};
    if (typeof key !== 'string' || key === '' || key.length > DOCUMENT_LIMITS.idempotencyKeyChars) {
      return {
        refusal: docRefusal('DOC_BAD_REQUEST', `idempotencyKey must be 1 to ${DOCUMENT_LIMITS.idempotencyKeyChars} characters`),
      };
    }
    const store = (await this.state.storage.get<IdemStore>(IDEM_KEY)) ?? {};
    const known = store[key];
    const fresh = known !== undefined && this.clock().getTime() - known.at < DOCUMENT_LIMITS.idempotencyHours * 3600 * 1000;
    if (!fresh) return { key };
    if (known.fingerprint !== fingerprint) {
      return { refusal: docRefusal('DOC_BAD_REQUEST', 'this idempotencyKey was already used for a different request') };
    }
    return { replay: reply(known.body, known.status) };
  }

  private async remember(key: string | undefined, fingerprint: string, status: number, body: unknown): Promise<void> {
    if (key === undefined) return;
    const now = this.clock().getTime();
    const store = (await this.state.storage.get<IdemStore>(IDEM_KEY)) ?? {};
    store[key] = { fingerprint, at: now, status, body };
    const keep = Object.entries(store)
      .filter(([, entry]) => now - entry.at < DOCUMENT_LIMITS.idempotencyHours * 3600 * 1000)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, DOCUMENT_LIMITS.idempotencyKeys);
    await this.state.storage.put(IDEM_KEY, Object.fromEntries(keep));
  }

  /** The refusal for a stale base: the current head and what changed since. */
  private async conflict(meta: DocumentMeta, baseRevision: number): Promise<DocRefusal> {
    const keys = new Set<string>();
    let frame = false;
    const from = Math.max(1, Math.min(baseRevision + 1, meta.headRevision));
    for (let revision = from; revision <= meta.headRevision && baseRevision < meta.headRevision; revision += 1) {
      const record = await this.record(revision);
      for (const key of record?.changedBlocks ?? []) keys.add(key);
      frame ||= record?.changedFrame === true;
    }
    return docRefusal(
      'DOC_CONFLICT',
      `the document moved on: baseRevision ${baseRevision} is not the head ${meta.headRevision}; re-read it and apply your change again`,
      {
        currentRevision: meta.headRevision,
        changedBlocks: [...keys].slice(0, DOCUMENT_LIMITS.conflictBlocks),
        ...(frame ? { changedFrame: true } : {}),
      },
    );
  }

  /** Edit, restore or undo: append one revision at `baseRevision`. */
  private async write(op: 'write' | 'restore', body: DocumentInternalBody): Promise<Response> {
    const opened = await this.open(body.caller, op === 'write' ? 'write' : 'restore');
    if (isDocRefusal(opened)) return refuse(opened);
    const meta = opened;
    const baseRevision = wholeNumber(body.baseRevision);
    if (baseRevision === undefined || baseRevision < 1) {
      return refuse(docRefusal('DOC_BAD_REQUEST', 'baseRevision must be the whole revision number you last read'));
    }
    const summary = typeof body.summary === 'string' ? body.summary.trim() : '';
    if (summary.length > DOCUMENT_LIMITS.summaryChars) {
      return refuse(docRefusal('DOC_BAD_REQUEST', `summary is at most ${DOCUMENT_LIMITS.summaryChars} characters`));
    }
    const fingerprint = await sha256Hex(
      canonicalStringify({
        op,
        baseRevision,
        ops: (body.ops ?? null) as JsonValue,
        spec: (body.spec ?? null) as JsonValue,
        revision: (body.revision ?? null) as JsonValue,
        summary,
      }),
    );
    const idem = await this.idempotent(body.idempotencyKey, fingerprint);
    if ('replay' in idem) return idem.replay;
    if ('refusal' in idem) return refuse(idem.refusal);
    if (baseRevision !== meta.headRevision) return refuse(await this.conflict(meta, baseRevision));
    if (meta.headRevision >= DOCUMENT_LIMITS.revisionsPerDocument) {
      return refuse(
        docRefusal('DOC_QUOTA', `a document holds at most ${DOCUMENT_LIMITS.revisionsPerDocument} revisions; export it and import a fresh copy`, {
          status: 429,
        }),
      );
    }
    const head = await this.specAt(meta, meta.headRevision);
    if (isDocRefusal(head)) return refuse(head);

    let prepared: PreparedSpec | DocRefusal;
    let restoredFrom: number | undefined;
    if (op === 'restore') {
      restoredFrom = wholeNumber(body.revision);
      if (restoredFrom === undefined) return refuse(docRefusal('DOC_BAD_REQUEST', 'restore needs the revision to bring back'));
      const target = await this.specAt(meta, restoredFrom);
      if (isDocRefusal(target)) return refuse(target);
      prepared = { spec: target.spec, ...(await hashSpec(target.spec)) };
    } else {
      if ((body.ops === undefined) === (body.spec === undefined)) {
        return refuse(docRefusal('DOC_BAD_REQUEST', 'send exactly one of ops or spec'));
      }
      prepared = await prepareSpec(
        body.ops === undefined ? { spec: body.spec } : { base: head.spec, ops: body.ops },
      );
    }
    if (isDocRefusal(prepared)) return refuse(prepared);
    if (prepared.specHash === head.record.specHash) {
      // Nothing changed: no revision is appended, so Undo stays meaningful.
      const answer = { ok: true, unchanged: true, document: viewOf(meta), revision: publicRevision(head.record) };
      await this.remember(idem.key, fingerprint, 200, answer);
      return reply(answer);
    }

    const bucket = this.bucket;
    const owners = this.env.DOCUMENT_OWNERS;
    if (bucket === undefined || owners === undefined || body.actor === undefined) return refuse(unavailable());
    const isNew = !(await bodyExists(bucket, meta.documentId, prepared.specHash));
    const addBytes = isNew ? prepared.specBytes : 0;
    if (addBytes > 0) {
      const charged = await callOwnerIndex(owners, meta.ownerIndex, 'charge', {
        documentId: meta.documentId,
        bytes: addBytes,
      });
      if (isDocRefusal(charged)) return refuse(charged);
      if (!(await storeBody(bucket, meta.documentId, prepared))) {
        await callOwnerIndex(owners, meta.ownerIndex, 'charge', { documentId: meta.documentId, bytes: -addBytes });
        return refuse(unavailable());
      }
    }
    const now = this.clock().toISOString();
    const record: RevisionRecord = {
      revision: meta.headRevision + 1,
      baseRevision,
      actor: body.actor,
      at: now,
      summary,
      specHash: prepared.specHash,
      specBytes: prepared.specBytes,
      kind: op === 'restore' ? 'restore' : 'edit',
      ...(restoredFrom === undefined ? {} : { restoredFrom }),
      ...changedBlocks(head.spec, prepared.spec),
    };
    await this.state.storage.put(revKey(record.revision), record);
    const next: DocumentMeta = {
      ...meta,
      title: titleOf(prepared.spec),
      updatedAt: now,
      headRevision: record.revision,
      storedBytes: meta.storedBytes + addBytes,
    };
    await this.state.storage.put(META_KEY, next);
    const answer = { ok: true, document: viewOf(next), revision: publicRevision(record) };
    await this.remember(idem.key, fingerprint, 201, answer);
    await this.syncOwner(next);
    return reply(answer, 201);
  }

  // --- reads ----------------------------------------------------------------

  private async get(body: DocumentInternalBody): Promise<Response> {
    const opened = await this.open(body.caller, 'read');
    if (isDocRefusal(opened)) return refuse(opened);
    const revision = body.revision === undefined ? opened.headRevision : wholeNumber(body.revision);
    if (revision === undefined) return refuse(docRefusal('DOC_BAD_REQUEST', 'revision must be a whole number'));
    const at = await this.specAt(opened, revision);
    if (isDocRefusal(at)) return refuse(at);
    return reply({
      ok: true,
      document: viewOf(opened),
      revision: publicRevision(at.record),
      outline: outlineOf(at.spec).map(({ key, type }) => ({ key, type })),
      ...(body.includeSpec === true ? { spec: at.spec } : {}),
    });
  }

  private async history(body: DocumentInternalBody): Promise<Response> {
    const opened = await this.open(body.caller, 'read');
    if (isDocRefusal(opened)) return refuse(opened);
    const limit = Math.min(wholeNumber(body.limit) ?? DOCUMENT_LIMITS.pageDefault, DOCUMENT_LIMITS.pageMax);
    if (limit < 1) return refuse(docRefusal('DOC_BAD_REQUEST', 'limit must be at least 1'));
    const cursor = body.cursor === undefined ? undefined : Number(body.cursor);
    if (cursor !== undefined && !Number.isSafeInteger(cursor)) {
      return refuse(docRefusal('DOC_BAD_REQUEST', 'cursor must come from a previous history answer'));
    }
    const top = Math.min(cursor === undefined ? opened.headRevision : cursor - 1, opened.headRevision);
    const revisions = [];
    for (let revision = top; revision >= 1 && revisions.length < limit; revision -= 1) {
      const record = await this.record(revision);
      if (record !== undefined) revisions.push(publicRevision(record));
    }
    const last = revisions[revisions.length - 1];
    return reply({
      ok: true,
      documentId: opened.documentId,
      headRevision: opened.headRevision,
      revisions,
      ...(last !== undefined && last.revision > 1 ? { nextCursor: String(last.revision) } : {}),
    });
  }

  private async diff(body: DocumentInternalBody): Promise<Response> {
    const opened = await this.open(body.caller, 'read');
    if (isDocRefusal(opened)) return refuse(opened);
    const to = body.to === undefined ? opened.headRevision : wholeNumber(body.to);
    const from = body.from === undefined ? (to ?? 1) - 1 : wholeNumber(body.from);
    if (from === undefined || to === undefined) {
      return refuse(docRefusal('DOC_BAD_REQUEST', 'from and to must be whole revision numbers'));
    }
    if (from === 0 && to === 1) {
      // The first revision against an empty document.
      const first = await this.specAt(opened, 1);
      if (isDocRefusal(first)) return refuse(first);
      return reply({ ok: true, from: 0, to: 1, ops: [{ op: 'replace', path: '', value: first.spec }], ...changedBlocks(undefined, first.spec) });
    }
    const left = await this.specAt(opened, from);
    if (isDocRefusal(left)) return refuse(left);
    const right = await this.specAt(opened, to);
    if (isDocRefusal(right)) return refuse(right);
    return reply({
      ok: true,
      from,
      to,
      ops: documentDiff(left.spec, right.spec),
      ...changedBlocks(left.spec, right.spec),
    });
  }

  private async exportBundle(body: DocumentInternalBody): Promise<Response> {
    const opened = await this.open(body.caller, 'export');
    if (isDocRefusal(opened)) return refuse(opened);
    const bucket = this.bucket;
    if (bucket === undefined) return refuse(unavailable());
    const revisions: RevisionRecord[] = [];
    const bodies: Record<string, JsonValue> = {};
    let bytes = 0;
    for (let revision = 1; revision <= opened.headRevision; revision += 1) {
      const record = await this.record(revision);
      if (record === undefined) return refuse(unavailable());
      revisions.push(record);
      if (bodies[record.specHash] !== undefined) continue;
      bytes += record.specBytes;
      if (bytes > DOCUMENT_LIMITS.exportBytes) {
        return refuse(docRefusal('DOC_QUOTA', `the export would exceed ${DOCUMENT_LIMITS.exportBytes} bytes of specs`));
      }
      const spec = await readBody(bucket, opened.documentId, record.specHash);
      if (spec === undefined) return refuse(unavailable());
      bodies[record.specHash] = spec;
    }
    const view = viewOf(opened);
    return reply({
      ok: true,
      bundle: {
        schema: DOCUMENT_EXPORT_SCHEMA,
        document: {
          documentId: view.documentId,
          title: view.title,
          createdAt: view.createdAt,
          updatedAt: view.updatedAt,
          headRevision: view.headRevision,
        },
        revisions: revisions.map((record) => {
          const { actor, ...rest } = publicRevision(record);
          return { ...rest, via: actor.via };
        }),
        bodies,
      },
    });
  }

  // --- lifecycle ------------------------------------------------------------

  private async remove(body: DocumentInternalBody, undo: boolean): Promise<Response> {
    const opened = await this.open(body.caller, 'delete', true);
    if (isDocRefusal(opened)) return refuse(opened);
    const now = this.clock();
    if (undo) {
      if (opened.deletedAt === undefined) return reply({ ok: true, document: viewOf(opened) });
      const { deletedAt: _deletedAt, ...rest } = opened;
      const next: DocumentMeta = { ...rest, updatedAt: now.toISOString() };
      await this.state.storage.put(META_KEY, next);
      await this.syncOwner(next);
      return reply({ ok: true, document: viewOf(next) });
    }
    if (opened.deletedAt !== undefined) return refuse(docRefusal('DOC_NOT_FOUND', 'no such document'));
    const next: DocumentMeta = { ...opened, deletedAt: now.toISOString() };
    await this.state.storage.put(META_KEY, next);
    await this.state.storage.setAlarm(now.getTime() + DOCUMENT_LIMITS.softDeleteDays * 86_400_000);
    await this.syncOwner(next);
    return reply({
      ok: true,
      document: viewOf(next),
      purgeAfter: new Date(now.getTime() + DOCUMENT_LIMITS.softDeleteDays * 86_400_000).toISOString(),
    });
  }

  /** Purge a document whose restore window has passed: bodies, log, index entry. */
  async alarm(): Promise<void> {
    await this.mutex.run(async () => {
      const meta = await this.meta();
      if (meta?.deletedAt === undefined) return;
      const due = Date.parse(meta.deletedAt) + DOCUMENT_LIMITS.softDeleteDays * 86_400_000;
      const now = this.clock().getTime();
      if (now < due) {
        await this.state.storage.setAlarm(due);
        return;
      }
      const bucket = this.bucket;
      if (bucket !== undefined) {
        try {
          let cursor: string | undefined;
          do {
            const page = await bucket.list({ prefix: `doc/${meta.documentId}/`, limit: 1000, ...(cursor === undefined ? {} : { cursor }) });
            if (page.objects.length > 0) await bucket.delete(page.objects.map((object) => object.key));
            cursor = page.truncated ? page.cursor : undefined;
          } while (cursor !== undefined);
        } catch {
          // Retry the whole purge later rather than leave bodies behind.
          await this.state.storage.setAlarm(now + 60 * 60 * 1000);
          return;
        }
      }
      for (let revision = 1; revision <= meta.headRevision; revision += 1) {
        await this.state.storage.delete(revKey(revision));
      }
      await this.state.storage.delete(IDEM_KEY);
      await this.state.storage.delete(META_KEY);
      const owners = this.env.DOCUMENT_OWNERS;
      if (owners !== undefined) {
        await callOwnerIndex(owners, meta.ownerIndex, 'forget', { documentId: meta.documentId });
      }
    });
  }

  async fetch(request: Request): Promise<Response> {
    const op = new URL(request.url).pathname.replace(/^\/internal\//u, '');
    let body: DocumentInternalBody;
    try {
      body = (await request.json()) as DocumentInternalBody;
    } catch {
      return refuse(docRefusal('DOC_BAD_REQUEST', 'the body must be JSON'));
    }
    if (typeof body !== 'object' || body === null || typeof body.caller !== 'object') {
      return refuse(docRefusal('DOC_BAD_REQUEST', 'missing caller'));
    }
    switch (op) {
      case 'get':
        return this.get(body);
      case 'history':
        return this.history(body);
      case 'diff':
        return this.diff(body);
      case 'export':
        return this.exportBundle(body);
      case 'init':
        return this.mutex.run(() => this.init(body));
      case 'write':
      case 'restore':
        return this.mutex.run(() => this.write(op, body));
      case 'delete':
      case 'undelete':
        return this.mutex.run(() => this.remove(body, op === 'undelete'));
      default:
        return refuse(docRefusal('DOC_NOT_FOUND', 'no such operation'));
    }
  }
}
