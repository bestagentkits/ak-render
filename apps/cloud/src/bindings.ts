/**
 * Structural bindings the worker uses.
 *
 * These mirror the Cloudflare platform API surface this worker actually calls,
 * declared locally so the worker builds and type-checks without a platform
 * types package. They are a subset on purpose: a binding this worker does not
 * use should not be reachable from its code.
 */

export interface R2ObjectBody {
  readonly key: string;
  readonly size: number;
  /** Changes with the bytes; the token a conditional put compares. */
  readonly etag: string;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
  readonly httpMetadata?: { contentType?: string };
  readonly customMetadata?: Record<string, string>;
}

/** One page of an R2 listing. `cursor` is present only when `truncated`. */
export interface R2Listing {
  objects: { key: string; customMetadata?: Record<string, string> }[];
  truncated: boolean;
  cursor?: string;
}

/** An object's metadata without its body, as `head` returns it. */
export interface R2ObjectHead {
  readonly key: string;
  readonly size: number;
  readonly httpMetadata?: { contentType?: string };
  readonly customMetadata?: Record<string, string>;
}

export interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>;
  /** Metadata only: an existence or expiry check that does not read the body. */
  head(key: string): Promise<R2ObjectHead | null>;
  /**
   * `onlyIf` makes the write conditional; R2 answers `null` instead of writing
   * when it does not hold. `etagDoesNotMatch: '*'` creates only a new object,
   * `etagMatches` replaces only the object last read. Destinations use both.
   */
  put(
    key: string,
    value: string | ArrayBuffer,
    options?: {
      customMetadata?: Record<string, string>;
      httpMetadata?: { contentType?: string };
      onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string };
    },
  ): Promise<{ etag: string } | null>;
  /** One key, or up to 1,000 keys in one call. */
  delete(keys: string | string[]): Promise<void>;
  /** Used only by the expiry sweep. */
  list(options?: {
    prefix?: string;
    limit?: number;
    cursor?: string;
    include?: ('customMetadata' | 'httpMetadata')[];
  }): Promise<R2Listing>;
}

