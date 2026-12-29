/**
 * One persistent document as a Durable Object (ADR 0006, storage option B).
 *
 * The object owns everything that must be ordered for its document: the head,
 * the append-only revision log and the remembered idempotency keys. Spec
 * bodies live in R2 (`DOCUMENT_BODIES`), content-addressed and create-only,
 * and are read back before the head moves. Every mutating call runs under one
 * mutex, so a `baseRevision` check and its commit are atomic: two writers at
 * the same base get one commit and one `DOC_CONFLICT`, never a lost edit.
 * Export and share opening read R2 outside it, then take it only to authorize
 * again and record the event.
 *
 * The Worker authenticates the caller and forwards an internal request naming
 * it (`/internal/<op>`). `fetch` runs `authorizeDocument` (document-policy.ts)
 * with the action OPERATIONS declares for that operation before any handler
 * runs, so a document the caller cannot reach answers like a missing one on
 * every path. The object is reachable only through its binding.
 *
 * Storage schema 1:
 *   meta          DocumentMeta
 *   rev:<n>       RevisionRecord, never changed once written
 *   idem          { [key]: { fingerprint, at, status, body } }
 *   audit:<n>     AuditEvent, hash-chained; audit-head names the last one
 *   index-pending { documentId, forget: [index name], staged?: [spec hash] }: the owner
 *                 index is behind, or bodies await a commit (document-owner-sync.ts)
 *
 * Retention: delete is soft. The alarm purges the object's storage and its R2
 * bodies `softDeleteDays` after the delete, unless it was undone.
 */

import { pinLockedCards } from '../../../src/deck/agent/scoped-edit.js';
import { deckOutline } from '../../../src/deck/outline.js';
import type { DeckDocument } from '../../../src/deck/types.js';
import { isDeckSpec, lockedChanges, nameDocumentIds } from '../../../src/document/document-kind.js';
import { sha256Hex } from '../../../src/hash.js';
import { canonicalStringify, type JsonValue } from '../../../src/json.js';
import { outlineOf } from '../../../src/live/live-outline.js';
import type { DurableObjectState, Env, R2Bucket } from './bindings.js';
import {
  appointManager,
  auditTrail,
  changeShare,
  createShare,
  grant,
  listGrants,
  listShares,
  openShare,
  revokeGrant,
  transfer,
  visibility,
} from './document-access.js';
import { type AuditAction, appendAudit, deleteAudit, deleteKeys } from './document-audit.js';
import {
  type DocActor,
  type DocRefusal,
  DOCUMENT_EXPORT_SCHEMA,
  DOCUMENT_LIMITS,
  type DocumentMeta,
  type DocumentOwner,
  type DocumentVisibility,
  docRefusal,
  isDocRefusal,
  metadataViewOf,
  type RevisionKind,
  type RevisionRecord,
  viewOf,
} from './document-contract.js';
import { isCanvas, guardCanvas } from './document-canvas.js';
import {
  blockChanges,
  nestedChanges,
  readBlocks,
  restoreBlocks,
  withBlockIds,
} from '../../../src/document/block-access.js';
import { changedBlocks, documentDiff } from './document-diff.js';
import { callOwnerIndex } from './document-owner-object.js';
import {
  INDEX_PENDING_KEY,
  ownerEntry,
  OwnerSync,
  purgeAt,
  revKey,
} from './document-owner-sync.js';
import {
  authorizeCaller,
  authorizeDocument,
  type Decision,
  type DocCaller,
  type DocumentAction,
  type DocumentRole,
} from './document-policy.js';
import { refuse, reply, unavailable, wholeNumber } from './document-reply.js';
import {
  bodyExists,
  hashSpec,
  type PreparedSpec,
  prepareSpec,
  readBody,
  storeBody,
  titleOf,
} from './document-spec.js';
import { asMember, MembershipNeeded, membershipUnavailable, resolvedMembership } from './document-workspace.js';
import { Mutex } from './mutex.js';
import type { Membership } from './workspace-membership.js';

export const META_KEY = 'meta';
const IDEM_KEY = 'idem';
const REVIEWS_KEY = 'reviews';

interface DocumentReview {
  revision: number;
  slideId?: string;
  layerId?: string;
  text: string;
  author: string;
  at: string;
}
const PURGE_RETRY_MS = 60 * 60 * 1000;

/** What the Worker sends with every internal request. */
export interface DocumentInternalBody {
  caller: DocCaller;
  actor?: DocActor;
  /** Set by the Worker only, after the request's own arguments (document-service.ts). */
  memberships?: unknown;
  /** Set likewise: `memberships` were asked for now, not taken from the cache. */
  membershipsFresh?: unknown;
  [field: string]: unknown;
}

/** A body for `init`: one revision per entry, already validated by the Worker. */
export interface InitRevision {
  spec: JsonValue;
  summary: string;
  kind: RevisionKind;
}

/** What a handler runs with, after its action was authorized. */
export interface OperationContext {
  body: DocumentInternalBody;
  meta: DocumentMeta;
  userId: string;
  role?: DocumentRole;
  access: 'content' | 'metadata';
  membership?: Membership;
  env: Env;
  storage: DurableObjectState['storage'];
  now: Date;
  owners: OwnerSync;
  /** Run `task` under the mutex with the document as it is then. */
  locked<T>(task: (meta: DocumentMeta | undefined) => Promise<T>): Promise<T>;
  specAt(revision: number): Promise<{ record: RevisionRecord; spec: JsonValue } | DocRefusal>;
}

