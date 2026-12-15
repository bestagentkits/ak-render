/**
 * The destination lifecycle every provider shares.
 *
 *   prepare   check the path, the policy and who owns the path; nothing is written
 *   write     store the page under its content-derived version key, create-only
 *   verify    read the version back and compare its SHA-256
 *   promote   move the path's alias to that version with a compare-and-swap, then
 *             read the alias back; a lost race retries on the newer alias
 *   receipt   canonical URL, version URL, version, store, retention
 *
 * Listing versions, rolling back, changing visibility and revoking are separate
 * operations under the same ownership rule: only the subject that created a
 * path can move, expose or delete it. A version is immutable: its key is its
 * hash, so a write either finds the same bytes or creates them, and the alias
 * is a single object, so a reader always sees one whole version.
 */

import type { PublishFailureInit } from '../publish-failure.js';
import { artifactHashOf } from '../publish-store-loop.js';
import {
  canonicalUrlOf,
  checkPath,
  isVersion,
  keysOf,
  namespaceOf,
  rootOf,
  versionUrlOf,
} from './destination-path.js';
import type {
  AliasRecord,
  DestinationBackend,
  DestinationPolicy,
  DestinationVisibility,
  PublicView,
  VersionEntry,
  VersionSummary,
} from './destination-types.js';

/** Alias compare-and-swap attempts before a publish reports PROMOTION_FAILED. */
export const MAX_PROMOTION_ATTEMPTS = 5;
const ALIAS_SCHEMA = 'ak-render.destination-alias/v1';
const DAY_MS = 24 * 60 * 60 * 1000;

export type Outcome<T> = { ok: true; value: T } | { ok: false; failure: PublishFailureInit };

export interface DestinationAccess {
  backend: DestinationBackend;
  policy: DestinationPolicy;
  /** The caller. A local export uses one fixed subject. */
  subject: string;
  /** Milliseconds since the epoch; tests pass a fake. */
  clock?: () => number;
}

export const refused = (init: PublishFailureInit): { ok: false; failure: PublishFailureInit } => ({
  ok: false,
  failure: init,
});

const storageDown = (what: string) =>
  refused({
    code: 'STORAGE_UNAVAILABLE',
    message: `the destination could not ${what}; retry shortly`,
  });

const notFound = (path: string) =>
  refused({
    code: 'NOT_FOUND',
    message: `nothing is published at ${path} for this caller`,
    remediation: 'Check the destination and path; destination versions lists what you published.',
  });

function parseAlias(body: string): AliasRecord | undefined {
  try {
    const value = JSON.parse(body) as Partial<AliasRecord>;
    if (
      value.schema !== ALIAS_SCHEMA ||
      typeof value.owner !== 'string' ||
      !isVersion(value.version) ||
      (value.visibility !== 'private' && value.visibility !== 'public') ||
      !Array.isArray(value.history)
    ) {
      return undefined;
    }
    return value as AliasRecord;
  } catch {
    return undefined;
  }
}

/** Read one alias. A body that is not an alias counts as storage trouble, never as absent. */
export async function readAlias(
  backend: DestinationBackend,
  root: string,
): Promise<{ record: AliasRecord; etag: string } | undefined> {
  const object = await backend.get(keysOf(root).alias);
  if (object === undefined) return undefined;
  const record = parseAlias(object.body);
  if (record === undefined) throw new Error('alias record is unreadable');
  return { record, etag: object.etag };
}

export function isExpiredEntry(entry: VersionEntry, now: number): boolean {
  return entry.expiresAt !== undefined && Date.parse(entry.expiresAt) <= now;
}

/**
 * A backend's refusal to change the static mirror at `root` (another store
 * wrote it), or `undefined`. Run before anything is written or moved.
 */
export async function servedRefusal(
  backend: DestinationBackend,
  root: string,
): Promise<PublishFailureInit | undefined> {
  if (backend.checkServed === undefined) return undefined;
  try {
    return await backend.checkServed(root);
  } catch (error) {
    const code = (error as { code?: unknown } | undefined)?.code;
    return {
      code: 'STORAGE_UNAVAILABLE',
      message: `the served folder could not be checked (${typeof code === 'string' ? code : 'unknown error'}); nothing was changed`,
    };
  }
}

/** The checks every operation starts with: a valid path, and the caller's namespace. */
export async function prepare(
  access: DestinationAccess,
  pathValue: unknown,
): Promise<Outcome<{ path: string; root: string; namespace: string }>> {
  const checked = checkPath(pathValue);
  if (!checked.ok) return refused({ code: 'BAD_REQUEST', message: checked.reason });
  const { owner } = access.policy;
  if (owner !== undefined && owner !== access.subject) {
    return refused({
      code: 'DESTINATION_FORBIDDEN',
      message: `destination ${access.policy.name} belongs to a single owner; nothing was written`,
    });
  }
  const namespace = await namespaceOf(access.subject, owner);
  return {
    ok: true,
    value: { path: checked.path, namespace, root: rootOf(namespace, checked.path) },
  };
}

