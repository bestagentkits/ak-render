/**
 * The provider-neutral destination contract: what a durable, versioned report
 * store must offer, independent of the compiler and of any one provider.
 *
 * A provider implements only `DestinationBackend`, a handful of object
 * primitives (read, conditional write, delete, list). The lifecycle every
 * provider shares (prepare, write an immutable version, read it back, promote
 * the stable alias atomically, receipt; and the separate list, rollback,
 * visibility and revoke operations) lives once in `destination.ts`, so a new
 * provider cannot get versioning, ownership or visibility subtly wrong, and one
 * contract test suite runs against every backend.
 *
 * Free of Node built-ins: the Worker bundles this module.
 */

import type { PublishFailureInit } from '../publish-failure.js';

/** `private`: stored, never served. `public`: served at the canonical URL. */
export const DESTINATION_VISIBILITIES = ['private', 'public'] as const;
export type DestinationVisibility = (typeof DESTINATION_VISIBILITIES)[number];

/** One stored object as a backend returns it. */
export interface BackendObject {
  body: string;
  /** Changes whenever the object's bytes change; the alias compare-and-swap token. */
  etag: string;
}

/**
 * A write precondition. `ifAbsent` creates only a new object; `ifMatch` replaces
 * only the object whose etag is still the one read. A failed precondition is a
 * value (`undefined`), never an exception, so callers can tell a lost race from
 * an outage.
 */
export type WriteCondition = { ifAbsent: true } | { ifMatch: string };

export interface BackendPutOptions {
  contentType: string;
  /** Caller-safe metadata a provider may keep beside the object. Never a secret. */
  metadata?: Readonly<Record<string, string>>;
  condition?: WriteCondition;
}

/**
 * What a provider implements. Keys are built by `destination.ts` from a
 * validated path and never come from a caller as-is; a backend still refuses a
 * key that would leave its root. A single `put` must be atomic: a reader sees
 * the old object or the new one, never a mix.
 */
export interface DestinationBackend {
  /** Short provider name for receipts, such as `r2` or `local`. */
  readonly provider: string;
  get(key: string): Promise<BackendObject | undefined>;
  /** The new etag, or `undefined` when `condition` did not hold. */
  put(key: string, body: string, options: BackendPutOptions): Promise<{ etag: string } | undefined>;
  delete(keys: readonly string[]): Promise<void>;
  /** Every key under `prefix` (a directory-like prefix ending in `/`). */
  list(prefix: string): Promise<string[]>;
  /**
   * Optional: called after an alias moved, with what the path now serves
   * publicly, or `undefined` when nothing is served there any more (private or
   * revoked). A static export keeps its stored objects outside the folder it
   * serves and copies only this public view into it, so a plain file server
   * follows the alias and never sees a private alias or version. A mirror
   * writes, overwrites or deletes only files it recorded writing; it returns
   * a refusal (STORE_MISMATCH) when it met one it did not, having changed none.
   * A failure it can name exactly is thrown as an error carrying a typed
   * `failure` (for example an unreadable record of what it wrote).
   */
  mirror?(root: string, view: PublicView | undefined): Promise<PublishFailureInit | undefined>;
  /**
   * Optional, with `mirror`: a refusal when the static mirror at `root` holds
   * files this store did not write, checked before an alias moves so the
   * operation changes nothing at all.
   */
  checkServed?(root: string): Promise<PublishFailureInit | undefined>;
  /**
   * Optional, with `mirror`: whether the mirror still records served files at
   * `root`, so a revoke can clear files an earlier, interrupted revoke left
   * behind after the alias was already gone.
   */
  hasServed?(root: string): Promise<boolean>;
}

/** What a public path serves: its current page and every kept, unexpired version. */
export interface PublicView {
  /** The page the stable URL serves. */
  current: string;
  /** Kept versions by version id, each served at its immutable version URL. */
  versions: ReadonlyArray<{ version: string; html: string }>;
}

/** How long versions live and how many superseded ones a path keeps. */
export interface RetentionPolicy {
  /** `until-revoked`: kept until revoked or pruned. `days`: each version expires. */
  mode: 'until-revoked' | 'days';
  /** Version lifetime in days when `mode` is `days`. */
  days?: number;
  /** Superseded versions kept for rollback; older ones are deleted on promotion. */
  keepVersions: number;
}

/**
 * A destination as an operator configured it. Callers name a destination; they
 * never supply a URL, bucket or credential, so a request cannot point a write
 * anywhere the operator did not allow.
 */
export interface DestinationPolicy {
  /** The name callers use, `^[a-z][a-z0-9-]{0,31}$`. */
  name: string;
  /**
   * Origin and path prefix canonical URLs start with, without a trailing slash:
   * `https://reports.example.com`, `https://render.example.com/v1/reports/daily`
   * or a `file:` URL for a local export.
   */
  baseUrl: string;
  /** Visibilities a publish may choose. `public` here is the explicit publish policy. */
  visibilities: readonly DestinationVisibility[];
  retention: RetentionPolicy;
  /**
   * A single-owner destination: only this subject writes, and URLs carry no
   * namespace segment. Without it every subject gets its own namespace.
   */
  owner?: string;
}

/** One entry of a path's version history, newest first. */
export interface VersionEntry {
  version: string;
  artifactHash: string;
  publishedAt: string;
  /** Present when the retention policy gives versions a lifetime. */
  expiresAt?: string;
  /** A Page Spec was kept beside this version (`retainSpec`). */
  spec?: boolean;
}

/** The stable alias of one logical path: which version it serves, and to whom. */
export interface AliasRecord {
  schema: 'ak-render.destination-alias/v1';
  /** The subject that owns the path; nobody else can move or revoke it. */
  owner: string;
  version: string;
  visibility: DestinationVisibility;
  updatedAt: string;
  /** Current version first, then superseded ones kept for rollback. */
  history: VersionEntry[];
}

/** What a destination publish adds to a receipt. Never a credential or a body. */
export interface DestinationReceipt {
  /** The stable URL of the logical path; it follows rollbacks and new versions. */
  canonicalUrl: string;
  /** The immutable URL of this exact version. */
  versionUrl: string;
  /** Content-derived version id: the first 16 hex digits of the page's SHA-256. */
  version: string;
  path: string;
  store: { provider: string; destination: string };
  retentionPolicy: RetentionPolicy & { expiresAt?: string };
  /** The version the alias served before this publish, when it changed. */
  previousVersion?: string;
}

/** A version summary for listing; hashes and times only, never bytes. */
export interface VersionSummary extends VersionEntry {
  current: boolean;
  versionUrl: string;
}
