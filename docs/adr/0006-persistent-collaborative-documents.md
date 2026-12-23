# ADR 0006 — Persistent collaborative documents: identity, ownership, ACL, revisions, break-glass and cost

- **Status:** Accepted (owner approved 2026-12-16; not implemented)
- **Date:** 2026-12-16
- **Scope:** a new opt-in document service in `apps/cloud/`, its REST routes
  and remote MCP tools, and the contract the shared editor consumes. Issue
  [#296](https://github.com/bestagentkits/ak-render/issues/296), epic
  [#131](https://github.com/bestagentkits/ak-render/issues/131). Consumers:
  #297 (documents and revisions), #298 (ownership and ACL), #299 (dashboard),
  #300 (break-glass), #224 (revision-safe edits), #225 (shared editor).
- **Number:** taken as the next free number on `dev` on the date above, after
  the MCP Apps ADR (#291). ADRs drafted in parallel may be renumbered at merge.

## Context

#131 confirms these product decisions (numbers as in the epic): stable
document IDs with immutable revisions, history, diff and restore (7);
revision-based concurrency with a path to optional real-time sync, no CRDT/OT
now (8); a management-only dashboard (9); Personal and Workspace ownership with
transfer that keeps history (10); Workspace-visible and Restricted visibility,
Personal → Workspace defaulting to Restricted (11); Workspace Admins do not
read Restricted content and agents never exceed their principal (12);
break-glass with two independent approvers, read-only, time-bounded, audited,
revocable and deny-by-default (13).

[ADR 0001](./0001-page-spec-compiler-boundary.md) §5 stays binding: local compilation is canonical and never needs this
service; cloud is opt-in convenience.

### What exists today (`dev` at `8239028`; deployed `0.4.0`, build `683f600`)

None of these is a persistent document. Each is reusable in part.

| Surface | Lifetime and model | Code | Reusable for documents |
| --- | --- | --- | --- |
| Remote `render` artifact | private, one hour (`ARTIFACT_TTL_SECONDS`) | `apps/cloud/src/share.ts`, `config.ts` | Preview of a revision, unchanged |
| Share | expiring, 30-day default, `MAX_SHARE_RETENTION_DAYS` 365, revocable, owner-bound; spec kept only with `retainSpec` | `share.ts` | Link sharing of a compiled revision |
| Publish destination | immutable versions named by SHA-256, alias moved by compare-and-swap, rollback, `private`→`public` only by policy, tenant namespace = SHA-256 of the subject | `src/publish/destination/`, `docs/publish-destinations.md` | Content-addressed bodies, CAS promotion, "private is never silently public", contract-suite pattern |
| Live preview session | one Durable Object per session, `update` at `baseRevision`, `LIVE_CONFLICT` (409) carries the current revision, idempotency keys, one-hour TTL, only the current revision kept | `apps/cloud/src/live-session-object.ts`, `src/live/`, `docs/live-preview.md` | Ordering and precondition model, refusal shape, per-owner counter (`LiveOwnerObject`) |
| Spec patch | RFC 6902 ops on `/blocks/@<id>` pointers | `src/spec/patch.ts` | Writes and diffs by stable block id |

### Identity primitives: what AK Render can see

| Primitive | State (verified in this repository) |
| --- | --- |
| Principal | `{ subject, scopes }`, scopes `render` and `share` only (`apps/cloud/src/auth.ts`) |
| API key / CLI session | forwarded to `GET {ENTITLEMENTS_URL}/api/agentkit/entitlements`; answer carries `userId`, `authMethod`, `licenseId`, `activationId`, `entitlements`; cached one minute under a token digest; never stored |
| OAuth access token | verified locally against the issuer's keys; `sub`, audience, `ak-render:render` / `ak-render:share` scopes, at most one hour; a delegated token (`act` claim) is refused (`apps/cloud/src/oauth-access-token.ts`) |
| Workspace, membership, roles | **absent**: no claim, no lookup |
| Approval, notification, audit sink | **absent** in this repository |

The AgentKit side (workspace model, membership API, roles, audit, approval and
notification services) is in another repository that is not readable from
this one, so this record **does not inventory it**: nothing below claims that
AgentKit has, or lacks, a given primitive. #296's "inventory of reusable
AgentKit primitives" is therefore met only for the AK Render side above and
stays open for AgentKit. In its place, this record states what AK Render
requires, so that an AgentKit maintainer can map each item to an existing
primitive or a new one. #298 and #300 cannot start implementation until each
item has an answer.

| # | Requirement on AgentKit | Needed by |
| --- | --- | --- |
| R1 | A stable workspace id, and a lookup "is user U a current member of workspace W, with which roles" that answers in one call and fails closed | #298 |
| R2 | Roles for that lookup: member, admin, break-glass approver group, security contact | #298, #300 |
| R3 | Every authentication path that reaches AK Render (API key, CLI session, OAuth access token) resolves to a `userId`; which principals have none, and why | #298 |
| R4 | A way for AK Render to learn of membership loss within 60 seconds (a lookup it may cache for at most 60 seconds, or a revocation event) | #298, #300 |
| R5 | OAuth scopes `ak-render:docs.read`, `ak-render:docs.write`, `ak-render:docs.share` (names to fix together) | #297, #298 |
| R6 | An audit sink and a notification channel that accept ids only | #300 |
| R7 | A delegation model (`act` claim) before agents act for another principal; until then delegated tokens stay refused | later |

## Options considered

### 1. Who owns identity and workspaces

| Option | Trade-off | Verdict |
| --- | --- | --- |
| AK Render keeps its own users, workspaces and roles | Fast to build; a parallel identity system, forbidden by #131 | Rejected |
| **AgentKit owns identity, workspaces, membership and roles; AK Render owns documents, grants on documents and the policy check** | **Needs new AgentKit primitives (below); one source of truth for people** | **Chosen** |
| AgentKit also stores documents | One backend; couples AgentKit's release cycle to the Page Spec and compiler versions | Rejected |

### 2. Storage

| Option | Strengths | Weaknesses |
| --- | --- | --- |
| A. D1 for everything (metadata, revisions, ACL, audit) | SQL listing and search, one store | Specs in rows; global write serialization per database; CAS per document needs care |
| **B. One Durable Object per document (SQLite) for head, revision log, grants and audit chain; R2 for immutable, content-addressed spec bodies; one index per owner scope for listing** | **Single-writer ordering makes `baseRevision` checks trivially atomic (as live sessions already do); bodies dedupe on restore; reuses existing bindings and patterns** | **Cross-document listing and search need the index; another Durable Object class to operate** |
| C. R2 only, CAS on a head object | Cheapest | ACL, audit and listing become ad hoc; five-retry CAS (as destinations) under concurrent agents |

Recommended: **B**, with the index either per-scope Durable Objects or D1
(owner question 6). D1 is the simpler choice if dashboard search needs
filtering beyond title and dates.

### 3. Concurrency

| Option | Verdict |
| --- | --- |
| Last writer wins | Rejected: silently loses edits (#131, #224) |
| **Revision preconditions (`baseRevision`), refuse on mismatch, client re-reads and re-applies** | **Chosen**; matches `live update` |
| Server-side automatic merge of non-overlapping block ops | Deferred: an option for later, opt-in per call, never silent |
| CRDT/OT, presence | Out of scope (#131 decision 8) |

## Decision

### Identity

- `documentId`: `doc_` plus 128 random bits in Crockford base32. Random, not
  content-derived, because a document changes. Never reused, independent of
  owner, so transfer keeps the id and every link.
- `revision`: an integer starting at 1, rising by one per accepted write, plus
  `specHash` (SHA-256 of the canonical JSON spec) naming the body in R2 at
  `doc/<documentId>/spec/<specHash>.json`, written create-only and read back
  before the head moves (as destinations do).

### Document and Revision

```text
Document  { documentId, owner: { kind: personal, userId } | { kind: workspace, workspaceId },
            visibility: workspace | restricted, title, createdAt, updatedAt,
            headRevision, deletedAt? }
Revision  { revision, baseRevision, actor: { userId, via: user | agent, client? },
            at, summary (≤ 200 chars), specHash, specBytes, kind: edit | restore | import }
```

Revisions are immutable and never deleted while the document lives. Compiled
HTML is a derived preview (cached by `specHash` and compiler version, stored as
today's one-hour artifact), never the record.

### Writes, conflicts, Undo and diff

- Every write names `baseRevision`. If it is not the head, the answer is
  `409 DOC_CONFLICT` with `currentRevision` and the block ids changed since
  `baseRevision`; nothing is written. Same refusal shape as live
  (`{ ok: false, code, message, revision?, diagnostics? }`).
- Writes are JSON Patch on `/blocks/@<id>` (`src/spec/patch.ts`) or a whole
  spec; the result must validate and compile before it commits (the live
  `update` rule). An `idempotencyKey` replays the first outcome.
- Undo and restore append a new revision whose `specHash` is the earlier one
  (`kind: restore`); history is never rewritten.
- Diff between any two revisions is a block-level JSON Patch computed by the
  server; it carries ids, paths and values, never HTML.

### Ownership, visibility and roles

- Roles on a document: **Viewer** (read, preview, export if policy allows),
  **Editor** (plus write, restore), **Manager** (plus share, grant up to Editor,
  change visibility, transfer within policy). The owner (Personal user, or
  the Workspace with its designated managers) holds Manager. Nobody grants a
  role above their own; an Editor cannot make itself Manager.
- **Workspace-visible**: every current member gets Viewer (or a role the
  Workspace policy sets). **Restricted**: only explicit grants.
- **Workspace Admin** administers membership, policy, quotas and ownership
  metadata, and may delete or transfer per policy. For a Restricted document
  an Admin sees `documentId`, owner, visibility, size, revision count and
  timestamps, **not** title, summaries, specs, previews or diffs (titles leak
  content; owner question 3).
- **Transfer** changes `owner` and appends an audit event; revisions stay.
  Every direct grant and link share is suspended and must be re-confirmed by
  the new owner's Manager. Personal → Workspace sets `restricted`. Workspace →
  Personal is allowed only to a current member with Manager and only if
  Workspace policy permits export of that document.
- Deleted membership removes the member's grants at the next check. **New
  requirement** (nothing provides it today): on every authentication path,
  including OAuth access tokens, membership and role are looked up per
  request or cached for at most 60 seconds. Today's one-minute cache covers
  only the entitlements answer for API keys and CLI sessions; an OAuth access
  token is verified locally, lives up to an hour and carries no membership,
  and no membership lookup exists yet to cache (requirement R4 above). Token
  lifetime alone is never treated as the bound.
- **Principals without a user.** `auth.ts` gives a license-only principal (an
  entitlements answer with a `licenseId` and no `userId`) the subject
  `license:<licenseId>`. Such a principal is refused every documents action,
  including `list` and `create`, with `DOC_FORBIDDEN`, answered before any
  document lookup so it reveals nothing about which ids exist: it has no `userId` to
  own a Personal document, to be a Workspace member or to stand as `actor` in
  a revision or audit event. The check uses an explicit user field on the
  principal (added by #298), not a parse of the subject string. Render, share
  and destinations keep serving it as today.

### Authorization on every route and tool

One policy function, `authorize(principal, action, document)`, is the only
gate for REST, remote MCP tools and the dashboard BFF; no route checks
permissions on its own. Actions: `list`, `read`, `preview`, `export`, `write`,
`restore`, `share`, `grant`, `visibility`, `transfer`, `delete`,
`break-glass.request|approve|read|revoke`. A missing or ambiguous answer from
AgentKit (membership, role) is a refusal. A document the caller cannot `read`
answers exactly like a missing one (as destinations and live sessions do).

Agents: an agent acts only with a token its human principal authorized.
Effective permission = the principal's role on the document ∩ the token's
scopes. New OAuth scopes (names to fix with AgentKit): `ak-render:docs.read`,
`ak-render:docs.write`, `ak-render:docs.share`. `grant`, `visibility`,
`transfer`, `delete` and every break-glass action are never available to an
agent token; #131's risk tiers decide which agent writes apply with Undo and
which need explicit human confirmation. Delegated (`act`) tokens stay refused
until AgentKit defines delegation.

### Break-glass (off until #300 passes independent review)

- **Eligible**: Restricted **Workspace** documents only, in a Workspace whose
  policy enables break-glass and names an approver group. Never Personal
  documents. Missing policy, approver group or fewer than two eligible
  approvers: deny.
- **Request**: a human Workspace member, interactive session (no agent token),
  one document, a written rationale.
- **Approval**: two distinct approvers from the group, neither the requester,
  each approving the exact request id within 24 hours; any denial ends it.
- **Grant**: read-only on that one document (read and diff as JSON through
  `authorize`; no preview, export, share, write, restore or grant), **TTL
  capped at 30 minutes** (proposed, owner to confirm; default 15), bound to the requester's identity, not
  transferable or renewable (a new request is needed). Revocable at any time
  by the owner, either approver or the Workspace's security contact. Ends on
  transfer, deletion, membership loss or policy change.
- **No preview under break-glass.** A preview is a one-hour artifact URL, and
  a URL kept after the grant expired or was revoked would keep serving
  Restricted content. So `preview` is not part of the grant: the break-glass
  reader sees the spec and diffs only through `read` and `diff`, each call
  checked by `authorize` against a live grant.
- **Previews for everyone else.** The same gap exists for a Viewer whose
  grant is removed or who loses membership. A document preview artifact is
  therefore bound to `documentId`, and every read of it calls `authorize`
  (`preview` on that document) again before serving bytes, instead of
  trusting the artifact's owner binding alone. A refused re-check answers like
  a missing artifact. Revoking a grant or losing membership thus ends access
  to existing previews at the next read.
- **Audit and notice**: request, each approval and denial, grant, every read,
  expiry and revocation are audit events. The document's owner (or managers)
  and the security contact are notified at request and at grant, with ids and
  names only, never the title or content.

### Audit

Per document, an append-only event chain in the document's Durable Object,
each event `{ seq, at, actor, action, target, prevHash, hash }`, exported in
batches to R2 for retention beyond the object. Events carry ids, never
specs, titles, tokens or rationale text beyond the request record. Admins and
the owner read the chain; the hash chain makes a gap or edit visible.

### Lifecycle, quotas, backup and export

- Soft delete with a 30-day restore window, then purge of the object and its
  bodies (owner question 4). No document is purged while a break-glass grant
  or a legal hold (if AgentKit adds one) is open.
- Quotas, checked before a write (proposed, owner to set): spec ≤ 1 MiB
  (today's `MAX_REQUEST_BYTES`), documents per Personal owner and per
  Workspace, total stored bytes per owner, writes per minute per subject
  through the existing rate limiter.
- Backup: bodies are immutable in R2 and dedupe on restore; head, log, grants
  and audit are exported to R2 on a schedule. Restoring from backup is a
  runbook step only the owner runs.
- Export: `ak-render.document-export/v1`, a JSON bundle of document metadata,
  revision metadata and spec bodies. Import always creates a new
  `documentId`. Any revision can be saved as a plain Page Spec file and
  compiled locally without the service.

### Path to real-time sync

The revision log is the durable model; a future real-time layer adds
presence and a WebSocket in the same per-document object and folds sessions
into revisions as checkpoints. Document ids, revision numbers, the
`baseRevision` rule and the contract below do not change.

### The contract #224 and #225 consume: `ak-render.document/v1`

| Operation | REST (illustrative) | MCP tool action | Notes |
| --- | --- | --- | --- |
| create | `POST /v1/documents` | `document create` | owner scope, visibility, spec |
| list | `GET /v1/documents?owner=&cursor=` | `document list` | metadata only, paged |
| get | `GET /v1/documents/:id[?revision=n]` | `document get` | metadata, head, outline; spec on request |
| write | `POST /v1/documents/:id/revisions` | `document patch` | `baseRevision`, `ops` or `spec`, `summary`, `idempotencyKey` |
| history / diff | `GET …/revisions`, `GET …/diff?from=&to=` | `document history`, `document diff` | ids, actors, summaries; diff as JSON Patch |
| restore | `POST …/restore` | `document restore` | `revision`, `baseRevision`; appends |
| preview / export | `POST …/preview`, `GET …/export` | `document preview`, `document export` | preview returns an artifact URL, never HTML in the result |
| share, grant, visibility, transfer, delete | `POST …/<action>` | dashboard and REST only for human principals | explicit confirmation |

Errors: `DOC_NOT_FOUND` (404, also for unreadable), `DOC_CONFLICT` (409,
`currentRevision`), `DOC_REJECTED` (422, diagnostics), `DOC_FORBIDDEN` (403,
only when the caller can read but not do the action), `DOC_QUOTA` (429/413),
`DOC_UNAVAILABLE` (503). The exact tool split and result contracts are fixed
in #297 with the capability manifest.

## Threat model and abuse cases

| Threat | Control | Test owner |
| --- | --- | --- |
| Cross-tenant read by guessing ids | 128-bit random ids; unreadable answers like missing | #298 |
| Alternate path skips the check (REST vs MCP vs dashboard vs preview artifact) | one `authorize`; preview artifacts minted only after it | #298 |
| Preview URL outlives a revoked or expired grant (break-glass, removed Viewer, lost membership) | no `preview` under break-glass; every read of a document preview artifact re-runs `authorize` on its `documentId` | #298, #300 |
| License-only principal (`license:<id>`, no `userId`) creates or reaches documents | refused on every documents action with `DOC_FORBIDDEN`, checked on an explicit user field | #298 |
| Privilege escalation (Editor → Manager, agent → grant) | grant ≤ own role; agent tokens never hold management actions | #298 |
| Stale or replayed token after membership loss or transfer | new requirement: membership and role looked up or cached ≤ 60 s on every auth path, OAuth included; grants re-read per request | #298, #300 |
| Lost update between agents | `baseRevision` refusal, no silent merge | #297 |
| Admin reads Restricted content | Admin view limited to metadata; only break-glass reads content | #298, #300 |
| Break-glass self-approval, collusion of one, replay, scope creep | two distinct non-requester approvers, request-bound grant, read-only, one document, TTL cap | #300 |
| Content leak through logs, audit or notifications | ids only; same no-content rule as today's Worker | #297–#300 |
| Storage or write abuse | quotas, request size cap, per-subject rate limits | #297 |
| Malicious spec | unchanged: spec is untrusted and compiled with the same compiler | existing |

## Operating cost (estimate, not measured)

Cloudflare list prices read on 2026-12-16: R2 Standard $0.0185 per GB-month, Class A
$4.50 and Class B $0.36 per million, free egress
([R2 pricing](https://developers.cloudflare.com/r2/pricing/)); Durable Objects
$0.15 per million requests after 1 million, duration $12.50 per million GB-s
after 400,000, SQLite rows written $1.00 per million after 50 million, stored
data $0.20 per GB-month after 5 GB
([Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)).

Example: 1,000 active users, 20 documents each, 50 revisions per document,
30 KB per spec body, 100 writes per user per month. Bodies ≈ 30 GB ≈ $0.56 a
month; 100,000 writes ≈ 100,000 Class A plus a few hundred thousand Durable
Object requests and rows, inside or near the included amounts. Storage and
requests are cents to a few dollars a month at this scale; previews (Worker
CPU and the existing artifact path) and engineering time dominate. Measure in
#297 before claiming any figure.

## Consequences

- AK Render stays free of a second identity system but cannot ship #298 or
  #300 until AgentKit exposes workspace membership, roles and an approver
  group, plus new scopes.
- Documents are a new, separately flagged Worker surface with its own
  binding, migration and runbook; previews, shares and destinations keep their
  lifetimes and contracts.
- Restricted content stays out of Admin reach by design, so support cases
  need break-glass or the owner.
- Every route depends on one policy function; a bug there is total, so it gets
  the adversarial suite and an independent review.

## Later decisions (#298, not owner approval)

Made while implementing, and open to the owner to change:

- **Appointing a manager** is how an orphaned Workspace document is recovered,
  in place of an Admin transfer. It is off unless the Workspace policy allows
  it, and refused while any manager, the creator included, is an active member
  or while that cannot be checked. A former manager who rejoined holds nothing
  but can only be appointed back, not passed over. The appointee is a full
  manager and can grant the appointing Admin viewer or editor, so an Admin and
  a member together can reach the content of an orphaned document; both steps
  are audited.
- **A link share** made or confirmed before its creator's current membership
  began stays dead until a manager confirms it.

## Owner decisions (2026-12-16)

The owner approved this ADR as recommended on 2026-12-16. Where the ADR gave a
proposal or recommendation it is now the decision; the rest moves to the issue
that implements it.

1. **Break-glass:** TTL cap 30 minutes, default 15, approval window 24 hours.
   Still off until #300 passes an independent security review.
2. **AgentKit requirements R1–R7 are accepted as requirements.** Whether each
   exists in AgentKit is recorded by an AgentKit maintainer before #298 and
   #300 start.
3. **Workspace Admins do not see titles** of Restricted documents.
4. **Retention:** 30-day soft delete, then purge. Legal hold is out of scope
   until a customer needs it.
5. **Quota defaults** are set in #297.
6. **Listing index** (per-scope Durable Objects or D1) is decided in #297.
7. **Link shares of Workspace documents are opt-in** by Workspace policy.

## Acceptance criteria (#296)

- [x] ADR under `docs/adr/`, including the break-glass TTL cap (accepted:
  30 minutes). Owner approved 2026-12-16.
- [x] The contract #225 and #224 consume is named: `ak-render.document/v1`
  (section above).