export function visibilityRefusal(
  policy: DestinationPolicy,
  visibility: string,
): PublishFailureInit | undefined {
  if ((policy.visibilities as readonly string[]).includes(visibility)) return undefined;
  return {
    code: 'DESTINATION_FORBIDDEN',
    message: `destination ${policy.name} does not allow ${visibility} reports; nothing was changed`,
    remediation: `Use one of: ${policy.visibilities.join(', ')}. Public reports need an operator policy that allows them.`,
  };
}

/**
 * Store `html` as the immutable version its hash names and read it back. An
 * object already at that key with other bytes (a torn earlier write) is
 * replaced, compare-and-swap on its etag; matching bytes are left alone.
 */
export async function writeVersion(
  backend: DestinationBackend,
  root: string,
  version: string,
  html: string,
  artifactHash: string,
  metadata: Record<string, string>,
): Promise<'written' | 'reused' | PublishFailureInit> {
  const key = keysOf(root).page(version);
  const existing = await backend.get(key);
  let outcome: 'written' | 'reused' = 'written';
  if (existing !== undefined && (await artifactHashOf(existing.body)) === artifactHash) {
    outcome = 'reused';
  } else {
    await backend.put(key, html, {
      contentType: 'text/html; charset=utf-8',
      metadata,
      condition: existing === undefined ? { ifAbsent: true } : { ifMatch: existing.etag },
    });
    // A lost condition means another writer stored this version at the same
    // moment; the readback below decides whether its bytes are right.
  }
  const read = await backend.get(key);
  if (read === undefined || (await artifactHashOf(read.body)) !== artifactHash) {
    return {
      code: 'VERIFY_FAILED',
      message:
        'the stored version could not be read back with the expected hash; the alias was not moved',
    };
  }
  return outcome;
}

export interface Promotion {
  record: AliasRecord;
  previous?: AliasRecord;
}

/**
 * Move an alias with compare-and-swap. `next` builds the new record from the
 * current one, returns `undefined` to keep it, or a refusal. After a write
 * the alias is read again, so a promotion that did not land is never reported.
 * Superseded versions the new history drops are deleted, and a static mirror
 * is refreshed, even when the alias already held the right version, so a
 * retry repairs an export an interrupted call left stale. A mirror that fails
 * after the alias moved is MIRROR_FAILED, which says the alias moved, never a
 * storage outage that claims nothing changed.
 */
export async function promote(
  access: DestinationAccess,
  root: string,
  next: (current: AliasRecord | undefined) => AliasRecord | undefined | PublishFailureInit,
): Promise<Outcome<Promotion>> {
  const { backend } = access;
  const key = keysOf(root).alias;
  for (let attempt = 0; attempt < MAX_PROMOTION_ATTEMPTS; attempt += 1) {
    const current = await readAlias(backend, root);
    if (current !== undefined && current.record.owner !== access.subject) {
      return refused({
        code: 'DESTINATION_FORBIDDEN',
        message: 'this path belongs to another owner; nothing was changed',
      });
    }
    const built = next(current?.record);
    if (built !== undefined && 'code' in built) return refused(built);
    const foreign = await servedRefusal(backend, root);
    if (foreign !== undefined) return refused(foreign);
    let record = current?.record;
    if (built !== undefined) {
      const put = await backend.put(key, `${JSON.stringify(built, null, 2)}\n`, {
        contentType: 'application/json',
        condition: current === undefined ? { ifAbsent: true } : { ifMatch: current.etag },
      });
      if (put === undefined) continue;
      // Read back: the alias must be ours, or a later promotion that kept ours
      // in its history (a concurrent publish that landed after this one).
      const confirmed = await readAlias(backend, root);
      const landed =
        confirmed !== undefined &&
        (confirmed.etag === put.etag ||
          confirmed.record.history.some((item) => item.version === built.version));
      if (!landed) {
        return refused({
          code: 'PROMOTION_FAILED',
          message:
            'the alias could not be read back after it was moved; check destination versions before retrying',
        });
      }
      record = built;
    }
    if (record === undefined) return refused({ code: 'NOT_FOUND', message: 'nothing to promote' });
    if (current !== undefined && built !== undefined)
      await prune(backend, root, current.record, built);
    const mirrored = await refreshMirror(access, root, record);
    if (mirrored !== undefined) return refused(mirrored);
    return {
      ok: true,
      value: { record, ...(current === undefined ? {} : { previous: current.record }) },
    };
  }
  return refused({
    code: 'PROMOTION_FAILED',
    message: `the alias kept changing under ${MAX_PROMOTION_ATTEMPTS} concurrent updates; it still serves the version it served before`,
  });
}

/**
 * Copy what `record` serves publicly into a backend's static mirror: nothing
 * for a private path, else the current page and every kept, unexpired version
 * whose stored bytes still match their hash.
 */
