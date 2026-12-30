# Cloud renderer (opt-in)

A Cloudflare Worker that compiles Page Specs with **the same
`@bestagentkits/render` code** the local CLI uses. It is opt-in: local mode never
contacts it, and the compiler has no knowledge of it. Nothing here is required
to produce an artifact.

The reason to deploy it is what a local compile cannot do: serve agents that
cannot install Node (remote MCP), host a page behind a URL, hand someone an
expiring link, produce a PNG, and produce a PDF.

Production endpoint: **`https://render.agentkit.best`** (`/mcp` and `/v1/*`).
The `workers.dev` URL stays enabled as a fallback and is not documented for
callers.

## Remote MCP

`POST /mcp` speaks MCP over Streamable HTTP: the legacy revisions 2024-11-05
through 2025-11-25, and the stateless 2026-07-28 revision. It is the package's own MCP server: the tool names,
descriptions and input schemas come from `src/mcp/mcp-tool-definitions.ts`, the
protocol routing from `src/mcp/mcp-json-rpc-dispatch.ts`, and the HTTP framing
from `src/mcp/mcp-http-transport.ts`, which uses only the Fetch API. This Worker
adds authorization, rate limits and storage in
[`src/remote-mcp-endpoint.ts`](./src/remote-mcp-endpoint.ts).