/** One ranged read of an object: `size` is the whole object, the body only the range. */
export interface R2RangedObject {
  readonly size: number;
  readonly body: ReadableStream<Uint8Array>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/**
 * The private bucket of the hosted live media adapter (`LIVE_MEDIA`): ranged
 * reads for seeking, a plain put, and listing and deleting one session's
 * prefix when its access ends. A separate binding from RENDER_SHARES, so a
 * share route can never reach a live upload, nor the reverse.
 */
export interface LiveMediaBucket {
  head(key: string): Promise<R2ObjectHead | null>;
  get(key: string, options: { range: { offset: number; length: number } }): Promise<R2RangedObject | null>;
  put(
    key: string,
    value: ArrayBuffer,
    options: { customMetadata?: Record<string, string>; httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
  list(options: { prefix: string; limit?: number; cursor?: string }): Promise<R2Listing>;
}

/**
 * Workers Rate Limiting binding (`ratelimits` in wrangler.jsonc). `limit`
 * counts one call against `key` and answers whether it is still within the
 * binding's limit for the current period.
 */
export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/**
 * Browser Run (Browser Rendering) binding. `quickAction` renders the given
 * HTML in a managed headless browser and answers with the file itself
 * (compatibility date 2026-03-24 or later); screenshot and PDF use it. `fetch`
 * is the endpoint `@cloudflare/puppeteer` acquires and drives a session
 * through; the publication `audit-ui` preset uses it, and answers
 * `AUDIT_UNAVAILABLE` on a binding without it.
 */
export interface BrowserRun {
  quickAction(action: 'screenshot' | 'pdf', options: Record<string, unknown>): Promise<Response>;
  fetch?(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

/**
 * Durable Objects, the subset the live-preview session object uses. One object
 * per live session owns its revision order, event buffer and open streams.
 */
export interface DurableObjectStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  /** Up to 128 keys, committed together or not at all. */
  put(entries: Record<string, unknown>): Promise<void>;
  delete(key: string | string[]): Promise<boolean | number>;
  /** When the alarm is set to ring; null when none is, and while it is being handled. */
  getAlarm(): Promise<number | null>;
  setAlarm(scheduledTime: number): Promise<void>;
}

export interface DurableObjectState {
  readonly storage: DurableObjectStorage;
  blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
}

export interface DurableObjectId {
  toString(): string;
}

export interface DurableObjectStub {
  fetch(request: Request): Promise<Response>;
}

export interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): DurableObjectStub;
}

export interface Env {
  /**
   * Origin of the canonical AgentKit entitlements endpoint, e.g.
   * `https://agentkit.best`. The worker appends `/api/agentkit/entitlements`.
   */
  ENTITLEMENTS_URL: string;
  /**
   * Canonical URL of the MCP resource OAuth tokens are issued for, e.g.
   * `https://render.agentkit.best/mcp`. Setting it enables OAuth: access tokens
   * for this audience are verified locally, protected-resource metadata is
   * served, and `/mcp` answers a request without a bearer with HTTP 401.
   */
  OAUTH_RESOURCE?: string;
  /** OAuth issuer origin. Defaults to the ENTITLEMENTS_URL origin. */
  OAUTH_ISSUER?: string;
  /** Private bucket holding shared artifacts. Never public. */
  RENDER_SHARES: R2Bucket;
  /** Per-subject limits, one binding per route class (see config.ts). */
  RATE_LIMIT_RENDER: RateLimitBinding;
  RATE_LIMIT_SHARE: RateLimitBinding;
  RATE_LIMIT_EXPORT: RateLimitBinding;
  RATE_LIMIT_VALIDATE: RateLimitBinding;
  /** Per-IP limit on the remote MCP tools that answer without a bearer. */
  RATE_LIMIT_ANON_IP: RateLimitBinding;
  /** Per-IP limit on bearer checks the principal cache could not answer. */
  RATE_LIMIT_AUTH_IP: RateLimitBinding;
  /** Per-subject limit on publication `audit-ui` runs, each a browser session. */
  RATE_LIMIT_AUDIT: RateLimitBinding;
  /** Per-subject limit on every account call by a free-tier principal. */
  RATE_LIMIT_FREE: RateLimitBinding;
  /**
   * Browser Run binding. Present only where screenshot, PDF and the
   * publication audit are deployed.
   */
  BROWSER?: BrowserRun;
  /**
   * Optional R2 bucket for durable reports, kept apart from the expiring
   * shares. A destination names it as `"bucket": "REPORTS"`.
   */
  REPORTS?: R2Bucket;
  /**
   * Publish destinations as JSON (configuration, never a secret): the only
   * targets a durable report can be written to. Unset means none. Shape and
   * rules: src/destinations.ts and the README's "Durable reports".
   */
  PUBLISH_DESTINATIONS?: string;
  /** Share retention in days. Defaults to the conservative value in config.ts. */
  SHARE_RETENTION_DAYS?: string;
  /**
   * Secret (`wrangler secret put`) that signs `artifact-export` download URLs,
   * at least 32 characters. Without it, artifact-export and the download route
   * answer `DOWNLOAD_UNAVAILABLE`.
   */
  DOWNLOAD_SIGNING_KEY?: string;
  /**
   * The domain-verification token the OpenAI plugin portal shows when the
   * remote MCP server is connected. Served verbatim at
   * `/.well-known/openai-apps-challenge`; without it that path is a 404.
   * Set it with `wrangler secret put` so a new token needs no code change.
   */
  OPENAI_APPS_CHALLENGE?: string;
  /**
   * Commit the deployed Worker was built from. The deploy workflow passes it
   * with `wrangler deploy --var`; `/v1/version` reports it so a stale deploy
   * is visible. Absent in a local or manual deploy.
   */
  BUILD_SHA?: string;
  /**
   * `1` turns on stage profiling: each compile logs one aggregated,
   * content-free `ak-render.stage-profile/v1` line keyed by a request id. Off
   * when unset. See docs/stage-profiling.md for what the Worker can measure.
   */
  AK_RENDER_PROFILE?: string;
  /**
   * Live-preview sessions, one Durable Object each (`LiveSessionObject`).
   * Without it, LIVE_OWNERS or LIVE_SIGNING_KEY, every /v1/live route answers
   * LIVE_UNAVAILABLE and no preview URL is ever handed out.
   */
  LIVE_SESSIONS?: DurableObjectNamespace;
  /**
   * Per-owner live-session counters, one Durable Object per owner
   * (`LiveOwnerObject`), enforcing `LIVE_LIMITS.sessionsPerOwner` across that
   * owner's session objects. Live stays off without it.
   */
  LIVE_OWNERS?: DurableObjectNamespace;
  /**
   * Secret (`wrangler secret put`) that signs live viewer tokens and derives
   * idempotent session ids, at least 32 characters. Separate from the
   * download key so rotating one never revokes the other.
   */
  LIVE_SIGNING_KEY?: string;
  /**
   * Opt-in hosted media for live previews (#304): a private R2 bucket of its
   * own, never RENDER_SHARES. With it (and live itself available) a writer may
   * upload the image, video and audio files the session's spec references,
   * and the preview frame reads them under its asset base. Without it the
   * hosted surface serves no files, as before. See live-media-store.ts.
   */
  LIVE_MEDIA?: LiveMediaBucket;
  /**
   * `1` turns on persistent documents (ADR 0006, experimental). Set only in
   * the staging environment; production leaves it unset, so `/v1/documents`
   * is a 404 there and `/mcp` does not list the `document` tool.
   */
  DOCUMENTS_ENABLED?: string;
  /** One `DocumentObject` per document: head, revision log, idempotency keys. */
  DOCUMENTS?: DurableObjectNamespace;
  /** One `DocumentOwnerObject` per owner: the listing index and quotas. */
  DOCUMENT_OWNERS?: DurableObjectNamespace;
  /**
   * Private R2 bucket of immutable, content-addressed spec bodies
   * (`doc/<documentId>/spec/<sha256>.json`). Its own bucket, without the
   * expiry rules of RENDER_SHARES.
   */
  DOCUMENT_BODIES?: R2Bucket;
  /**
   * AgentKit's membership lookup for Workspace documents
   * (docs/document-membership-contract.md) and, as a secret, the service token
   * it expects (32+ characters). AgentKit does not serve it yet, so no
   * deployment sets them and every Workspace operation is refused.
   */
  WORKSPACE_MEMBERSHIP_URL?: string;
  WORKSPACE_MEMBERSHIP_SECRET?: string;
}