export async function refreshMirror(
  access: DestinationAccess,
  root: string,
  record: AliasRecord | undefined,
): Promise<PublishFailureInit | undefined> {
  const { backend } = access;
  if (backend.mirror === undefined) return undefined;
  try {
    let view: PublicView | undefined;
    if (record?.visibility === 'public') {
      const nowMs = (access.clock ?? Date.now)();
      const versions: { version: string; html: string }[] = [];
      for (const entry of record.history) {
        if (isExpiredEntry(entry, nowMs)) continue;
        const page = await backend.get(keysOf(root).page(entry.version));
        if (page === undefined || (await artifactHashOf(page.body)) !== entry.artifactHash)
          continue;
        versions.push({ version: entry.version, html: page.body });
      }
      const current = versions.find((item) => item.version === record.version);
      if (current === undefined) throw new Error('the current version could not be read back');
      view = { current: current.html, versions };
    }
    const refusal = await backend.mirror(root, view);
    if (refusal === undefined) return undefined;
    // Typed, never wrapped as MIRROR_FAILED: running the same command again
    // meets the same files, so the answer says how to reset the alias instead.
    return {
      ...refusal,
      message: `${record === undefined ? 'the path was revoked' : `the alias now serves version ${record.version} (${record.visibility})`}, but ${refusal.message}; nothing in the served folder was changed`,
      remediation:
        "This store's alias moved, but the served folder holds files at this path that this store did not write, so it serves nothing from this store. Do not rerun the same command unchanged. Either move the conflicting files named in message out of the served folder and run it again, run destination revoke for this path with the same --store to drop this store's alias and versions (it deletes only this store's own files), or publish with --store naming the store that wrote those files.",
      details: {
        ...(refusal.details as Record<string, unknown> | undefined),
        aliasMoved: true,
        ...(record === undefined ? {} : { version: record.version, visibility: record.visibility }),
      },
    };
  } catch (error) {
    const code = (error as { code?: unknown } | undefined)?.code;
    const reason =
      typeof code === 'string' ? code : error instanceof Error ? error.message : 'unknown error';
    return {
      code: 'MIRROR_FAILED',
      message:
        record === undefined
          ? `the path was revoked, but the served folder could not be cleared (${reason})`
          : `the alias now serves version ${record.version} (${record.visibility}), but the served folder could not be updated (${reason})`,
      details: {
        aliasMoved: true,
        ...(record === undefined ? {} : { version: record.version, visibility: record.visibility }),
      },
    };
  }
}

/** Delete versions the new history no longer keeps. Best effort: leftovers cost storage, not correctness. */
async function prune(
  backend: DestinationBackend,
  root: string,
  before: AliasRecord,
  after: AliasRecord,
): Promise<void> {
  const kept = new Set(after.history.map((entry) => entry.version));
  const keys = keysOf(root);
  const dropped = before.history
    .filter((entry) => !kept.has(entry.version))
    .flatMap((entry) => [keys.page(entry.version), keys.spec(entry.version)]);
  if (dropped.length === 0) return;
  try {
    await backend.delete(dropped);
  } catch {
    // Kept versions are untouched either way.
  }
}

/** A new alias record with `entry` current, keeping `keepVersions` superseded entries. */
export function aliasWith(
  access: DestinationAccess,
  current: AliasRecord | undefined,
  entry: VersionEntry,
  visibility: DestinationVisibility,
  now: number,
): AliasRecord {
  const earlier = (current?.history ?? []).filter((item) => item.version !== entry.version);
  return {
    schema: ALIAS_SCHEMA,
    owner: access.subject,
    version: entry.version,
    visibility,
    updatedAt: new Date(now).toISOString(),
    history: [entry, ...earlier.slice(0, access.policy.retention.keepVersions)],
  };
}

export function entryFor(
  policy: DestinationPolicy,
  version: string,
  artifactHash: string,
  now: number,
  spec: boolean,
): VersionEntry {
  const { retention } = policy;
  return {
    version,
    artifactHash,
    publishedAt: new Date(now).toISOString(),
    ...(retention.mode === 'days' && retention.days !== undefined
      ? { expiresAt: new Date(now + retention.days * DAY_MS).toISOString() }
      : {}),
    ...(spec ? { spec: true } : {}),
  };
}

export function summaries(
  policy: DestinationPolicy,
  root: string,
  record: AliasRecord,
): VersionSummary[] {
  return record.history.map((entry) => ({
    ...entry,
    current: entry.version === record.version,
    versionUrl: versionUrlOf(policy.baseUrl, root, entry.version),
  }));
}

export const urlsOf = (policy: DestinationPolicy, root: string, version: string) => ({
  canonicalUrl: canonicalUrlOf(policy.baseUrl, root),
  versionUrl: versionUrlOf(policy.baseUrl, root, version),
});

export { notFound, storageDown };