| Tool | Bearer | Scope | Rate limit | Notes |
| --- | --- | --- | --- | --- |
| `catalog` | no | — | `anon-ip` | Static compiler data. |
| `describe` | no | — | `anon-ip` | Static compiler data. |
| `themes` | no | — | `anon-ip` | Built-in presets only. |
| `search-catalog` | no | — | `anon-ip` | Ranks blocks by intent; static data. |
| `search-icons`, `describe-icon`, `icon-packs` | no | — | `anon-ip` | Search and inspect the bundled icons and packs. |
| `recipes` | no | — | `anon-ip` | Lists the page recipes; static data. |
| `recipe` | no | — | `anon-ip` | One starter spec as YAML; static data. |
| `motions` | no | — | `anon-ip` | Motion recipe list, search or descriptor; static data. |
| `validate` | yes | `render` | `validate` | Parses an arbitrary spec. |
| `repair` | yes | `render` | `render` | Parses an arbitrary spec; at most 200 revalidations. |
| `patch` | yes | `render` | `validate` | Parses and patches an arbitrary spec; stores nothing. |
| `audit-motion` | yes | `render` | `validate` | Parses an arbitrary spec or page. |
| `audit-ui` | yes | `render` | `validate` (quick), `audit` (publication) | Parses an arbitrary spec or page. `rubric` adds the editorial rubric (its structural rules on `quick`, its measured rules too on `publication`). `publication` runs in a Browser Run session ([below](#publication-audit-on-browser-run)). |
| `compose` with `dryRun: true` | yes | `render` | `validate` | Expands an intent into a spec; stores nothing. |
| `compose` | yes | `render` | `render` | Expands an intent, then stores it exactly like `render`. |
| `render` | yes | `render` | `render` | Stores a one-hour artifact. |
| `render` or `compose` with `share: true` | yes | `render` + `share` | `share` | Stores a share for the retention period. |
| `publish` | yes | `render` | `render` | Compose or validate, safe repair, compile, quick audit, store a one-hour artifact, read it back; returns a receipt. |
| `publish` with `visibility: share` | yes | `render` + `share` | `share` | The same, storing a share for the retention period. |
| `artifact-export` | yes | `render` | `export` (png, pdf) or `validate` | Remote only. Signed download URLs for a page you own. |
| `publish` with `destination` and `path` | yes | `render`, plus `share` for public reports | `render` (private), `share` (public) | Write a versioned [report](#durable-reports). |
| `destination` | yes | `render`, plus `share` for changes | `validate` (reads), `share` (changes) | List destinations and versions, roll back, set visibility or revoke. |
| `document` (**experimental**) | yes | `render`, a user account | `validate` (reads), `render` (writes) | Create, list, get, patch at `baseRevision`, compare, restore, undo, export or import. Writes append immutable revisions. Each action checks the caller's role. See [docs/documents.md](../../docs/documents.md). |

Every tool in `tools/list` states `readOnlyHint`, `destructiveHint` and
`openWorldHint` as booleans. Remote `render`, `compose` and `publish` can publish
a page behind a URL. `destination` can change what that URL serves or revoke it.
`artifact-export` stores an export of the caller's own page for reuse, and
`document` writes private revisions. Access management stays on REST.
Locally, `render`, `compose`, `publish` and `patch` with `file` overwrite a file, so they
are the destructive ones there.

`catalog`, `describe`, `themes`, `search-catalog`, `search-icons`, `describe-icon`,
`icon-packs`, `recipes`, `recipe` and `motions` only read static data. Clients
can call them without a bearer to discover the server before setting up a
token. Each call counts per client IP (`anon-ip`), including each item of a
batch. `validate`, `repair`, `patch`, `audit-motion` and `audit-ui` parse untrusted input, so they are authenticated.
`validate`, `patch`, `audit-motion` and quick `audit-ui` share the `validate` limit; `repair` may revalidate many times
per call, so it counts against the stricter `render` limit. A publication
`audit-ui` holds a browser session for several seconds, so it counts against its
own `audit` limit and nothing else.

### Publication audit on Browser Run

`audit-ui` with `preset: "publication"` runs the same audit core as the local
CLI ([`docs/audit-ui.md`](../../docs/audit-ui.md)): the same nine checks, the
same default `timeoutMs` budget (60 000) and the same findings. Only the
browser and the budget ceiling differ. The Worker drives one Browser Run session
per call through `@cloudflare/puppeteer`
([`src/browser-rendering-audit.ts`](./src/browser-rendering-audit.ts)), adapted
to the shape the core drives; Playwright is not in the Worker bundle (a unit
test bundles the Worker and checks).

- **Network.** Every request the page makes goes through request interception:
  the inline page is served, every other request is aborted and reported as
  `audit/network-request`. There is no `baseDir`, so a relative asset is a 404
  (`ui/broken-image`), never a file read; assets come only from the page
  itself. The session is acquired with guardrails that deny all outbound
  traffic (`allowedDomains: []`), standing in for the offline Chromium flags a
  hosted browser cannot take, so resource hints cannot reach the network either.
- **Scripts.** As locally: a spec is compiled by the audit, so only the
  compiled runtime runs; HTML runs with JavaScript off.
- **Evidence.** No screenshots: `evidenceRef` never appears. Use the local CLI
  with `--evidence-dir` for them.
- **Budget.** `timeoutMs` is at most 60 000 here (300 000 locally); a larger
  value is refused as `INVALID_ARGUMENT` before any quota is spent. An open
  Browser Run session counts against the whole account's concurrent-browser
  limit, shared with PNG and PDF export, so one subject at the `audit` rate
  can hold at most about 6 sessions at once instead of 30. Run longer audits
  with the local CLI.
- **Quota.** `audit`, 6 per minute per subject, separate from `validate`. A
  refusal is `RATE_LIMITED`; a missing or faulting limiter is
  `RATE_LIMITER_UNAVAILABLE`, never your quota.
- **Failures.** A deployment without the binding (or with one that has no
  session endpoint) answers `AUDIT_UNAVAILABLE` before anything is counted, with
  a remediation naming `ak-render audit-ui <spec> --preset publication`.
  When Browser Run does not start a session (for example the account's browser
  limit), the answer is `AUDIT_FAILED` (retry once) rather than the local
  `audit/browser-unavailable` finding, whose fix is to install Playwright.

Parity: `tests/browser/ui-audit-remote.spec.ts` runs the Worker's `audit-ui`
tool over a Browser Run binding stand-in backed by a local Chromium, and the
local path (`launchPlaywrightChromium`, as the CLI uses it) on the same binary;
on `fixtures/pages/plan.yaml` and on a page with findings the two reports are
equal apart from `evidenceRef`. The live Browser Run session itself (its
Chromium build, fonts and guardrails) is verified only after a deploy.

`render` compiles through `renderArtifact`, the exact path `POST /v1/render`
uses, so the stored bytes are identical to what the REST route returns for the
same spec, theme and compiler version (asserted in
`tests/unit/cloud-remote-mcp.test.ts`). It returns a compact summary, never the
HTML:

```json
{
  "bytes": 106964, "hash": "…", "title": "…", "theme": "editorial",
  "features": ["theme"], "nodes": 2, "warnings": [],
  "artifactUrl": "https://render.agentkit.best/v1/artifact/<uuid>",
  "expiresAt": "…", "shared": false, "version": "0.9.0"
}
```

`retainSpec: true` on `render` (shared or not) also keeps the spec source,
under the page's owner and expiry, and the summary adds `"specRetained": true`.
Without it no spec is stored.

## Durable reports

A preview link expires (one hour, or 30 days for a share). A **destination** is
a durable, versioned store with a stable URL per logical path, for reports
people keep linking to. The contract, providers and an operator walkthrough
for custom-domain URLs and retention costs are in
[docs/publish-destinations.md](../../docs/publish-destinations.md).

Production and staging each offer one destination, `reports`. Use
`destination: "reports"` with a path. Reports default to private. Public
access requires explicit `visibility: "public"` and the `share` grant.
Each path keeps its current version and up to ten previous versions.

- **Configuration.** `PUBLISH_DESTINATIONS` (a JSON var, never a secret) lists
  the only destinations that exist; unset means none, and a malformed value
  enables none. Each names an allowlisted R2 binding (`REPORTS`, or
  `RENDER_SHARES`), an optional https `baseUrl`, the `visibilities` it allows
  (default `["private"]`; listing `"public"` is the explicit publish policy),
  `keepVersions` (default 10), optional `retentionDays` and optional `owner`
  (single-owner destination). Parsing and the R2 backend live in
  [`src/destinations.ts`](./src/destinations.ts).
- **Publishing.** Remote `publish` with `destination` and `path` (for example
  `ai/2026-10-19`) stores an immutable version (named by its SHA-256) under
  `report/<destination>/`, reads it back, moves the path's alias with an R2
  conditional write and reads that back. The receipt adds `canonicalUrl`,
  `versionUrl`, `version`, `path`, `store`, `verifiedAt` and
  `retentionPolicy`. `visibility: public` needs the share grant and counts
  against `share`; private counts against `render`.
- **Managing.** The remote-only `destination` tool: `list` (the destinations
  this caller may use), `versions`, `rollback` (default the previous version),
  `visibility` and `revoke` (a path, or one superseded version). Reads need the
  render grant and count against `validate`; `rollback`, `visibility` and
  `revoke` need the share grant and count against `share`.
- **Serving.** `GET <baseUrl>/<path>/` (or `/v1/reports/<destination>/<namespace>/<path>/`
  without a `baseUrl`) serves the current version, and `…/_v/<version>.html` a
  kept version, both sandboxed like a share. Only a public alias resolves;
  private, revoked, unknown and other tenants' paths are a `404` alike, and a
  version past its `retentionDays` is a `410`. Each subject has its own
  namespace segment (a hash, never the subject), except on a single-owner
  destination.
- **Lifetimes.** Report objects carry no `expiresAt`: the hourly sweep and the
  share lifecycle rules never touch `report/`, so a report outlives every
  preview TTL, and preview and share TTLs are unchanged. Versions leave by
  revoke, by `keepVersions` pruning, or, with `retentionDays`, by an operator
  lifecycle rule.

## Artifact export

`artifact-export` turns a page the caller rendered into download URLs, so an
agent can hand over or keep the HTML, a PNG, a PDF or the spec without any of
those bytes entering its context. It exists only on the remote server: a local
`render` already wrote the file.

```json
{ "artifact": "https://render.agentkit.best/v1/artifact/<uuid>", "formats": ["html", "spec", "pdf"] }
```

`artifact` is the `artifactUrl` render returned (an artifact or a share), or
the bare id of an artifact. `formats` defaults to `["html"]`. The reply:

```json
{
  "kind": "artifact", "id": "<uuid>", "expiresAt": "…", "urlsExpireAt": "…",
  "downloads": { "html": "https://render.agentkit.best/v1/download/artifact/<uuid>/html?exp=…&sig=…" },
  "themeOverride": "editorial"
}
```

- **Owner only.** The page must belong to the bearer's subject. Someone else's
  page answers `NOT_FOUND`, exactly like a missing one.
- **Signed URLs.** Each URL names one object and format and carries an expiry
  and an HMAC-SHA256 signature keyed by the `DOWNLOAD_SIGNING_KEY` secret. It
  lasts one hour and never past the page's own expiry; export again for a fresh
  one. `GET /v1/download/…` needs no bearer, checks the signature before any
  storage read (`403 INVALID_SIGNATURE`), then the link expiry
  (`410 LINK_EXPIRED`), then the page itself, so a revoked share or an expired
  artifact stops downloading at once. Every download is
  `content-disposition: attachment`, `private, no-store`, with the stored-page
  sandbox CSP.
- **PNG and PDF** are made once through Browser Run (the same Quick Action and
  options as `POST /v1/screenshot` and `/v1/pdf`), stored beside the page with
  its owner and expiry, and reused by later exports.
- **Spec** needs a page rendered with `retainSpec: true`, otherwise
  `SPEC_NOT_RETAINED`. YAML or JSON text comes back byte for byte; a spec sent as
  an object comes back as indented JSON, which compiles the same. A `theme`
  argument is not part of the spec, so the reply names it as `themeOverride`
  (a preset name) for a local `--theme`. The local file stays
  canonical; the retained copy is a convenience that expires with the page.
- **Cost.** A call that asks for `png` or `pdf` counts against `export`, like
  `POST /v1/screenshot`, even when the file is reused; any other call counts
  against `validate`. The call is counted after authorization and before any
  storage read, so a refused call still pays. Ownership, expiry and existence
  come from object metadata; the page body is read only to make a PNG or PDF,
  or for an `html` download. Two concurrent first exports of one page may both
  run Browser Run; the stored file is the same either way. Without a Browser
  Run binding a PNG or PDF answers `EXPORT_UNAVAILABLE`; without a signing key
  (or one shorter than 32 characters) every call answers `DOWNLOAD_UNAVAILABLE`
  and the download route `501`.

Transport behaviour:

- One JSON response per POST (no SSE stream); a notification or response
  answers `202` with no body.
- A JSON-RPC batch is answered member by member, and only under a revision
  that has batches: `MCP-Protocol-Version` `2025-03-26` (the default when the
  header is absent) or `2024-11-05`. Under `2025-06-18` and later, which
  removed batching, a batch answers `400`. A batch carries at most 16 members
  and never `initialize`; otherwise it answers `400` before any member runs.
- Stateless: no `Mcp-Session-Id` is issued. `GET` and `DELETE` answer `405`.
- An unsupported `MCP-Protocol-Version` header answers `400` with JSON-RPC
  `-32022` and `data: { supported, requested }`, so a client can pick a mutual
  revision. An unknown revision in a request's `_meta` answers the same once
  the request is authorized; with a modern header it is a header mismatch.
- Both protocol eras are served from one endpoint. `initialize` selects the
  legacy era and negotiates a revision up to 2025-11-25. A request whose
  `_meta` carries `io.modelcontextprotocol/protocolVersion: 2026-07-28` is
  handled statelessly: `server/discover` answers the supported versions,
  capabilities and instructions; every result carries `resultType: "complete"`
  and the server info in `_meta`; `tools/list` adds `ttlMs` and `cacheScope`.
  Such a request must carry `io.modelcontextprotocol/clientCapabilities`
  (otherwise `-32602`), and its `_meta` revision plus its `MCP-Protocol-Version`, `Mcp-Method` and
  `Mcp-Name` headers (Base64 `=?base64?…?=` values accepted) must match the
  body, or it answers `400` with `-32020`. `initialize`, `ping` and
  `logging/setLevel` were removed in that revision and answer `404` with
  `-32601` there; `server/discover` under a legacy revision is likewise
  `-32601`.
- Under 2026-07-28 the endpoint also declares the Skills extension
  (`io.modelcontextprotocol/skills`) and `resources`, and serves the canonical
  `ak-render` skill as `skill://ak-render/SKILL.md` through `skills/list`,
  `skills/get`, `resources/list` and `resources/read` (the `Mcp-Name` header
  mirrors the `uri`). They read static data, so no rate limit applies; see
  [docs/mcp-skills.md](../../docs/mcp-skills.md).
- A browser `Origin` other than the endpoint's own answers `403`; requests
  without `Origin` (non-browser clients) are unaffected.
- The body ceiling is the REST request budget (1 MiB), answered with `413`.
- A request that **presents** a bearer is authenticated before any message
  runs. If the entitlements endpoint rejects it (or the `Authorization` header
  is not a bearer), the request answers HTTP `401` with
  `WWW-Authenticate: Bearer realm="ak-render", error="invalid_token"` and a
  JSON-RPC error body, whatever the method, so a client knows its credential is
  wrong instead of reading a tool error.
- A request **without** a bearer is answered HTTP `401` where OAuth is enabled
  (`OAUTH_RESOURCE` is set, as on `render.agentkit.best`). The challenge names
  the protected-resource metadata, which is how an MCP client discovers where
  to sign in. A deployment without OAuth serves it instead, because the client
  has no other way to get a token: discovery is anonymous, and a call it cannot
  make (`validate`, `render`) is a tool result with `isError: true` and code
  `UNAUTHENTICATED`.
- Every other refusal (inactive account, missing scope, rate limit, spec error,
  budget, storage) is a tool error whose JSON body is the same failure envelope
  the REST route returns (see [Failures](#failures)).
- A fault that is not the caller's is named by its stage (`STORAGE_UNAVAILABLE`,
  `RATE_LIMITER_UNAVAILABLE`) or, when no stage claims it, `INTERNAL_ERROR`;
  no internal message leaves the worker.

Client configuration. Pick one:

- **OAuth.** Add only the URL. The client reads the `401` challenge, finds the
  AgentKit authorization server through the metadata, opens a browser to sign
  in, and refreshes on its own. Access tokens last an hour, and the grant
  slides: each refresh extends it to 365 days, so a client in regular use never
  signs in again. Revoke it under **Account → Connected apps** on agentkit.best.

  ```json
  { "mcpServers": { "ak-render": { "type": "http", "url": "https://render.agentkit.best/mcp" } } }
  ```

- **API key.** Send a personal AgentKit API key (`ck_live_…`, from the
  agentkit.best account page) as a static bearer. It works until you revoke it
  or until the expiry you set when you created it. Use this for CI and for
  clients without OAuth.

  ```json
  {
    "mcpServers": {
      "ak-render": {
        "type": "http",
        "url": "https://render.agentkit.best/mcp",
        "headers": { "Authorization": "Bearer ${AGENTKIT_TOKEN}" }
      }
    }
  }
  ```

## REST routes

| Route | Scope | Stores anything? |
| --- | --- | --- |
| `POST /v1/render` | `render` | No. The HTML is returned and discarded. |
| `POST /v1/share` | `share` | Yes: one artifact, in private R2, until it expires. |
| `POST /v1/screenshot` | `render` | No. Returns a PNG through Browser Run. |
| `POST /v1/pdf` | `render` | No. Returns a PDF through Browser Run. |
| `GET /v1/share/:id` | none | Serves one valid, unexpired share. |
| `DELETE /v1/share/:id` | `share` | Deletes a share the caller owns. |
| `GET /v1/artifact/:id` | none | Serves one unexpired artifact a remote MCP `render` stored. |
| `GET /v1/download/:kind/:id/:format` | signed URL | Serves one download `artifact-export` minted. |
| `GET /v1/reports/:destination/…` (or a destination's `baseUrl`) | none | Serves a public durable report (see [Durable reports](#durable-reports)). |
| `GET /v1/version` | none | No. The deployed build, package version, MCP revisions, remote tool names and `toolManifestHash`. |
| `GET /v1/capabilities` | none | No. The remote tool contract that hash covers (see [Release readiness](#release-readiness)). |
| `POST /v1/live` and `/v1/live/:id/*` | `render` (writer) or a per-session viewer token | One live-preview session per Durable Object; the final page as a private one-hour artifact. Off unless `LIVE_SESSIONS`, `LIVE_OWNERS` and `LIVE_SIGNING_KEY` are set. See [docs/live-preview.md](../../docs/live-preview.md#hosted-surface). |
| `PUT /v1/live/:id/media/<path>`, `GET /v1/live/:id/m/<assetKey>/<path>` | `render`, session owner (upload); the per-session asset key (read) | Opt-in hosted media: only with the `LIVE_MEDIA` R2 binding. Private per-session objects, deleted when viewer access ends. See [docs/live-preview.md](../../docs/live-preview.md#hosted-media). |
| `POST /v1/live/:id/jobs`, `GET /v1/live/:id/jobs[/<jobId>]`, `POST /v1/live/:id/jobs/<jobId>/cancel` | `render`, session owner | Opt-in hosted media jobs (`probe`, `thumbnail`, `transcode`), only with `LIVE_MEDIA`: per-kind byte, duration, step, wall and CPU budgets, per-session and per-owner concurrency, cancellation, typed failures, `media.status` stages. This Worker runs no encoder, so thumbnail and transcode answer a typed `unsupported` failure unless a media adapter is plugged in. See [docs/live-preview.md](../../docs/live-preview.md#hosted-media-jobs). |
| `GET`/`PUT /v1/live/preferences` | `render` | Yes: the caller's two saved live opt-outs, in private R2 under a digest of the subject. |
| `/v1/documents` and `/v1/documents/:id/*` (**experimental**) | `render`, a user account and a role on the document (`share` to manage access) | Persistent pages, decks and [Canvas designs](../../docs/canvas-cloud.md) with immutable revisions, Personal or Workspace ownership and role-based access. Canvas requires an interactive user with a personal API key. See [docs/documents.md](../../docs/documents.md). |

```bash
curl -sS https://render.agentkit.best/v1/render \
  -H "authorization: Bearer $AGENTKIT_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"spec":{"version":1,"meta":{"title":"Hello"},"blocks":[{"type":"hero","title":"Hello"}]}}'
```

`content-type: application/yaml` (or `text/plain`) sends a YAML Page Spec
instead. The compiler owns the parse boundary, so the worker does not carry a
second parser.

## Authentication and scopes

The worker accepts three kinds of bearer:

| Bearer | Checked by | Lifetime |
| --- | --- | --- |
| Personal API key, `ck_live_…` | entitlements endpoint (below) | until revoked or its own expiry |
| CLI session token, `ak_cli_…` | entitlements endpoint | 15 minutes |
| OAuth access token, an `at+jwt` for `OAUTH_RESOURCE` | locally, against the issuer's JWKS | 1 hour; refresh grant slides to 365 days |

**OAuth.** OAuth is on when `OAUTH_RESOURCE` is set. The worker then serves
RFC 9728 metadata at `/.well-known/oauth-protected-resource` and
`/.well-known/oauth-protected-resource/mcp`, naming `OAUTH_ISSUER` (default:
the `ENTITLEMENTS_URL` origin) as the authorization server, and adds
`resource_metadata` and `scope` to every `401` challenge. An access token is
verified in [`src/oauth-access-token.ts`](./src/oauth-access-token.ts):

- the signature is ES256, with a key from `{OAUTH_ISSUER}/.well-known/jwks.json`;
- `typ` is `at+jwt`, `iss` is the issuer, `aud` is the resource, and the
  lifetime is at most an hour;
- a delegated token (`act`) is refused.

Keys are cached for 10 minutes and refetched at most once a minute, with
concurrent requests sharing one fetch. While the issuer is unreachable a cached
key keeps verifying for another hour; with no usable key the worker fails
closed (`502 JWKS_UNREACHABLE`). Scope
`ak-render:render` grants `render` and `ak-render:share` grants `share`. The
subject is `sub`, the AgentKit user id the entitlements endpoint also reports,
so a share keeps the same owner whichever credential made it. The issuer
grants this resource to any AgentKit account and lists the account's kits in
the `ak_kits` claim, re-read on every refresh. An empty list is the **free
tier**: `render` only (never `share`, even if the token carries the scope; the
`SHARE_SCOPE_MISSING` refusal then says a kit is needed rather than a new
grant), and
every account call also counts against `RATE_LIMIT_FREE` (10 a minute per
subject, `429 RATE_LIMITED`). A kit holder keeps both scopes and no extra
limit; a token without the claim predates it and is treated as a kit holder's.
A claim that is not a list is rejected. A revoked grant stops working when its
last access token expires, within an hour. API keys still need a kit.

Every other bearer is checked against the canonical AgentKit entitlements endpoint,
`GET https://agentkit.best/api/agentkit/entitlements` (`ENTITLEMENTS_URL` is
the origin; the path is fixed in [`src/auth.ts`](./src/auth.ts)). **No signing
secret, no database credential, and no auth logic is copied into this worker.**

| Upstream answer | Worker answer |
| --- | --- |
| `200`, `status: "active"`, subject and entitlements present | principal with scopes (below) |
| `200`, any other `status` | `403 ENTITLEMENT_INACTIVE` |
| `401` or `403` (e.g. `{"status":"inactive","code":"not_authenticated"}`) | `401 UNAUTHENTICATED` |
| any other status, a redirect, or a timeout (5 s) | `502 ENTITLEMENTS_ERROR` / `ENTITLEMENTS_UNREACHABLE` |
| a body without status, subject or a well-formed `entitlements` object | `502 ENTITLEMENTS_MALFORMED` |

The subject is `userId` (or `license:<licenseId>` when no user id is present);
shares are owned by it.

**Scope mapping.** One active AgentKit entitlement, the app
(`entitlements.agentkitApp`) or any kit (`entitlements.kits.<id>: true`), grants
both `render` and `share`, because the endpoint has no narrower grant to read
today. The two scopes are still derived by separate functions and every route
and tool checks the scope it needs, so a future render-only grant changes one
function in `auth.ts` and a render-only token then cannot publish. An active
account with no active kit and no app grant gets no scope (`403 FORBIDDEN`).

## Budgets and limits

| Budget | Value | Why |
| --- | --- | --- |
| Request body | 1 MiB | Well below the platform request ceiling. REST and MCP. |
| Output artifact | 2 MiB | A page larger than this is not a page. |
| Nodes | 2,000 | Under the compiler's own bound. |
| `render` | 60/min per subject | REST render and MCP render share the counter. |
| `share` | 20/min per subject | REST share and MCP `share: true` share the counter. |
| `export` | 10/min per subject | Screenshot and PDF are the expensive path, REST or `artifact-export`. |
| `validate` | 120/min per subject | MCP only; also `artifact-export` without png or pdf. |
| `anon-ip` | 120/min per client IP | MCP `catalog`, `search-catalog`, `describe`, `recipes`, `recipe`, `themes`. |
| `auth-ip` | 30/min per client IP | Bearer checks the principal cache cannot answer. |
| `audit` | 6/min per subject | MCP `audit-ui` with the publication preset: one browser session per call. |
| MCP batch | 16 members | Only under revisions with batching. |
| MCP render artifact | 1 hour | Long enough to open the page; a durable link is a share. |
| Download URL | 1 hour, never past the page | Export again for a fresh one. |
| Share retention | 30 days default, 365 max | A share is a link, not an archive. |

**One class per call.** Every call counts against exactly one class, the one
matching what it stores or costs, and only after authorization passed, so a
refused call consumes nothing. A share counts against `share` only, on REST
(`POST /v1/share`) and MCP (`render` with `share: true`) alike; it does not also
consume `render`.

Rate limiting uses the Workers Rate Limiting binding, one binding per class
(`ratelimits` in `wrangler.jsonc`; `RATE_LIMITS` in
[`src/config.ts`](./src/config.ts) mirrors it and a unit test keeps the two
equal). Counters are per Cloudflare location and eventually consistent. That is
deliberate: the rate limit is a cost guard, and the budgets above are the hard
limit. If the limiter itself fails (a missing binding, a thrown call), the call
is still refused, but as `503 RATE_LIMITER_UNAVAILABLE`, never as
`RATE_LIMITED`: the caller's quota is not the problem.

The client IP is `CF-Connecting-IP`. Per-IP classes guard only the paths that
run before a bearer is known; everything a bearer unlocks counts per subject.

## Failures

Every refused REST call and every remote MCP tool error carries one JSON
envelope ([`src/failure.ts`](./src/failure.ts)):

```json
{
  "code": "BUDGET_EXCEEDED",
  "message": "the request body exceeds the request-bytes budget",
  "details": [{ "budget": "request-bytes", "limit": 1048576, "actual": 1048592 }],
  "failure": "REQUEST_TOO_LARGE",
  "phase": "request",
  "retryable": false,
  "requestId": "6f0c…",
  "remediation": "Send a smaller request: the body is over the 1 MiB budget.",
  "buildSha": "e591c12"
}
```

`code` is the specific code and keeps its earlier value wherever one existed;
`failure` is the stable class to branch on. `retryAfterMs` appears only when the
wait is known (an upper bound: the limiter's 60 s period), and REST adds a
matching `Retry-After` header. REST also sends `x-request-id`. Compiler errors
keep `details` (REST) or `path` and `diagnostics` (MCP) as before. A successful
response is unchanged, and a failed render or share never carries
`artifactUrl`, `url`, `expiresAt` or `shared: true`; a share is never
downgraded to a one-hour artifact.

| `failure` | HTTP | `code` values | Phase | Retry |
| --- | --- | --- | --- | --- |
| `UNAUTHENTICATED` | 401 | `UNAUTHENTICATED` | auth | no: send a valid bearer |
| `FORBIDDEN` | 403 | `FORBIDDEN`, `ENTITLEMENT_INACTIVE` | auth | no |
| `SHARE_SCOPE_MISSING` | 403 | `FORBIDDEN` | auth | no: re-authorize with `ak-render:share`, or render without share; a free-tier account is told instead that sharing needs an AgentKit kit, since a new grant cannot add it |
| `AUTH_UNAVAILABLE` | 502 | `ENTITLEMENTS_UNREACHABLE`, `ENTITLEMENTS_ERROR`, `ENTITLEMENTS_MALFORMED`, `JWKS_UNREACHABLE` | auth | yes, shortly |
| `RATE_LIMITED` | 429 | `RATE_LIMITED` | rate-limit | yes, after `retryAfterMs` (60000), once |
| `RATE_LIMITER_UNAVAILABLE` | 503 | `RATE_LIMITER_UNAVAILABLE` | rate-limit | thrown call: yes, later; missing binding: no (`retryable: false`, and its remediation names a configuration fault instead of a retry) |
| `BAD_REQUEST` | 400 | `INVALID_BODY`, `INVALID_ARGUMENT` | request | no: fix the argument |
| `REQUEST_TOO_LARGE` | 413 | `BUDGET_EXCEEDED` (`request-bytes`) | request | no |
| `SPEC_INVALID` | 400/422 | `MISSING_SPEC`, `SPEC_*`, `POLICY_VIOLATION`, `RENDER_FAILED` | compile | no: fix the reported path |
| `CONTRACT_MISMATCH` | 422 | a `SPEC_*` code at `$.version` for an integer version above the deployed compiler's | compile | no: the spec targets a newer contract; compare `GET /v1/version`. A malformed version (`"abc"`, `-1`, `1.5`) is `SPEC_INVALID` |
| `OUTPUT_TOO_LARGE` | 413 | `BUDGET_EXCEEDED` (`output-bytes`, `nodes`) | budget | no: reduce the page |
| `STORAGE_UNAVAILABLE` | 503 | `STORAGE_UNAVAILABLE` | storage | yes, shortly |
| `EXPORT_UNAVAILABLE` | 501 | `EXPORT_UNAVAILABLE`, `DOWNLOAD_UNAVAILABLE`, `SPEC_NOT_RETAINED`, `AUDIT_UNAVAILABLE` | export | no; `AUDIT_UNAVAILABLE` names the local CLI |
| `EXPORT_FAILED` | 502 | `EXPORT_FAILED`, `AUDIT_FAILED` | export | yes, once |
| `NOT_FOUND` / `EXPIRED` | 404 / 410 | same | lookup | no: render again |
| `AUDIT_FAILED` | 422 | `AUDIT_FAILED` | audit | no: fix the findings or lower `quality` (`publish` only) |
| `VERIFY_FAILED` | 503 | `VERIFY_FAILED` | verify | yes, once, with the same `idempotencyKey` (`publish` only) |
| `TIMEOUT` | 504 | `TIMEOUT` | budget | storage or readback: yes, once; compile or audit: no (`publish` only) |
| `IDEMPOTENCY_CONFLICT` | 409 | `IDEMPOTENCY_CONFLICT` | request | no: use a new key (`publish` only) |
| `DESTINATION_UNAVAILABLE` | 404 | `DESTINATION_UNAVAILABLE` | request | no: name a configured destination (`destination` `list`); `visibility: public` needs one |
| `DESTINATION_FORBIDDEN` | 403 | `DESTINATION_FORBIDDEN` | request | no: the policy refuses `public` or this caller, or another owner holds the path |
| `PROMOTION_FAILED` | 503 | `PROMOTION_FAILED` | storage | yes, once, with the same `idempotencyKey`; the URL still serves the earlier version |
| `INTERNAL_ERROR` | 500 | `INTERNAL_ERROR` | internal | yes, once; quote the requestId |

`publish` answers a failed receipt (`ok: false`, `status: "failed"`, the
workflow `phase` it stopped at) whose `failure` field is this envelope; it
never carries `artifactUrl`, `expiresAt` or `shared: true` unless the stored
page was read back and its SHA-256 matched. Its idempotency record sits beside
the page at `<kind>/publish-<sha256 of subject and key>.json` with the page's
owner and expiry, so the sweep and the lifecycle rules remove it with the page
and no preview route can serve it. The page id under a key is an HMAC of the
subject, key and request fingerprint under `DOWNLOAD_SIGNING_KEY`
(domain-separated from download tokens), in UUID form, so concurrent first
calls of one request store one page, a different request under the same key
always gets a page of its own (no URL in a receipt ever serves other bytes),
and the link stays unguessable. Without that secret the id is random and only
sequential retries are deduplicated.

MCP answers every row as a tool result with `isError: true` (HTTP 200), except
a rejected bearer, which stays an HTTP 401 with a JSON-RPC error; that answer
carries an `x-request-id` header and logs one event under it.

**Migration from earlier releases.** The new fields are additive. Three answers
changed because they misreported a server fault:

| Before | Now |
| --- | --- |
| limiter missing or faulting: `429 RATE_LIMITED` | `503 RATE_LIMITER_UNAVAILABLE` |
| share or artifact write failed: `500 INTERNAL_ERROR` (REST), `INTERNAL_ERROR` (MCP) | `503 STORAGE_UNAVAILABLE` |
| export failure body `{code, message}` with its status | the full envelope, same status and `code` |

A client that branched on `code` for any other case needs no change.

**Operator correlation.** Each failure writes one JSON line to the Worker's
log stream (`wrangler tail`): `event: "ak-render.failure"`, `requestId`,
`surface`, `operation` (the route pattern, such as `GET /v1/share/:id`, or the
tool; an unrouted path is `other`), `failure`, `code`, `phase`, `status`,
`buildSha`, and for a server fault an `internal` stage note such as
`storage:put:Error` or `rate-limit:share:missing`. It never carries the bearer,
the subject, spec content, a compiler message, a storage key or an error
message. Persisted Workers Logs stay off (`observability` in `wrangler.jsonc`);
enabling them is a separate decision.

## Storage and privacy

- **Private R2.** Only the Worker serves objects. A share or artifact resolves
  through its preview route, which enforces expiry and revocation on every read.
- **Opaque ids.** Share and artifact ids are random UUIDs. Their routes reject
  a non-UUID path before any lookup.
- **REST render responses are not stored.** Remote `render` stores the spec
  source only with `retainSpec: true`, under the page's owner and expiry.
  Saving a persistent document stores its source and revision history.
  [Durable reports](#durable-reports) and
  [live media](../../docs/live-preview.md#hosted-media) have separate lifetimes.
- **The bearer is never persisted.** It is not written to R2, to logs, or into
  a response, and the entitlements request does not follow redirects. To avoid
  one upstream round trip per call, each isolate keeps the entitlements answer
  in memory under the SHA-256 digest of the bearer (never the bearer): an
  accepted bearer for 60 s, a rejected or inactive one for 10 s, at most 1,000
  entries. An upstream fault is not cached. A cache miss counts against
  `auth-ip` before anything is forwarded, so spraying bearers cannot turn the
  worker into an amplifier against the entitlements endpoint.
- **Hosted pages run sandboxed.** A share or artifact is served with
  `content-security-policy: sandbox allow-scripts allow-popups
  allow-popups-to-escape-sandbox allow-downloads; frame-ancestors 'none'`.
  The page runs in an opaque origin, so untrusted-spec output cannot read or
  act as `render.agentkit.best`, and it cannot be framed. Its own meta CSP
  still governs fetches; the runtime treats storage as optional, so the theme
  toggle works and the choice is simply not remembered.
- **No content telemetry.** Observability is disabled in `wrangler.jsonc` and no
  analytics is wired. The one log line a failure writes is content-free (see
  [Failures](#failures)). The only outbound call this worker makes is the
  entitlements check, and it carries no page content.
- **Opt-in stage profile.** With the `AK_RENDER_PROFILE` var set to `1`, each
  render, share or export request logs one `ak-render.stage-profile` line when
  it ends: the request id of its `x-request-id` header and failure envelope,
  stage names and timings (`store`, `share` and `export` with real elapsed
  time), counts, the outcome, the failed stage and the error code, never the
  spec, page, caller or bearer. It is unset in `wrangler.jsonc`, and with observability
  disabled the line reaches only `wrangler tail`. Compile stages read near 0 ms
  here because the Worker clock does not advance during synchronous code; see
  [docs/stage-profiling.md](../../docs/stage-profiling.md).
- **Browser Run is used for export and the publication audit only.** Export
  receives an already-compiled artifact inline (`html`, never a URL) with
  caching disabled. The publication audit serves the caller's page from a
  virtual origin through request interception, in a session whose guardrails
  deny all outbound traffic. Neither is a fetch proxy or a second compile path.

## Expiry and revocation

Shares and artifacts carry `expiresAt` in their object metadata. A retained
spec and an exported PNG or PDF sit beside their page under the same prefix
(`artifact/<id>.spec`, `share/<id>.png`, …) with the page's `expiresAt`, so
the sweep and the lifecycle rules below cover them too. Expiry is
enforced at read time (an expired object answers `410`, not `404`, so a caller
can tell the difference). Bytes are removed two ways:

- An hourly cron sweeps both prefixes. It walks each listing with its cursor
  (at most 100 pages of 1,000 per prefix per run), reads `expiresAt` from the
  listing metadata without downloading bodies, and deletes each page's expired
  keys in one call.
- R2 lifecycle rules ([`r2-lifecycle.json`](./r2-lifecycle.json)) are the
  backstop: `artifact/` objects are deleted after 1 day and `share/` objects
  after `SHARE_RETENTION_DAYS` + 1 days (31). Lifecycle ages are whole days and
  R2 applies them within about a day, so they never cut a share short. If
  `SHARE_RETENTION_DAYS` changes, change the share rule with it (a unit test
  fails until they agree) and re-apply the rules.
`DELETE /v1/share/:id` revokes immediately, with its retained spec and
exports, and only the owner may revoke.

`SHARE_RETENTION_DAYS` is configurable and capped at 365 days, so a deployment
cannot accidentally make shares permanent.

## Deployment

[`wrangler.jsonc`](./wrangler.jsonc) configures production at the top level.
Production and staging each have eight rate limit bindings (`RATE_LIMIT_*`),
Browser Run (`BROWSER`), four private R2 buckets and four SQLite-backed Durable
Object namespaces. Only production routes traffic on `agentkit.best`.

```text
render.agentkit.best/mcp
render.agentkit.best/v1/*
render.agentkit.best/.well-known/oauth-protected-resource*
render.agentkit.best/.well-known/openai-apps-challenge
```

`render.agentkit.best` is the Custom Domain of the static site
(`site/wrangler.jsonc`). Cloudflare runs Worker routes before a Custom Domain on
the same hostname, so those paths reach this Worker and every other path,
including `/` and `/gallery/`, still reaches the site. Neither deploy changes
the other.

Staging uses separate storage with the suffix `-staging` on every bucket.

| Binding | Production bucket | Retention |
| --- | --- | --- |
| `RENDER_SHARES` | `ak-render-shares` | [Share and artifact lifecycle rules](./r2-lifecycle.json) |
| `LIVE_MEDIA` | `ak-render-live-media` | Deleted when viewer access ends. [Lifecycle rules](./r2-live-media-lifecycle.json) expire leftovers after one day. |
| `DOCUMENT_BODIES` | `ak-render-documents` | Private revision bodies follow the [document lifecycle](../../docs/documents.md#quotas-and-retention). |
| `REPORTS` | `ak-render-reports` | [Versioned reports](#durable-reports) stay until revoked or pruned. |

Keep all four buckets private. Apply the lifecycle files only to the matching
buckets. An age-based rule on documents or reports could delete active content.

**Live previews** use `LIVE_SESSIONS` per session and `LIVE_OWNERS` per owner
to cap open sessions. Set `LIVE_SIGNING_KEY` to enable them. The session owner
can explicitly upload [media](../../docs/live-preview.md#hosted-media)
referenced by the current revision. The Worker can probe uploads. Thumbnail
generation and transcoding require an external media adapter.

**Persistent documents** are experimental and enabled in both environments
with `DOCUMENTS_ENABLED=1`. Migration `v3-documents` adds `DocumentObject`
(`DOCUMENTS`) and `DocumentOwnerObject` (`DOCUMENT_OWNERS`). Workspace access
requires a successful [membership check](../../docs/document-membership-contract.md).
Set `WORKSPACE_MEMBERSHIP_SECRET` to the matching environment's `ak-web`
secret `AK_RENDER_MEMBERSHIP_SECRET`. Use separate values for production and
staging. A missing or invalid secret prevents Workspace access.

To disable document access, unset `DOCUMENTS_ENABLED` and redeploy. The REST
routes then return 404 and MCP omits the `document` tool. Keep both classes,
the migration history and the bucket intact for
[recovery](../../docs/documents.md#migrations-backup-and-rollback).

To verify live preview on a deployment, follow the
[staging runbook](../../docs/live-staging-verification.md)
(`scripts/live-smoke.mjs`).

### Steps

Wrangler is pinned (`4.147.0`, `WRANGLER_VERSION` in the deploy workflow);
bump it deliberately.

For initial setup, create only missing resources. Keep existing signing keys
in place to preserve outstanding links. For staging, append `-staging` to
bucket names and use `--env staging` for Worker secrets.

```bash
npx wrangler@4.147.0 r2 bucket create ak-render-shares
npx wrangler@4.147.0 r2 bucket create ak-render-live-media
npx wrangler@4.147.0 r2 bucket create ak-render-documents
npx wrangler@4.147.0 r2 bucket create ak-render-reports
npx wrangler@4.147.0 r2 bucket lifecycle set ak-render-live-media \
  --file apps/cloud/r2-live-media-lifecycle.json --force
npx wrangler@4.147.0 secret put WORKSPACE_MEMBERSHIP_SECRET --config apps/cloud/wrangler.jsonc
# Signs artifact-export download URLs. Any random value of 32+ characters;
# rotating it invalidates every outstanding download URL and nothing else.
openssl rand -base64 48 | npx wrangler@4.147.0 secret put DOWNLOAD_SIGNING_KEY \
  --config apps/cloud/wrangler.jsonc
# Turns live preview on (with the LIVE_SESSIONS and LIVE_OWNERS Durable Object
# bindings the config already declares). Signs viewer tokens and idempotent session ids;
# rotating it ends every open live preview link and nothing else.
openssl rand -base64 48 | npx wrangler@4.147.0 secret put LIVE_SIGNING_KEY \
  --config apps/cloud/wrangler.jsonc
# Only while submitting the ChatGPT plugin: the domain-verification token the
# OpenAI plugin portal shows. Served verbatim as text/plain at
# /.well-known/openai-apps-challenge; unset, that path answers 404.
npx wrangler@4.147.0 secret put OPENAI_APPS_CHALLENGE --config apps/cloud/wrangler.jsonc
```

Rate limits use account-wide namespace ids 4101–4108 in production and
4201–4208 in staging. Wrangler creates the bindings at deploy time. Keep
the ids stable because changing one resets that class's counters.

Deploy and verify:

```bash
pnpm install --frozen-lockfile
pnpm verify
npx wrangler@4.147.0 deploy --dry-run --config apps/cloud/wrangler.jsonc --outdir /tmp/worker-dry-run
npx wrangler@4.147.0 deploy --config apps/cloud/wrangler.jsonc --var "BUILD_SHA:$(git rev-parse HEAD)"
# Idempotent: replaces the bucket's lifecycle rules with the committed file.
npx wrangler@4.147.0 r2 bucket lifecycle set ak-render-shares \
  --file apps/cloud/r2-lifecycle.json --force
BASE_URL=https://render.agentkit.best node scripts/cloud-smoke.mjs
BASE_URL=https://render.agentkit.best TOKEN="$AGENTKIT_TOKEN" EXPECT_EXPORT=1 \
  node scripts/cloud-smoke.mjs
```

Before a ChatGPT Plugins Directory submission, also run the five positive and
three negative review cases with the reviewer account's bearer:
`TOKEN=... pnpm review:chatgpt --json review-evidence.json`. The prompts,
expected results and go/no-go checklist are in
[`docs/chatgpt-review/README.md`](../../docs/chatgpt-review/README.md).

Or run the **Cloud renderer deploy** workflow with `dry-run` off. It deploys,
applies the lifecycle rules, then runs the same smoke script against
`base-url`, which is a choice between `render.agentkit.best` and the
`workers.dev` fallback because the smoke token is sent there. Runs share one
concurrency group, so two deploys never race. Set the repository secret
`AK_RENDER_SMOKE_TOKEN` to an AgentKit token with an active entitlement for the
authenticated checks; without it they are skipped with a notice.

The workflow is manual (`workflow_dispatch`), so a merge to `main` does not
reach production by itself. Redeploy after any change under `src/` or
`apps/cloud/` that callers should see, such as a new MCP tool. The deploy step
stamps the commit as `BUILD_SHA`, and `GET /v1/version` reports it with the
remote tool names:

```bash
curl -sS https://render.agentkit.best/v1/version
# {"name":"@bestagentkits/render","version":"…","build":"<sha>",
#  "protocolVersions":["2026-07-28",…],"tools":["catalog",…]}
```

A `null` build means `BUILD_SHA` was omitted. After a deploy the smoke
script waits up to half a minute for `build` to equal the deployed commit and
fails otherwise. It also checks that MCP `tools/list`, in both protocol eras,
matches the tool names `/v1/version` reports; with OAuth on that check needs
`TOKEN`. A smoke-only run against an older build that already has
`/v1/version` prints a notice naming both commits instead of failing; one from
before the endpoint existed fails.

### Release readiness

[`schema/mcp-capabilities.json`](../../schema/mcp-capabilities.json) is the
capability manifest for local MCP (`stdio`), hosted MCP with documents
(`remoteDocuments`) and hosted MCP with documents disabled (`remote`). It
records each tool's name, input-schema hash, result-contract version
(`TOOL_RESULT_CONTRACTS` in `src/mcp/capability-manifest.ts`), grant
(`none` or `render`) and hints, the MCP revisions, and a hash over all of it.
Its `clients` section records, for the ChatGPT, Codex, Claude and Cursor plugins, the
surface each one reaches, its endpoint or npm pin, the tools its review cases
need, and the tools it exposes. A client that exposes fewer tools than its
surface must say so in
[`packaging/client-tool-policy.json`](../../packaging/client-tool-policy.json)
(`hidden`, each with a reason); any other gap is drift. The file is generated:
`pnpm capabilities:generate` writes it and `pnpm capabilities:check` (run in
CI) fails when it is stale, for example after a tool, schema or grant change.

The Worker hashes the tools it lists, including `document` in production and
staging. `GET /v1/version` reports `toolManifestHash` and `GET /v1/capabilities`
returns the per-tool contract. Neither needs a bearer or reveals a secret.
The readiness check expects `remoteDocuments` by default. Use `--no-documents`
only when checking a deployment that intentionally disables documents.

`pnpm release:readiness` compares this checkout with a live deploy. It sends
only `GET /v1/version` and `GET /v1/capabilities`, with no credential:

```bash
pnpm release:readiness                                   # production vs HEAD
pnpm release:readiness --base-url https://ak-render-cloud.digitop.workers.dev \
  --expect-build "$(git rev-parse HEAD)"                 # after a deploy
pnpm release:readiness --fixture live.json --json        # offline, from a saved answer
```

Each finding is `ERROR` (unexplained drift: a missing or unexpected tool, a
changed schema, grant, hint or result contract, changed MCP revisions, a stale
or unknown build, a live build without `toolManifestHash`, a stale committed
manifest, or a ChatGPT review case naming a tool production does not serve),
`ALLOWED` (named, intentional: a build that lags the source but serves the same
contract, a tool a client hides by policy, an npm pin behind the package
version) or `INFO`. It exits 1 on any `ERROR`. The Codex and Claude plugins run
the pinned npm package over stdio, so a Worker deploy never changes them; their
tools reach users only through an npm release, which `pnpm test:plugin`
checks.

The deploy workflow runs it as its last step (**Contract check**), after the
smoke test: a deploy must report the deployed commit and the source contract,
and a smoke-only run fails when production serves a different contract. The
**Cloud contract drift** workflow runs the same read-only comparison against
production every Monday and on demand; it uses no secret and cannot deploy,
so a red run means production needs a deliberate redeploy through **Cloud
renderer deploy**. Fixing drift is always that redeploy (or, for a client
subset, a policy entry with its reason), never editing the manifest by hand.

A live build the source does not contain (for example a deploy from `dev`
compared with `main`) is reported as `not an ancestor of source … (diverged)`,
never as lagging. The script decides this with `git merge-base --is-ancestor`
when both commits are in the clone, otherwise with the public GitHub compare
API (an unauthenticated GET); when neither answers, the message says the
ancestry is unknown and gives no commit count.

Migrating from the KV limiter: the first deploy with this configuration drops
the `RATE_LIMIT` KV binding. The old namespace (`ak-render-rate-limit`) is then
unused; delete it once the deploy is verified
(`npx wrangler@4.147.0 kv namespace delete --namespace-id 1e8e95424a9c4ac7bc774cb689842438`).

Account prerequisites:

- The API token (`CLOUDFLARE_API_TOKEN`) needs Workers Scripts edit, Workers
  Routes edit on the `agentkit.best` zone, R2 (including bucket lifecycle
  configuration) and Browser Rendering. KV is no longer needed.
- Browser Rendering must be enabled on the account (Workers Paid).
- No DNS record is added by hand: the site's Custom Domain already owns
  `render.agentkit.best`, and routes ride on it.

`scripts/cloud-smoke.mjs` checks `/v1/version`; MCP initialize, `tools/list`
and `catalog`; a 2026-07-28 `server/discover` and `tools/list`; that the tool
lists agree with `/v1/version`;
that render is refused without a bearer; that a rejected bearer answers `401`
with a Bearer challenge; and, with `TOKEN`, MCP `validate` and
`render`, that the artifact is an HTML document identical to `POST /v1/render`,
the share lifecycle (create, read, revoke, gone), an MCP share, a `retainSpec`
render exported through `artifact-export` with its HTML and spec downloads,
and a PNG and a PDF export. It revokes every share it creates.
For the ChatGPT plugin it also checks that every listed tool states its three
hints, that every tool the package's review cases name is listed, that the
authorization server supports the package's OAuth client mode with PKCE S256,
and, with `TOKEN`, that the artifact is served as `text/html`, that an invalid
spec comes back as a tool error naming its JSON path, and that a render expires
in one hour and a share in 30 days (`SHARE_DAYS`). The domain-verification
route is reported, and fails only with `EXPECT_OPENAI_CHALLENGE=1`.

## ChatGPT plugin

[`packaging/chatgpt/`](../../packaging/chatgpt/) is the package for the ChatGPT
plugin directory: an Agent Plugins `plugin.json` with the listing and review
cases, and an `mcp.json` naming `https://render.agentkit.best/mcp` as a
Streamable HTTP server with OAuth (client ID metadata document). It sends no
headers and holds no credentials. `pnpm plugin:chatgpt:check` validates it
against the vendored schemas in `schema/agent-plugins/1.0.0/` and the
directory limits; `pnpm plugin:chatgpt` also writes a deterministic
`.tmp/chatgpt-plugin/ak-render-chatgpt-<version>.zip` (stored, uncompressed) and prints
its sha256. Icons come from the repository's `assets/`; the manifest's
`./assets/…` paths are where they sit inside the ZIP.
The 1.0.0 `mcp.json` schema does not list the `extensions` key OpenAI reads
auth from, so the check validates the rest of each server against it.

Submission is a person's job in the OpenAI organization's plugin portal:
upload the ZIP, set `OPENAI_APPS_CHALLENGE` (above) and redeploy, verify the
domain, give reviewers an AgentKit account with an active entitlement, and
attach a demo recording. The package's version follows `package.json`.

## Parity

Cloud output is not a second implementation. The parity tests compile the same
spec locally, through `POST /v1/render`, and through the remote MCP `render`
tool, and assert the HTML is byte-identical for JSON and YAML input at the same
compiler version:

```bash
pnpm exec vitest run tests/unit/cloud-worker.test.ts tests/unit/cloud-remote-mcp.test.ts
```

## Limitations

- Screenshot and PDF use the Browser Run `quickAction` binding method. The
  local simulator (`wrangler dev --local`) does not implement it, so exports are
  verified with a mock binding in tests and by the live smoke test after a
  deploy (`EXPECT_EXPORT=1` makes a missing or failing export a failure).
- The publication audit is verified against a local Chromium through the same
  driver (see [Publication audit on Browser Run](#publication-audit-on-browser-run));
  the hosted browser's build and fonts can still move a measurement, and the
  guardrails policy is checked only after a deploy.
- Rate limits are counted per Cloudflare location, not globally, so a client
  spread across locations can exceed a limit by that factor. The budgets are
  the hard limit.
- A revoked OAuth grant keeps working until its last access token expires
  (at most an hour), because tokens are verified locally.
- The remote server answers with JSON only; it opens no SSE stream and sends no
  server-initiated messages, which the tools do not need.