type IdemStore = Record<string, { fingerprint: string; at: number; status: number; body: unknown }>;

interface Gated {
  meta: DocumentMeta;
  decision: Exclude<Decision, DocRefusal>;
  membership?: Membership;
}

/** The `blocks` argument; an outline's `#<index>` key names that top-level block. */
function blockIdList(value: unknown, spec: JsonValue): string[] | DocRefusal {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > 50 ||
    !value.every((id) => typeof id === 'string')
  ) {
    return docRefusal('DOC_BAD_REQUEST', 'blocks is a list of 1 to 50 block ids');
  }
  if (isCanvas(spec) || isDeckSpec(spec)) return value as string[];
  const named = withBlockIds(spec) as { blocks?: { id?: string }[] };
  return (value as string[]).map((id) => (/^#\d+$/u.test(id) ? (named.blocks?.[Number(id.slice(1))]?.id ?? id) : id));
}

/** A revision as answers show it: the actor's user id stays server-side. */
export function publicRevision(record: RevisionRecord): Omit<RevisionRecord, 'actor'> & {
  actor: Omit<DocActor, 'userId'>;
} {
  const { userId: _userId, ...actor } = record.actor;
  return { ...record, actor };
}

const missing = () => docRefusal('DOC_NOT_FOUND', 'no such document');

const noContent = () =>
  docRefusal('DOC_FORBIDDEN', 'a Workspace Admin administers this document without access to its content', {
    reason: 'metadata_only',
  });

export class DocumentObject {
  // One recent visitor per account. This is transient, survives no eviction,
  // and never contains a session credential, cursor, selection or draft.
  private readonly visitors = new Map<string, number>();
  private readonly mutex = new Mutex();
  private readonly owners: OwnerSync;

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.owners = new OwnerSync(state.storage, env, clock);
  }

  private get bucket(): R2Bucket | undefined {
    return this.env.DOCUMENT_BODIES;
  }

  private meta(): Promise<DocumentMeta | undefined> {
    return this.state.storage.get<DocumentMeta>(META_KEY);
  }

  private record(revision: number): Promise<RevisionRecord | undefined> {
    return this.state.storage.get<RevisionRecord>(revKey(revision));
  }

  /** The one gate: the caller, the document, the caller's membership, then the policy. */
  private async gate(body: DocumentInternalBody, action: DocumentAction): Promise<Gated | DocRefusal> {
    const { caller } = body;
    const known = authorizeCaller(caller);
    if (!('userId' in known)) return known;
    const meta = await this.meta();
    if (body.workspaceId !== undefined &&
        (meta?.owner.kind !== 'workspace' || body.workspaceId !== meta.owner.workspaceId)) return missing();
    let membership: Membership | undefined;
    // A share is opened by anyone signed in, so the opener's membership is not asked.
    if (meta?.owner.kind === 'workspace' && action !== 'open-share') {
      membership = resolvedMembership(body.memberships, meta.owner.workspaceId, known.userId);
      if (membership === undefined) {
        // Only someone the document already names learns that it exists.
        const named = [...(meta.grants ?? []), ...(meta.managers ?? [])].some((entry) => entry.userId === known.userId);
        return named ? membershipUnavailable(this.env) : missing();
      }
    }
    const decision = authorizeDocument(caller, action, meta, membership);
    if (isDocRefusal(decision)) return decision;
    if (meta === undefined) return missing();
    return { meta, decision, ...(membership === undefined ? {} : { membership }) };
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

  /** Record `action`, committing the `state` it changed with it. */
  private audit(
    body: DocumentInternalBody,
    userId: string,
    action: AuditAction,
    target: string,
    state: Record<string, unknown> = {},
    alarm?: number,
  ): Promise<void> {
    const actor = { userId, via: body.caller.surface === 'mcp' ? 'agent' : 'user' } as const;
    return appendAudit(this.state.storage, { at: this.clock().toISOString(), actor, action, target }, state, alarm);
  }

  // --- create and import --------------------------------------------------

  private async init(body: DocumentInternalBody): Promise<Response> {
    const { documentId, ownerIndex, fingerprint, revisions, owner, visibility: chosen } = body as DocumentInternalBody & {
      documentId: string;
      ownerIndex: string;
      fingerprint: string;
      revisions: InitRevision[];
      owner: DocumentOwner;
      visibility: DocumentVisibility;
    };
    const allowed = authorizeDocument(body.caller, 'create');
    if (isDocRefusal(allowed)) return refuse(allowed);
    if (owner.kind === 'workspace') {
      const membership = resolvedMembership(body.memberships, owner.workspaceId, allowed.userId);
      const member = asMember(this.env, owner.workspaceId, membership);
      if (isDocRefusal(member)) return refuse(member);
    }
    const existing = await this.meta();
    if (existing !== undefined) {
      // An idempotent replay lands here with the same id and request; it gets
      // the document back only while the caller can still read it.
      // The same request replays even after a transfer: the caller's own key
      // named this id, and the read gate decides what they see of it now.
      if (existing.createFingerprint === fingerprint) {
        const read = await this.gate(body, 'read');
        if (isDocRefusal(read)) return refuse(read);
        // The first reply may have been lost and its listing slot given up.
        await this.owners.sync(existing);
        if (read.decision.access === 'content') {
          const moved = existing.ownerIndex === ownerIndex ? {} : { moved: true };
          return reply({ ok: true, document: viewOf(existing), replay: true, ...moved });
        }
      }
      return refuse(docRefusal('DOC_BAD_REQUEST', 'this document already exists'));
    }
    const bucket = this.bucket;
    if (bucket === undefined || body.actor === undefined) return refuse(unavailable());
    const now = this.clock().toISOString();
    const specs = await Promise.all(revisions.map((entry) => hashSpec(entry.spec)));
    const distinct = new Map(specs.map((hashed, index) => [hashed.specHash, { ...hashed, spec: (revisions[index] as InitRevision).spec }]));
    const storedBytes = [...distinct.values()].reduce((sum, hashed) => sum + hashed.specBytes, 0);
    // Before the first byte: if this stops short of the commit, the alarm
    // removes the bodies and gives the owner's reservation back.
    await this.owners.record(
      await this.owners.owed(documentId, undefined, { forget: [ownerIndex], staged: [...distinct.keys()] }),
    );
    for (const hashed of distinct.values()) {
      if (!(await storeBody(bucket, documentId, hashed))) {
        await this.owners.sync(undefined);
        return refuse(unavailable());
      }
    }
    let previous: JsonValue | undefined;
    const records: RevisionRecord[] = [];
    for (const [index, entry] of revisions.entries()) {
      const hashed = specs[index] as (typeof specs)[number];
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
    const meta: DocumentMeta = {
      schema: 1,
      documentId,
      owner: owner.kind === 'personal' ? { kind: 'personal', userId: allowed.userId } : owner,
      visibility: owner.kind === 'personal' ? 'restricted' : chosen,
      title: titleOf(previous ?? {}),
      ...(isDeckSpec(previous) ? { deck: true } : {}),
      ...(isCanvas(previous) ? { canvas: true } : {}),
      createdAt: now,
      updatedAt: now,
      headRevision: records.length,
      storedBytes,
      ownerIndex,
      createFingerprint: fingerprint,
      ...(owner.kind === 'workspace' ? { managers: [{ userId: allowed.userId, at: now }] } : {}),
    };
    // One put: at most `importRevisions` records, the head, and the audit event.
    const state = { [META_KEY]: meta, ...Object.fromEntries(records.map((entry) => [revKey(entry.revision), entry])) };
    const action = records[0]?.kind === 'import' ? 'import' : 'create';
    const owed = await this.owners.owed(documentId, meta, { staged: [] });
    try {
      await this.audit(body, allowed.userId, action, String(records.length), { ...state, ...owed.entries }, owed.alarm);
    } catch (error) {
      await this.owners.sync(await this.meta());
      throw error;
    }
    await this.owners.sync(meta);
    return reply({ ok: true, document: viewOf(meta), revision: publicRevision(records[records.length - 1] as RevisionRecord) }, 201);
  }

  // --- writes ---------------------------------------------------------------

  private async idempotent(
    key: unknown,
    fingerprint: string,
    scope: string,
  ): Promise<{ replay: Response } | { refusal: DocRefusal } | { key?: string }> {
    if (key === undefined) return {};
    if (typeof key !== 'string' || key === '' || key.length > DOCUMENT_LIMITS.idempotencyKeyChars) {
      return {
        refusal: docRefusal('DOC_BAD_REQUEST', `idempotencyKey must be 1 to ${DOCUMENT_LIMITS.idempotencyKeyChars} characters`),
      };
    }
    const store = (await this.state.storage.get<IdemStore>(IDEM_KEY)) ?? {};
    const scoped = `${scope}${key}`;
    const known = store[scoped];
    const fresh = known !== undefined && this.clock().getTime() - known.at < DOCUMENT_LIMITS.idempotencyHours * 3600 * 1000;
    if (!fresh) return { key: scoped };
    if (known.fingerprint !== fingerprint) {
      return { refusal: docRefusal('DOC_BAD_REQUEST', 'this idempotencyKey was already used for a different request') };
    }
    return { replay: reply(known.body, known.status) };
  }

  /** The stored keys with this answer added; nothing to write without a key. */
  private async remembered(
    key: string | undefined,
    fingerprint: string,
    status: number,
    body: unknown,
  ): Promise<{ [IDEM_KEY]?: IdemStore }> {
    if (key === undefined) return {};
    const now = this.clock().getTime();
    const store = (await this.state.storage.get<IdemStore>(IDEM_KEY)) ?? {};
    store[key] = { fingerprint, at: now, status, body };
    const keep = Object.entries(store)
      .filter(([, entry]) => now - entry.at < DOCUMENT_LIMITS.idempotencyHours * 3600 * 1000)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, DOCUMENT_LIMITS.idempotencyKeys);
    return { [IDEM_KEY]: Object.fromEntries(keep) };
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
    const nested = await this.nestedSince(meta, baseRevision);
    return docRefusal(
      'DOC_CONFLICT',
      `the document moved on: baseRevision ${baseRevision} is not the head ${meta.headRevision}; re-read it and apply your change again`,
      {
        currentRevision: meta.headRevision,
        changedBlocks: [...keys].slice(0, DOCUMENT_LIMITS.conflictBlocks),
        ...(nested.length > 0 ? { changedNested: nested.slice(0, DOCUMENT_LIMITS.conflictBlocks) } : {}),
        ...(frame || (meta.canvas && keys.size > DOCUMENT_LIMITS.conflictBlocks) ? { changedFrame: true } : {}),
      },
    );
  }

  /** Blocks inside other blocks changed since `base`; none when that cannot be read. */
  private async nestedSince(meta: DocumentMeta, base: number): Promise<string[]> {
    // A deck already names its objects, and a design has no nesting.
    if (meta.deck || meta.canvas || base < 1 || base >= meta.headRevision) return [];
    const before = await this.specAt(meta, base);
    const after = await this.specAt(meta, meta.headRevision);
    if (isDocRefusal(before) || isDocRefusal(after)) return [];
    return nestedChanges(before.spec, after.spec);
  }

  /** Edit, restore or undo: append one revision at `baseRevision`. */
  private async write(op: 'write' | 'restore', { body, meta, userId }: OperationContext): Promise<Response> {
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
        ...(Array.isArray(body.unlocked) ? { unlocked: body.unlocked as JsonValue } : {}),
        revision: (body.revision ?? null) as JsonValue,
        ...(body.blocks === undefined ? {} : { blocks: body.blocks as JsonValue }),
        summary,
      }),
    );
    // Keys are per user; the Personal owner keeps the bare keys stored before ownership existed.
    const scope = meta.owner.kind === 'personal' && meta.owner.userId === userId ? '' : `${userId}\u0000`;
    const idem = await this.idempotent(body.idempotencyKey, fingerprint, scope);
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
    let kept: { keptDatasets?: string[]; keptAssets?: string[] } = {};
    if (op === 'restore') {
      restoredFrom = wholeNumber(body.revision);
      if (restoredFrom === undefined) return refuse(docRefusal('DOC_BAD_REQUEST', 'restore needs the revision to bring back'));
      const target = await this.specAt(meta, restoredFrom);
      if (isDocRefusal(target)) return refuse(target);
      if (body.blocks === undefined) {
        prepared = { spec: target.spec, ...(await hashSpec(target.spec)) };
      } else {
        const ids = blockIdList(body.blocks, target.spec);
        if (isDocRefusal(ids)) return refuse(ids);
        if (isCanvas(head.spec)) return refuse(docRefusal('DOC_BAD_REQUEST', 'a design has no blocks'));
        const made = restoreBlocks(head.spec, target.spec, ids);
        if (!made.ok) {
          return refuse(
            'missing' in made
              ? docRefusal('DOC_NOT_FOUND', `no block "${made.missing}" in revision ${restoredFrom} to bring back`)
              : docRefusal('DOC_REJECTED', made.message),
          );
        }
        kept = {
          ...(made.keptDatasets.length > 0 ? { keptDatasets: made.keptDatasets } : {}),
          ...(made.keptAssets.length > 0 ? { keptAssets: made.keptAssets } : {}),
        };
        prepared = await prepareSpec({ spec: made.spec });
      }
    } else {
      if ((body.ops === undefined) === (body.spec === undefined)) {
        return refuse(docRefusal('DOC_BAD_REQUEST', 'send exactly one of ops or spec'));
      }
      if (body.spec !== undefined && isDeckSpec(head.spec) && isDeckSpec(body.spec)) {
        pinLockedCards(head.spec, body.spec as JsonValue);
      }
      prepared = await prepareSpec(
        body.ops === undefined ? { spec: body.spec } : { base: head.spec, ops: body.ops },
      );
    }
    if (isDocRefusal(prepared)) return refuse(prepared);
    if (isCanvas(prepared.spec) !== isCanvas(head.spec) || isDeckSpec(prepared.spec) !== isDeckSpec(head.spec)) {
      return refuse(docRefusal('DOC_REJECTED', 'create a new document to change its kind'));
    }
    if (isCanvas(head.spec) && isCanvas(prepared.spec)) {
      const denied = guardCanvas(head.spec, prepared.spec, op === 'write' ? body.unlocked : undefined);
      if (denied) return refuse(denied);
    }
    // Patch already checks individual lock operations. A whole-spec edit must
    // explicitly name each object it unlocks. Its protected content may only
    // change in a later edit. Restore never silently drops a lock.
    if ((op === 'restore' || body.ops === undefined) && isDeckSpec(head.spec)) {
      const unlocked = new Set<string>();
      const ids = op === 'write' && Array.isArray(body.unlocked) ? new Set(body.unlocked) : new Set();
      (prepared.spec as unknown as DeckDocument).slides.forEach((slide, i) => {
        slide.objects?.forEach((object, j) => {
          if (object.id && ids.has(object.id)) unlocked.add(`slides[${i}].objects[${j}]`);
        });
      });
      const diagnostics = lockedChanges(head.spec, prepared.spec, unlocked);
      if (diagnostics.length) return refuse(docRefusal('DOC_REJECTED', 'the edit overrides a lock', { diagnostics }));
    }
    // Block ids the compiler derives are not content: an editor writes them in.
    const content = (spec: JsonValue) => canonicalStringify(nameDocumentIds(spec));
    if (prepared.specHash === head.record.specHash || (!meta.canvas && content(prepared.spec) === content(head.spec))) {
      // Nothing changed: no revision is appended, so Undo stays meaningful.
      const answer = {
        ok: true,
        unchanged: true,
        ...kept,
        document: viewOf(meta),
        revision: publicRevision(head.record),
      };
      await this.state.storage.put(await this.remembered(idem.key, fingerprint, 200, answer));
      return reply(answer);
    }

    const bucket = this.bucket;
    const owners = this.env.DOCUMENT_OWNERS;
    if (bucket === undefined || owners === undefined || body.actor === undefined) return refuse(unavailable());
    // A body an interrupted write left would pass for one already counted.
    if (!(await this.owners.dropStaged(bucket, meta))) return refuse(unavailable());
    const isNew = !(await bodyExists(bucket, meta.documentId, prepared.specHash));
    const addBytes = isNew ? prepared.specBytes : 0;
    if (addBytes > 0) {
      // Owed before the charge: unless the revision commits, the alarm removes
      // the body and sets the owner's count back to what the document holds.
      await this.owners.record(await this.owners.owed(meta.documentId, meta, { staged: [prepared.specHash] }));
      const charged = await callOwnerIndex(owners, meta.ownerIndex, 'charge', {
        documentId: meta.documentId,
        bytes: addBytes,
        entry: ownerEntry(meta),
      });
      if (isDocRefusal(charged)) {
        await this.owners.sync(meta);
        return refuse(charged);
      }
      if (!(await storeBody(bucket, meta.documentId, prepared))) {
        await this.owners.sync(meta);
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
    const next: DocumentMeta = {
      ...meta,
      title: titleOf(prepared.spec),
      updatedAt: now,
      headRevision: record.revision,
      storedBytes: meta.storedBytes + addBytes,
    };
    const answer = {
      ok: true,
      ...kept,
      document: viewOf(next),
      revision: publicRevision(record),
    };
    const owed = await this.owners.owed(meta.documentId, next, { staged: [] });
    try {
      await this.audit(
        body,
        userId,
        op,
        String(record.revision),
        {
          [revKey(record.revision)]: record,
          [META_KEY]: next,
          ...(await this.remembered(idem.key, fingerprint, 201, answer)),
          ...owed.entries,
        },
        owed.alarm,
      );
    } catch (error) {
      // Nothing committed: the body goes and its bytes are given back.
      await this.owners.sync(await this.meta());
      throw error;
    }
    await this.owners.sync(next);
    return reply(answer, 201);
  }

  // --- reads ----------------------------------------------------------------

  /** Advisory only. This count resets when the object is evicted. */
  private async presence({ access, body, meta, userId, role, membership, now }: OperationContext): Promise<Response> {
    if (access !== 'content') return refuse(noContent());
    if (!meta.canvas) return refuse(docRefusal('DOC_BAD_REQUEST', 'presence is for Canvas documents'));
    const time = now.getTime();
    for (const [id, seen] of this.visitors) {
      if (time - seen >= 30_000) this.visitors.delete(id);
    }
    this.visitors.delete(userId);
    if (this.visitors.size >= 50) this.visitors.delete(this.visitors.keys().next().value as string);
    this.visitors.set(userId, time);
    return reply({
      ok: true, role, online: this.visitors.size, headRevision: meta.headRevision,
      canExport: !isDocRefusal(authorizeDocument(body.caller, 'export', meta, membership)),
      comments: (await this.state.storage.get<DocumentReview[]>(REVIEWS_KEY))?.length ?? 0,
    });
  }

  /** A comment names a slide or layer of one revision. It never advances the head. */
  private async reviews({ access, body, meta, userId }: OperationContext, post: boolean): Promise<Response> {
    if (access === 'metadata') return refuse(noContent());
    if (!meta.deck && !meta.canvas) return refuse(docRefusal('DOC_BAD_REQUEST', 'only a deck has slide reviews'));
    const held = await this.state.storage.get<DocumentReview[]>(REVIEWS_KEY) ?? [];
    if (!post) return reply({ ok: true, reviews: held });
    const revision = wholeNumber(body.baseRevision);
    const id = meta.canvas ? body.layerId : body.slideId;
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!revision || typeof id !== 'string' || !text || text.length > DOCUMENT_LIMITS.reviewChars) {
      return refuse(docRefusal('DOC_BAD_REQUEST', meta.canvas ? 'send a baseRevision, layerId and 1–1000 characters of text' : 'send a baseRevision, slideId and 1–1000 characters of text'));
    }
    const anchor = meta.canvas ? { layerId: id } : { slideId: id };
    const fingerprint = await sha256Hex(canonicalStringify({ op: 'review', revision, ...anchor, text }));
    const idem = await this.idempotent(body.idempotencyKey, fingerprint, userId + '\u0000');
    if ('replay' in idem) return idem.replay;
    if ('refusal' in idem) return refuse(idem.refusal);
    if (revision !== meta.headRevision) return refuse(await this.conflict(meta, revision));
    const head = await this.specAt(meta, revision);
    if (isDocRefusal(head)) return refuse(head);
    if (isCanvas(head.spec)) {
      if (!Object.hasOwn(head.spec.nodes, id)) return refuse(docRefusal('DOC_BAD_REQUEST', 'no such layer on this revision'));
    } else if (!isDeckSpec(head.spec) || !deckOutline(head.spec).some(node => node.type === 'slide' && node.key === id)) {
      return refuse(docRefusal('DOC_BAD_REQUEST', 'no such slide on this revision'));
    }
    const next = [...held, { revision, ...anchor, text, author: userId, at: this.clock().toISOString() }];
    if (next.length > DOCUMENT_LIMITS.reviewsPerDocument ||
        new TextEncoder().encode(JSON.stringify(next)).byteLength > DOCUMENT_LIMITS.reviewBytes) {
      return refuse(docRefusal('DOC_QUOTA', 'the review conversation is full'));
    }
    const answer = { ok: true, revision };
    await this.audit(body, userId, 'review', String(revision), {
      [REVIEWS_KEY]: next,
      ...(await this.remembered(idem.key, fingerprint, 201, answer)),
    });
    return reply(answer, 201);
  }

  private async get({ body, meta, access, role, membership }: OperationContext): Promise<Response> {
    if (access === 'metadata') return reply({ ok: true, access, document: metadataViewOf(meta) });
    const revision = body.revision === undefined ? meta.headRevision : wholeNumber(body.revision);
    if (revision === undefined) return refuse(docRefusal('DOC_BAD_REQUEST', 'revision must be a whole number'));
    const at = await this.specAt(meta, revision);
    if (isDocRefusal(at)) return refuse(at);
    let read: object | undefined;
    if (body.blocks !== undefined && body.includeSpec !== true) {
      if (isCanvas(at.spec)) return refuse(docRefusal('DOC_BAD_REQUEST', 'a design has no blocks; use includeSpec'));
      const ids = blockIdList(body.blocks, at.spec);
      if (isDocRefusal(ids)) return refuse(ids);
      const found = readBlocks(withBlockIds(at.spec), ids);
      if ('missing' in found) {
        return refuse(docRefusal('DOC_NOT_FOUND', `no block "${found.missing}" in revision ${revision}`));
      }
      read = found;
    }
    return reply({
      ok: true,
      document: viewOf(meta),
      role,
      revision: publicRevision(at.record),
      ...(isDeckSpec(at.spec) ? {
        deck: true,
        canExport: !isDocRefusal(authorizeDocument(body.caller, 'export', meta, membership)),
      } : {}),
      ...(meta.canvas ? { canExport: !isDocRefusal(authorizeDocument(body.caller, 'export', meta, membership)) } : {}),
      ...(read ?? {
        outline: isCanvas(at.spec) ? Object.values(at.spec.nodes).map(({id,type})=>({key:id,type})) : (isDeckSpec(at.spec) ? deckOutline(at.spec) : outlineOf(at.spec)).map(({ key, type }) => ({ key, type })),
      }),
      ...(body.includeSpec === true ? { spec: at.spec } : {}),
    });
  }

  private async history({ body, meta, access }: OperationContext): Promise<Response> {
    if (access === 'metadata') return refuse(noContent());
    const limit = Math.min(wholeNumber(body.limit) ?? DOCUMENT_LIMITS.pageDefault, DOCUMENT_LIMITS.pageMax);
    if (limit < 1) return refuse(docRefusal('DOC_BAD_REQUEST', 'limit must be at least 1'));
    const cursor = body.cursor === undefined ? undefined : Number(body.cursor);
    if (cursor !== undefined && !Number.isSafeInteger(cursor)) {
      return refuse(docRefusal('DOC_BAD_REQUEST', 'cursor must come from a previous history answer'));
    }
    const top = Math.min(cursor === undefined ? meta.headRevision : cursor - 1, meta.headRevision);
    const revisions = [];
    for (let revision = top; revision >= 1 && revisions.length < limit; revision -= 1) {
      const record = await this.record(revision);
      if (record !== undefined) revisions.push(publicRevision(record));
    }
    const last = revisions[revisions.length - 1];
    return reply({
      ok: true,
      documentId: meta.documentId,
      headRevision: meta.headRevision,
      revisions,
      ...(last !== undefined && last.revision > 1 ? { nextCursor: String(last.revision) } : {}),
    });
  }

  private async diff({ body, meta, access }: OperationContext): Promise<Response> {
    if (access === 'metadata') return refuse(noContent());
    const to = body.to === undefined ? meta.headRevision : wholeNumber(body.to);
    const from = body.from === undefined ? (to ?? 1) - 1 : wholeNumber(body.from);
    if (from === undefined || to === undefined) {
      return refuse(docRefusal('DOC_BAD_REQUEST', 'from and to must be whole revision numbers'));
    }
    if (from === 0 && to === 1) {
      // The first revision against an empty document.
      const first = await this.specAt(meta, 1);
      if (isDocRefusal(first)) return refuse(first);
      const empty = isDeckSpec(first.spec) ? { kind: 'deck', version: 1, slides: [] } : { version: 1, blocks: [] };
      return reply({
        ok: true,
        from: 0,
        to: 1,
        ops: [{ op: 'replace', path: '', value: first.spec }],
        ...changedBlocks(undefined, first.spec),
        ...(isCanvas(first.spec) ? {} : { blocks: blockChanges(empty, first.spec) }),
      });
    }
    const left = await this.specAt(meta, from);
    if (isDocRefusal(left)) return refuse(left);
    const right = await this.specAt(meta, to);
    if (isDocRefusal(right)) return refuse(right);
    return reply({
      ok: true,
      from,
      to,
      ops: documentDiff(left.spec, right.spec),
      ...changedBlocks(left.spec, right.spec),
      ...(isCanvas(right.spec) ? {} : { blocks: blockChanges(left.spec, right.spec) }),
    });
  }

  /** Built outside the mutex: the revisions it reads never change. */
  private async exportBundle({ body, meta, userId, locked }: OperationContext): Promise<Response> {
    const bucket = this.bucket;
    if (bucket === undefined) return refuse(unavailable());
    const revisions: RevisionRecord[] = [];
    const bodies: Record<string, JsonValue> = {};
    let bytes = 0;
    for (let revision = 1; revision <= meta.headRevision; revision += 1) {
      const record = await this.record(revision);
      if (record === undefined) return refuse(unavailable());
      revisions.push(record);
      if (bodies[record.specHash] !== undefined) continue;
      bytes += record.specBytes;
      if (bytes > DOCUMENT_LIMITS.exportBytes) {
        return refuse(docRefusal('DOC_QUOTA', `the export would exceed ${DOCUMENT_LIMITS.exportBytes} bytes of specs`));
      }
      const spec = await readBody(bucket, meta.documentId, record.specHash);
      if (spec === undefined) return refuse(unavailable());
      bodies[record.specHash] = spec;
    }
    const view = viewOf(meta);
    // R2 took a while: the export leaves only if the caller may still have it.
    const refused = await locked(async () => {
      const again = await this.gate(body, 'export');
      if (isDocRefusal(again)) return again;
      if (again.meta.deletedAt !== undefined) return missing();
      await this.audit(body, userId, 'export', String(meta.headRevision));
      return undefined;
    });
    if (refused !== undefined) return refuse(refused);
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

  private async remove({ body, meta, userId, access }: OperationContext, undo: boolean): Promise<Response> {
    const now = this.clock();
    const shown = (value: DocumentMeta) => (access === 'content' ? viewOf(value) : metadataViewOf(value));
    if (undo) {
      if (meta.deletedAt === undefined) return reply({ ok: true, document: shown(meta) });
      // Past the window it is gone, whether or not the purge has reached it.
      if (now.getTime() >= purgeAt(meta.deletedAt)) return refuse(missing());
      const { deletedAt: _deletedAt, ...rest } = meta;
      const next: DocumentMeta = { ...rest, updatedAt: now.toISOString() };
      const owed = await this.owners.owed(meta.documentId, next);
      await this.audit(body, userId, 'undelete', meta.documentId, { [META_KEY]: next, ...owed.entries }, owed.alarm);
      await this.owners.sync(next);
      return reply({ ok: true, document: shown(next) });
    }
    if (meta.deletedAt !== undefined) return refuse(missing());
    const next: DocumentMeta = { ...meta, deletedAt: now.toISOString() };
    const owed = await this.owners.owed(meta.documentId, next);
    await this.audit(body, userId, 'delete', meta.documentId, { [META_KEY]: next, ...owed.entries }, owed.alarm);
    await this.owners.sync(next);
    return reply({
      ok: true,
      document: shown(next),
      purgeAfter: new Date(purgeAt(now.toISOString())).toISOString(),
    });
  }

  /** Purge a document whose restore window has passed: bodies, log, index entry. */
  async alarm(): Promise<void> {
    await this.mutex.run(async () => {
      const meta = await this.meta();
      const now = this.clock().getTime();
      if (meta?.deletedAt === undefined || now < purgeAt(meta.deletedAt)) {
        if ((await this.state.storage.get(INDEX_PENDING_KEY)) !== undefined) await this.owners.sync(meta);
        else await this.owners.arm(meta);
        return;
      }
      // Armed before the purge starts, so a failed or interrupted one is run again.
      await this.state.storage.setAlarm(now + PURGE_RETRY_MS);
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
          return;
        }
      }
      // What is left to tell the indexes is written first, so it outlives `meta`.
      await this.owners.record(
        await this.owners.owed(meta.documentId, undefined, { forget: [meta.ownerIndex], staged: [] }),
      );
      const revisions = Array.from({ length: meta.headRevision }, (_, index) => revKey(index + 1));
      await deleteKeys(this.state.storage, [...revisions, IDEM_KEY, REVIEWS_KEY]);
      await deleteAudit(this.state.storage);
      await this.state.storage.delete(META_KEY);
      await this.owners.sync(undefined);
    });
  }

  private async run(name: DocumentOp, body: DocumentInternalBody): Promise<Response> {
    const operation: Operation = OPERATIONS[name];
    // A list row is asked for one Workspace; an entry that has since moved is no row of it.
    if (name === 'summary') {
      const owner = (await this.meta())?.owner;
      if (owner?.kind !== 'workspace' || owner.workspaceId !== body.workspaceId) return refuse(missing());
    }
    const gated = await this.gate(body, operation.action);
    if (isDocRefusal(gated)) return refuse(gated);
    const { meta, decision, membership } = gated;
    // Only a human Studio session can enter the Canvas content paths.
    // In particular a Docs client cannot save, export or restore a design.
    if (meta.canvas) {
      if (body.caller.surface !== 'rest' || body.caller.delegated) return refuse(missing());
      if (['share', 'confirm-share', 'open-share'].includes(name))
        return refuse(docRefusal('DOC_FORBIDDEN', 'share a Canvas document by grant only'));
      if (body.canvas === true && meta.owner.kind === 'workspace' && body.workspaceId !== meta.owner.workspaceId)
        return refuse(missing());
      if (body.canvas !== true && ['get', 'write', 'history', 'restore', 'export', 'diff', 'review', 'reviews', 'presence'].includes(name))
        return refuse(missing());
      if (name === 'revoke-grant' && typeof body.userId === 'string') this.visitors.delete(body.userId);
      if (name === 'delete' || name === 'transfer') this.visitors.clear();
    } else if (body.canvas === true) return refuse(missing());
    // Put back a lost alarm, only for someone with access; opening a share is
    // gated on sign-in alone.
    if (operation.action !== 'open-share') await this.owners.arm(meta);
    if (meta.deletedAt !== undefined && operation.deleted !== true) return refuse(missing());
    const context: OperationContext = {
      body,
      meta,
      userId: decision.userId,
      access: decision.access,
      ...(decision.role === undefined ? {} : { role: decision.role }),
      ...(membership === undefined ? {} : { membership }),
      env: this.env,
      storage: this.state.storage,
      now: this.clock(),
      owners: this.owners,
      locked: (task) => this.mutex.run(async () => task(await this.meta())),
      specAt: (revision) => this.specAt(meta, revision),
    };
    return operation.run(context, this.handlers);
  }

  /** The handlers that live on this class, bound for OPERATIONS. */
  private readonly handlers: ObjectHandlers = {
    get: (context) => this.get(context),
    history: (context) => this.history(context),
    presence: (context) => this.presence(context),
    reviews: (context) => this.reviews(context, false),
    review: (context) => this.reviews(context, true),
    diff: (context) => this.diff(context),
    export: (context) => this.exportBundle(context),
    write: (context) => this.write('write', context),
    restore: (context) => this.write('restore', context),
    delete: (context) => this.remove(context, false),
    undelete: (context) => this.remove(context, true),
  };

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
    if (op !== 'init' && !Object.hasOwn(OPERATIONS, op)) {
      return refuse(docRefusal('DOC_NOT_FOUND', 'no such operation'));
    }
    const name = op as DocumentOp;
    try {
      if (op === 'init') return await this.mutex.run(() => this.init(body));
      return await (OPERATIONS[name].mutates ? this.mutex.run(() => this.run(name, body)) : this.run(name, body));
    } catch (error) {
      if (!(error instanceof MembershipNeeded)) throw error;
      const { workspaceId, userId, fresh } = error;
      return reply({ needsMembership: { workspaceId, userId, fresh } });
    }
  }
}

