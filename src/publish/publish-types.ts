/**
 * The `publish()` contract: input, options, the storage port and the receipt.
 *
 * Transport-neutral and free of Node built-ins: the CLI, the local MCP server
 * and the Worker share these shapes. A transport supplies only a store (a file
 * on disk, or private object storage behind a URL).
 */

import type { Diagnostic } from '../diagnostics.js';
import type { JsonValue } from '../json.js';
import type { CompileResult, RenderOptions } from '../render/render.js';
import type { DestinationReceipt, RetentionPolicy } from './destination/destination-types.js';
import type { PublishFailure, PublishFailureInit } from './publish-failure.js';

/**
 * How much the workflow checks before it stores anything.
 *
 * - `draft`: validate and safe repair; the quick audit is skipped.
 * - `standard`: validate, safe repair, quick audit; an audit error refuses the page.
 * - `strict`: no repair (the spec must already validate); an audit warning refuses the page.
 */
export const PUBLISH_QUALITIES = ['draft', 'standard', 'strict'] as const;
export type PublishQuality = (typeof PUBLISH_QUALITIES)[number];

/**
 * `private`: only its owner's link or file. `share`: an expiring public link
 * (remote only). `public`: a durable report at a destination's stable URL,
 * allowed only where the destination's policy allows it.
 */
export const PUBLISH_VISIBILITIES = ['private', 'share', 'public'] as const;
export type PublishVisibility = (typeof PUBLISH_VISIBILITIES)[number];

/** Workflow phases in order. A receipt names the last one reached. */
export const PUBLISH_PHASES = [
  'auth',
  'input',
  'compose',
  'validate',
  'repair',
  'compile',
  'audit',
  'store',
  'verify',
] as const;
export type PublishPhase = (typeof PUBLISH_PHASES)[number];

/** `published`: verified and shared. `saved-private`: verified, private. */
export type PublishStatus = 'published' | 'saved-private' | 'failed';

/** A typed intent and its content, as `compose` takes them, or an existing Page Spec. */
export type PublishInput =
  | { intent: string; content: unknown; theme?: string }
  | { spec: unknown; theme?: string };

/** Per-phase time ceilings in milliseconds. */
export interface PublishTimeouts {
  compile: number;
  audit: number;
  /** One storage write attempt. */
  store: number;
  /** One readback attempt. */
  verify: number;
  /** The whole call. */
  total: number;
}

export const DEFAULT_PUBLISH_TIMEOUTS: Readonly<PublishTimeouts> = {
  compile: 15_000,
  audit: 5_000,
  store: 10_000,
  verify: 5_000,
  total: 45_000,
};

/** Hard cap on store-and-verify attempts, whatever a caller asks for. */
export const MAX_PUBLISH_STORE_ATTEMPTS = 3;

/** Longest idempotency key accepted. */
export const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

/** What `publish` hands its store: the verified-to-be bytes and their identity. */
export interface PublishArtifact {
  html: string;
  /** `sha256:<hex>` of the UTF-8 bytes. */
  artifactHash: string;
  specHash: string;
  /** The spec that compiled, after compose or repair. */
  spec: JsonValue;
  visibility: PublishVisibility;
  /** Same input, options and compiler: same fingerprint. */
  fingerprint: string;
  idempotencyKey?: string;
  retainSpec: boolean;
}

/** Where a store put the page. */
export interface StoredPublication {
  /** A file path (local) or an opaque storage reference (remote). */
  location: string;
  /** The public or owner URL, for a store that serves one. */
  url?: string;
  expiresAt?: string;
  shared: boolean;
  /** Where the spec was kept, when `retainSpec` asked for it. */
  specLocation?: string;
  /** The store already held these exact bytes, so nothing was written. */
  reused?: boolean;
  /** A destination publish: the stable URL, version and policy for the receipt. */
  destination?: DestinationReceipt;
}

/** A publication remembered under an idempotency key. */
export type RecalledPublication =
  | { state: 'committed'; fingerprint: string; receipt: PublishReceipt; stored: StoredPublication }
  | { state: 'pending'; fingerprint: string };

/**
 * The storage port. `put` may be called again for the same key after a failed
 * attempt; a store that keeps idempotency records reuses the same location then,
 * so a retry never leaves a second page behind.
 */
