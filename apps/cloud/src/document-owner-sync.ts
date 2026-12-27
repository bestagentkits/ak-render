/**
 * How a document object keeps its owner indexes right across interruptions.
 *
 * The object can be evicted at any await. So the change, a record of what is
 * still owed to the indexes (`index-pending`) and the alarm that will pay it
 * are committed together, before any call to another object or to the body
 * bucket that would otherwise be forgotten. The record also names the bodies
 * staged for a commit that has not happened, so they are removed rather than
 * left in the bucket uncounted.
 *
 * The object has one alarm. It is only ever moved earlier: what it is for is
 * read again when it fires, and whatever is still due is armed then.
 */

import type { DurableObjectState, Env, R2Bucket } from './bindings.js';
import {
  DOCUMENT_LIMITS,
  type DocumentMeta,
  isDocRefusal,
  type RevisionRecord,
} from './document-contract.js';
import { callOwnerIndex, type OwnerEntry } from './document-owner-object.js';
import { discardBodies } from './document-spec.js';

export const INDEX_PENDING_KEY = 'index-pending';
const INDEX_RETRY_MS = 60_000;

/** Index work still to do: the current entry to write, and old owners to leave. */
export interface IndexPending {
  documentId: string;
  forget: string[];
  /** Spec hashes being stored for a revision that is not committed yet. */
  staged?: string[];
}

export const revKey = (revision: number) => `rev:${revision}`;

export const purgeAt = (deletedAt: string) =>
  Date.parse(deletedAt) + DOCUMENT_LIMITS.softDeleteDays * 86_400_000;

export function ownerEntry(meta: DocumentMeta): OwnerEntry {
  return {
    documentId: meta.documentId,
    title: meta.title,
    ...(meta.canvas ? {canvas:true} : {}),
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    headRevision: meta.headRevision,
    storedBytes: meta.storedBytes,
    ...(meta.deletedAt === undefined ? {} : { deletedAt: meta.deletedAt }),
  };
}

/** What to commit with a change so that the indexes hear of it. */
export interface Owed {
  entries: { [INDEX_PENDING_KEY]: IndexPending };
  /** Absent when the alarm already set will do. */
  alarm: number | undefined;
}

export class OwnerSync {
  constructor(
    private readonly storage: DurableObjectState['storage'],
    private readonly env: Env,
    private readonly clock: () => Date,
  ) {}

  private pending(): Promise<IndexPending | undefined> {
    return this.storage.get<IndexPending>(INDEX_PENDING_KEY);
  }

  /**
   * `due`, if the alarm has to be written for it: none is set, or `due` is
   * earlier. Past its restore window the alarm set is the purge, running or
   * backing off after a failure, and nothing pulls it forward.
   */
  private async needed(due: number, meta: DocumentMeta | undefined): Promise<number | undefined> {
    const set = await this.storage.getAlarm();
    if (set === null) return due;
    if (meta?.deletedAt !== undefined && this.clock().getTime() >= purgeAt(meta.deletedAt))
      return undefined;
    return due < set ? due : undefined;
  }

  /**
   * The record and alarm for a change that leaves the indexes behind. `forget`
   * adds indexes to leave; `staged` replaces the bodies awaiting a commit, and
   * what is recorded stays when it is absent.
   */
  async owed(
    documentId: string,
    meta: DocumentMeta | undefined,
    change: { forget?: string[]; staged?: string[] } = {},
  ): Promise<Owed> {
    const pending = await this.pending();
    const forget = [...new Set([...(pending?.forget ?? []), ...(change.forget ?? [])])];
    const staged = change.staged ?? pending?.staged ?? [];
    const retry = this.clock().getTime() + INDEX_RETRY_MS;
    const due = meta?.deletedAt === undefined ? retry : Math.min(retry, purgeAt(meta.deletedAt));
    return {
      entries: {
        [INDEX_PENDING_KEY]: { documentId, forget, ...(staged.length > 0 ? { staged } : {}) },
      },
      alarm: await this.needed(due, meta),
    };
  }

  /** Commit `owed` on its own, ahead of a step that changes nothing here. */
  async record(owed: Owed): Promise<void> {
    if (owed.alarm === undefined) return this.storage.put(owed.entries);
    // Issued with no await between them, so the platform commits both or neither.
    await Promise.all([this.storage.setAlarm(owed.alarm), this.storage.put(owed.entries)]);
  }

  /**
   * Remove staged bodies no committed revision names; `meta` is the committed
   * head, and the caller holds the document's lock. False when the bucket would
   * not let them go: they stay recorded, to be tried again.
   */
  async dropStaged(bucket: R2Bucket, meta: DocumentMeta | undefined): Promise<boolean> {
    const pending = await this.pending();
    if (pending?.staged === undefined) return true;
    const { staged, ...rest } = pending;
    const unnamed = new Set(staged);
    // Revision records only: the bodies themselves are in the bucket.
    for (let revision = 1; revision <= (meta?.headRevision ?? 0); revision += 1) {
      const record = await this.storage.get<RevisionRecord>(revKey(revision));
      if (record !== undefined) unnamed.delete(record.specHash);
    }
    if (!(await discardBodies(bucket, pending.documentId, [...unnamed]))) return false;
    await this.storage.put(INDEX_PENDING_KEY, rest);
    return true;
  }

  /**
   * Bring the owner indexes up to date: write the entry under the current
   * owner, and only once that is done leave the previous owners, so a failed
   * call never loses the listing. What failed is retried by the alarm.
   * `meta` is absent when nothing is committed: before a create, or once the
   * document is purged.
   */
  async sync(meta: DocumentMeta | undefined): Promise<void> {
    const documentId = meta?.documentId ?? (await this.pending())?.documentId;
    if (documentId === undefined) return;
    // Owed before anything is asked of another object.
    await this.record(await this.owed(documentId, meta));
    const bucket = this.env.DOCUMENT_BODIES;
    if (bucket !== undefined) await this.dropStaged(bucket, meta);
    const owners = this.env.DOCUMENT_OWNERS;
    if (owners === undefined) return;
    const pending = (await this.pending()) as IndexPending;
    const synced =
      meta === undefined ||
      !isDocRefusal(
        await callOwnerIndex(owners, meta.ownerIndex, 'sync', { entry: ownerEntry(meta) }),
      );
    const forget: string[] = [];
    for (const name of pending.forget) {
      if (name === meta?.ownerIndex) continue;
      if (!synced || isDocRefusal(await callOwnerIndex(owners, name, 'forget', { documentId }))) {
        forget.push(name);
      }
    }
    if (synced && forget.length === 0 && pending.staged === undefined) {
      await this.storage.delete(INDEX_PENDING_KEY);
    } else {
      await this.storage.put(INDEX_PENDING_KEY, { ...pending, forget });
    }
    await this.arm(meta);
  }

  /**
   * Arm what the committed state needs: the retry of owed index work and the
   * purge of a deleted document. Also run when someone with access addresses the
   * document, so a lost alarm is put back.
   */
  async arm(meta: DocumentMeta | undefined): Promise<void> {
    const due: number[] = [];
    if ((await this.pending()) !== undefined) due.push(this.clock().getTime() + INDEX_RETRY_MS);
    if (meta?.deletedAt !== undefined) due.push(purgeAt(meta.deletedAt));
    if (due.length === 0) return;
    const alarm = await this.needed(Math.min(...due), meta);
    if (alarm !== undefined) await this.storage.setAlarm(alarm);
  }
}