type ObjectHandlers = Record<
  'get' | 'history' | 'presence' | 'reviews' | 'review' | 'diff' | 'export' | 'write' | 'restore' | 'delete' | 'undelete',
  (context: OperationContext) => Promise<Response>
>;

interface Operation {
  /** What `authorizeDocument` is asked before the handler runs. */
  action: DocumentAction;
  /** Runs under the object's mutex. */
  mutates: boolean;
  /** May run on a soft-deleted document. */
  deleted?: boolean;
  run(context: OperationContext, own: ObjectHandlers): Promise<Response>;
}

const own = (name: keyof ObjectHandlers) => (context: OperationContext, handlers: ObjectHandlers) =>
  handlers[name](context);

export type DocumentOp =
  | 'get'
  | 'summary'
  | 'history'
  | 'presence'
  | 'reviews'
  | 'review'
  | 'diff'
  | 'export'
  | 'write'
  | 'restore'
  | 'delete'
  | 'undelete'
  | 'transfer'
  | 'visibility'
  | 'grants'
  | 'grant'
  | 'revoke-grant'
  | 'appoint-manager'
  | 'shares'
  | 'share'
  | 'confirm-share'
  | 'revoke-share'
  | 'open-share'
  | 'audit';

/** Every operation on an existing document and the permission it needs. */
export const OPERATIONS: Readonly<Record<DocumentOp, Operation>> = {
  get: { action: 'read', mutates: false, run: own('get') },
  // One row of a Workspace listing, which also shows deleted documents.
  summary: {
    action: 'read',
    mutates: false,
    deleted: true,
    run: async ({ meta, access, role, membership }) => {
      const deleted = meta.deletedAt !== undefined;
      const full = access === 'content' && (!deleted || role === 'manager');
      // A deleted document is named only to who can bring it back or administer it.
      if (!full && deleted && !(membership?.member === true && membership.admin)) return refuse(missing());
      return reply({ ok: true, deleted, row: full ? { ...viewOf(meta), role } : metadataViewOf(meta) });
    },
  },
  history: { action: 'read', mutates: false, run: own('history') },
  presence: { action: 'read', mutates: true, run: own('presence') },
  reviews: { action: 'read', mutates: false, run: own('reviews') },
  review: { action: 'review', mutates: true, run: own('review') },
  diff: { action: 'read', mutates: false, run: own('diff') },
  export: { action: 'export', mutates: false, run: own('export') },
  write: { action: 'write', mutates: true, run: own('write') },
  restore: { action: 'restore', mutates: true, run: own('restore') },
  delete: { action: 'delete', mutates: true, deleted: true, run: own('delete') },
  undelete: { action: 'delete', mutates: true, deleted: true, run: own('undelete') },
  transfer: { action: 'transfer', mutates: true, run: (context) => transfer(context) },
  visibility: { action: 'visibility', mutates: true, run: (context) => visibility(context) },
  grants: { action: 'audit', mutates: false, run: (context) => listGrants(context) },
  grant: { action: 'grant', mutates: true, run: (context) => grant(context) },
  'revoke-grant': { action: 'grant', mutates: true, run: (context) => revokeGrant(context) },
  'appoint-manager': { action: 'appoint', mutates: true, run: (context) => appointManager(context) },
  shares: { action: 'share', mutates: false, run: (context) => listShares(context) },
  share: { action: 'share', mutates: true, run: (context) => createShare(context) },
  'confirm-share': { action: 'share', mutates: true, run: (context) => changeShare(context, 'confirm') },
  'revoke-share': { action: 'share', mutates: true, run: (context) => changeShare(context, 'revoke') },
  'open-share': { action: 'open-share', mutates: false, run: (context) => openShare(context) },
  audit: { action: 'audit', mutates: false, run: (context) => auditTrail(context) },
};