export interface PublishStore {
  /** Whether `visibility: 'share'` can be honoured here. */
  readonly shares: boolean;
  /** Whether `visibility: 'public'` can be asked for here (a destination store). */
  readonly publics?: boolean;
  /**
   * Where this store writes, when the same key could otherwise name two
   * targets (a destination and path). It joins the request fingerprint.
   */
  readonly scope?: string;
  /** Whether `idempotencyKey` is remembered across calls (`recall`/`commit`). */
  readonly remembers: boolean;
  recall?(key: string): Promise<RecalledPublication | undefined>;
  /**
   * A refusal decided before anything is written, such as a retained spec that
   * would replace a different file. It is final: `put` is not attempted.
   */
  check?(artifact: PublishArtifact): Promise<PublishFailureInit | undefined>;
  put(artifact: PublishArtifact): Promise<StoredPublication>;
  /** The stored page read back, or undefined when it is gone. */
  read(stored: StoredPublication): Promise<string | undefined>;
  /** Record a verified publication under its key, so a replay returns it. */
  commit?(
    artifact: PublishArtifact,
    stored: StoredPublication,
    receipt: PublishReceipt,
  ): Promise<void>;
}

export interface PublishOptions {
  store: PublishStore;
  /** Default `standard`. */
  quality?: PublishQuality;
  /** Default `private`. */
  visibility?: PublishVisibility;
  idempotencyKey?: string;
  /** Keep the final spec beside the page, so the source is never lost. */
  retainSpec?: boolean;
  timeouts?: Partial<PublishTimeouts>;
  /** Store-and-verify attempts, 1 to MAX_PUBLISH_STORE_ATTEMPTS. Default 2. */
  storeAttempts?: number;
  render?: Pick<
    RenderOptions,
    'themeCatalog' | 'modelResolver' | 'pointCloudResolver' | 'localAssetCheck' | 'diagramAdapter'
  >;
  /** A transport budget on the compiled page, such as a hosted output limit. */
  checkCompiled?: (result: CompileResult) => PublishFailureInit | undefined;
  /** Milliseconds since an epoch; tests pass a fake. */
  clock?: () => number;
  /**
   * Wall-clock time for receipt timestamps (`verifiedAt`). Defaults to the
   * system clock; a transport passes its request time so stored records and
   * the receipt agree. Phase ceilings always use `clock`.
   */
  now?: () => Date;
  /** The deployed commit, when the transport knows it. */
  buildSha?: string | null;
}

/** The quick audit, summarized: counts and the first few findings, never the page. */
export interface PublishAuditSummary {
  preset: 'quick' | 'skipped';
  /** The severity that refuses the page, or `none`. */
  gate: 'error' | 'warning' | 'none';
  counts: { error: number; warning: number; info: number };
  findings: { rule: string; severity: string; path: string }[];
}

export interface PublishReceipt {
  ok: boolean;
  status: PublishStatus;
  /** The last phase reached; for a failure, the one that failed. */
  phase: PublishPhase;
  quality: PublishQuality;
  visibility: PublishVisibility;
  failure?: PublishFailure;
  title?: string;
  theme?: string;
  specHash?: string;
  /** `sha256:<hex>` of the stored bytes, confirmed by reading them back. */
  artifactHash?: string;
  bytes?: number;
  /** Local: the file written. */
  out?: string;
  /** Remote: the confirmed URL, its expiry and whether it is a public share. */
  artifactUrl?: string;
  expiresAt?: string;
  shared: boolean;
  /** Where the spec was kept, when `retainSpec` asked for it. */
  spec?: string;
  /** Destination publish: the stable URL that follows new versions and rollbacks. */
  canonicalUrl?: string;
  /** Destination publish: the immutable URL of this version. */
  versionUrl?: string;
  /** Destination publish: the content-derived version id. */
  version?: string;
  /** Destination publish: the logical path. */
  path?: string;
  /** Destination publish: the provider and the configured destination name. */
  store?: { provider: string; destination: string };
  /** Destination publish: when the stored bytes were read back and matched. */
  verifiedAt?: string;
  /** Destination publish: how long versions live and how many are kept. */
  retentionPolicy?: RetentionPolicy & { expiresAt?: string };
  /** Destination publish: the version the path served before, when it changed. */
  previousVersion?: string;
  idempotencyKey?: string;
  /** An earlier call under the same key published this; nothing new was stored. */
  replayed?: boolean;
  repairs?: { count: number; rules: string[] };
  auditSummary?: PublishAuditSummary;
  /** Errors and warnings, capped; a failure's carry their suggested fixes. */
  diagnostics: Diagnostic[];
  attempts: { store: number };
  build: { name: string; version: string; buildSha?: string | null };
}
