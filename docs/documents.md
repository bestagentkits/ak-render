# Persistent documents (experimental)

> [Worker configuration](../apps/cloud/wrangler.jsonc) enables documents in
> production (`https://render.agentkit.best`) and staging. Each deployment
> has its own private revision bodies and Durable Objects. Disabling
> `DOCUMENTS_ENABLED` removes the REST routes and the MCP `document` tool.

A **document** holds a Page Spec, deck or [Canvas design](./canvas-cloud.md)
with a stable id and an append-only history of
immutable **revisions**. It is the cloud counterpart of a spec file you keep
editing, for agents and people who want history, compare, Undo and safe
concurrent edits. It is separate from the short-lived render artifacts (one
hour), shares (30 days by default) and durable report destinations, which keep
their own lifetimes and contracts.

The local document model (ids, revisions, the `DocumentStore` contract and
the editor projection) is in [document model](document-model.md).

Local compilation stays canonical and never needs this service
([ADR 0001](./adr/0001-page-spec-compiler-boundary.md) §5): every Page Spec revision can
be exported as plain JSON and compiled with `ak-render` offline.

The design, threat model and owner decisions are in
[ADR 0006](./adr/0006-persistent-collaborative-documents.md). This page
describes what is implemented (#297 and #298) and what is not.

## What is implemented

- Create, read, list with a cursor, write by JSON Patch on `/blocks/@<id>`
  pointers (or a whole spec) at an explicit `baseRevision`, typed conflict
  answers, history, block-level diff, restore and Undo (both append a
  revision), export and import, soft delete with a 30-day restore window and a
  purge after it, quotas.
- Personal and Workspace ownership, restricted and Workspace visibility, roles
  and grants, transfer, authenticated link shares and a per-document audit
  chain ([Access](#access)). Each deployment uses its own
  [Workspace membership lookup](document-membership-contract.md). Verify
  access with a real member when deploying (#298).
- The REST routes and the remote MCP `document` tool share a policy function
  (`authorizeDocument` in
  [`document-policy.ts`](../apps/cloud/src/document-policy.ts)).

## Model

```text
Document  { documentId, owner: { kind: personal } | { kind: workspace, workspaceId },
            visibility: restricted | workspace, title,
            createdAt, updatedAt, headRevision, storedBytes, deletedAt? }
Revision  { revision, baseRevision, actor: { via: user | agent, client: rest | mcp },
            at, summary, specHash, specBytes, kind: edit | restore | import,
            restoredFrom?, changedBlocks, changedFrame }
```

- `documentId` is `doc_` plus 128 random bits in lower-case Crockford base32.
- `revision` starts at 1 and rises by one per accepted write.
- `specHash` is `sha256:<hex>` of the spec's canonical JSON (keys sorted). The
  body is stored under that hash, so the stored spec is canonical JSON: YAML
  formatting and comments are not kept.
- `title` is the spec's own `title` (or `Untitled`).
- `changedBlocks` names the top-level blocks a revision changed, by author `id`
  (or `#<index>` without one), the keys live preview uses. Give blocks ids so
  edits, diffs and conflicts can name them.
- A write that produces the same spec as the head appends nothing and answers
  `unchanged: true`, so Undo always undoes a real change.

Page Specs and decks are validated and compiled before they commit. Page Specs use the
same compiler and budgets as `POST /v1/render`. Decks use the offline deck
compiler, including hidden slides, with the same output and node limits. For a
deck, `changedBlocks` names slide and object ids. Use explicit ids so a comment
can follow a slide that moves. A whole-deck save names any objects explicitly
unlocked in `unlocked`, an array of ids. Changes to the protected content need
a subsequent save. See [Cloud Studio](./cloud-docs-editing.md#slide-decks).

[Cloud Canvas](./canvas-cloud.md) uses explicit human REST operations and
validates the native design on each save. It accepts only a whole design,
supports layer comments and checks locks even on restore. The Cloud button
in local Canvas Studio reports presence and revision changes.

## Access

| Role | May |
| --- | --- |
| Viewer | read, history, diff, export (unless Workspace policy forbids) |
| Reviewer | Viewer access plus posting slide comments on a deck or layer comments on a design |
| Editor | also write, restore, Undo |
| Manager | also delete, grant viewer, reviewer or editor, list grants, change visibility, transfer, share, read the audit chain |

- The Personal owner is Manager. A Workspace document's managers are whoever
  created it or transferred it in. A grant never makes a manager.
- `restricted` (the default) means explicit grants only. `workspace` gives every
  current member the policy's member role (Viewer by default). Only an
  interactive person can choose it; the MCP tool creates restricted documents.
- A removed member loses access within 60 seconds, and rejoining does not bring
  back older grants or management.
- Transfer, grant, making a document Workspace-visible, creating or confirming
  a link share, appointing a manager and undeleting a Workspace document check
  membership afresh, not from those 60 seconds, and are refused when it cannot
  be checked. Revoking a grant or a
  share, deleting and making a document restricted use the cached answer. One
  user can make about 15 grants or appointments a minute
  ([lookup cost](document-membership-contract.md#lookups-cache-and-revocation-time)).
- A grant names an AgentKit user id: values with `@` or `/`, or only dots, are
  refused.
- A soft-deleted Workspace document is listed only to its managers, and to an
  Admin as metadata.
- A **Workspace Admin** without a role sees metadata only (id, owner,
  visibility, size, revision count, timestamps) and the audit chain, never the
  title, spec, summaries or diffs. They may also list the grants and managers
  (user ids and roles, which the audit chain already names). Policy may let an
  Admin delete, and may let an Admin **appoint a manager**; both are off by
  default.
- Delete, share, grant, visibility, transfer and appointing are refused to the MCP tool and
  to OAuth access tokens (`reason: agent_not_allowed`). All but delete also
  need the `share` grant.
- A document you cannot read answers like a missing one on every route and
  action.

**Appointing a manager** exists only for an orphaned document.

- It is refused (`reason: managed`) while any manager, the creator included, is
  an active member. A membership that cannot be checked refuses too.
- A former manager who left and rejoined holds nothing, but cannot be passed
  over: only they can be appointed. If the acting Admin is that former manager,
  they may appoint someone else.
- The appointee is another active member, never the Admin themself. The request
  is confirmed, answered with metadata only and audited as `manager.appoint`.
- **The appointee is a full manager.** They read the content, write, delete,
  share by link and transfer (where policy allows), change visibility and grant
  viewer or editor to any member, **including the Admin who appointed them**.
  So an Admin and a member acting together can give the Admin the content of an
  orphaned document. The audit chain records both steps.

**Transfer** moves a document between your Personal scope and a Workspace and
keeps its id and history. The result is restricted, and every grant and share is
suspended until the new manager grants or confirms it again. Moving out of a
Workspace needs its policy's permission.

**Link shares** give any signed-in user who holds the link one revision, read
only, until it expires (30 days by default, at most 365) or is revoked. The
share also stops when its creator stops being a manager or, for a Workspace
document, when policy no longer allows links. These are not the public render
shares.

For a **deck**, an authenticated link returns the rendered audience HTML and
expiry only. It grants no access to the source, other revisions or comments.
A document role grants source access. Reviewer is available for decks and designs and follows
the viewer export policy. Each comment is kept in the same document object and
names its revision, slide id, author, time and text. Only the revision number
is recorded as the audit target. The document holds at most 200 comments,
1,000 characters per comment and 96 KiB in total. The document purge removes
the discussion. Export, copy, restore and sharing do not copy comments.

In a Workspace, a share made or last confirmed before its creator's current
membership began stays dead until a manager confirms it, even if the creator is
appointed manager again.

**Audit**: each document keeps an append-only, hash-chained list of
`{ seq, at, actor: { userId, via }, action, target, prevHash, hash }`. It holds
ids only; a share appears as a digest, never as its link. A change and its
event are written together or not at all. Events that reading alone can add
(`export`, `share.open`) are recorded once per user, action and target a day,
1,000 per document in all, followed by one `audit.capped` event. A request that
changes nothing (the same grant or visibility again, confirming a share the
caller already stands behind) records nothing. Real changes are not capped or
dropped: what bounds them is the `render` rate limit per subject.

## REST API

Every route needs an AgentKit bearer with the render grant (until the
`ak-render:docs.*` OAuth scopes of ADR 0006 R5 exist) and a user account: a
license-only credential and a free-tier OAuth account are refused
`DOC_FORBIDDEN` before any lookup. Reads count against the `validate` rate
limit, writes against `render`, per subject. Bodies are JSON, at most 1 MiB.

| Route | Does |
| --- | --- |
| `POST /v1/documents` | Create: `{ spec, summary?, workspaceId?, visibility?, idempotencyKey? }` → `201 { ok, document, revision }` |
| `GET /v1/documents?workspaceId=&limit=&cursor=&deleted=true` | List your own documents, or those you can see in a Workspace: metadata only, newest created first; `nextCursor` while more remain |
| `POST /v1/documents/import` | Import an export bundle as a new document: `{ bundle, workspaceId?, idempotencyKey? }` → `201` |
| `GET /v1/documents/:id?revision=&spec=1&blocks=a,b` | Metadata, the revision (head by default), its outline; the spec with `spec=1`; with `blocks`, only those blocks and the datasets they use |
| `POST /v1/documents/:id/revisions` | Write: `{ baseRevision, ops \| spec, summary?, idempotencyKey? }` → `201 { ok, document, revision }` |
| `GET /v1/documents/:id/revisions?limit=&cursor=` | History, newest first |
| `GET /v1/documents/:id/reviews` | Read slide or layer comments with a document grant |
| `POST /v1/documents/:id/reviews` | `{ baseRevision, slideId, text, idempotencyKey? }` → `201`, no new revision. Use `layerId` for Canvas |
| `POST /v1/documents/:id/presence?canvas=1` | Record recent activity for this Canvas and return the count, head revision, role, export permission and comment count |
| `GET /v1/documents/:id/diff?from=&to=` | `{ from, to, ops, changedBlocks, changedFrame, blocks }`; defaults to head−1 → head |
| `POST /v1/documents/:id/restore` | `{ baseRevision, revision, blocks?, summary?, idempotencyKey? }`: append a revision whose body is `revision`'s, or with `blocks` one that changes only those |
| `GET /v1/documents/:id/export` | `{ ok, bundle }`, an `ak-render.document-export/v1` bundle |
| `DELETE /v1/documents/:id` | Soft delete: `{ ok, document, purgeAfter }` |
| `POST /v1/documents/:id/undelete` | Undo a delete inside the restore window |
| `POST /v1/documents/:id/transfer` | `{ owner: { kind: personal \| workspace, workspaceId? }, confirm: true }` |
| `POST /v1/documents/:id/visibility` | `{ visibility, confirm: true }`, Workspace documents only |
| `GET /v1/documents/:id/grants` | `{ grants, managers }` |
| `POST /v1/documents/:id/grants` | `{ userId, role: viewer \| reviewer \| editor, confirm: true }` |
| `DELETE /v1/documents/:id/grants/:userId` | Revoke a grant |
| `POST /v1/documents/:id/managers` | `{ userId, confirm: true }`: a Workspace Admin appoints a manager, where policy allows |
| `GET /v1/documents/:id/shares` | List link shares |
| `POST /v1/documents/:id/shares` | `{ revision?, expiresInDays?, confirm: true }` → `201 { share }` |
| `GET /v1/documents/:id/shares/:shareId` | Open a share for one revision. A page returns spec and outline. A deck returns audience HTML |
| `POST /v1/documents/:id/shares/:shareId/confirm` | `{ confirm: true }`, after a transfer or after its creator rejoined |
| `DELETE /v1/documents/:id/shares/:shareId` | Revoke a share |
| `GET /v1/documents/:id/audit?limit=&cursor=` | Audit events, newest first |

### Writing at a revision

Send the head you last read as `baseRevision`. If the document moved on, the
answer is `409`:

```json
{ "ok": false, "code": "DOC_CONFLICT", "message": "…", "currentRevision": 7,
  "changedBlocks": ["revenue-chart"] }
```

`changedBlocks` names top-level blocks. When blocks inside them changed (in a
section, tabs or another container), `changedNested` names those too.
`changedFrame: true` is added when the title, theme or another field outside `blocks` changed too.
Nothing is written. Re-read the document (`GET …?spec=1`), re-apply your
change against `currentRevision` and send it again. There is no silent merge
and no last-writer-wins. Two writers at the same base get one commit and one
conflict.

`ops` are RFC 6902 operations; a path may start with `/blocks/@<id>` to
address a block by its id at any depth, exactly as the `patch` tool does.
Operations apply all-or-nothing.

`idempotencyKey` (up to 128 characters) replays the first answer to the same
request for 24 hours; the same key with a different request is
`DOC_BAD_REQUEST`. Each document remembers its last 64 keys, and each owner its
last 64 create or import keys (in a Workspace, 64 for each member). A replayed
create returns the document even after it was transferred, and lists it again
if the listing was lost. If a create or import answers `DOC_UNAVAILABLE` saying
the document may have been created, check the list before retrying without a
key; the slot held for it is freed after 10 minutes if nothing committed.

### Reading and restoring single blocks

`blocks` takes 1 to 50 block ids at any depth (a deck: slide, object or group
ids). An outline key such as `#2` names that top-level block. An unknown id is
`DOC_NOT_FOUND`.

A restore with `blocks` brings those blocks back as `revision` had them,
everything inside them included, and changes nothing else. The ids and `#n`
keys name blocks as that revision reads them (`get` with `revision`), not as the
head does. A block still in the document stays where it is; a removed one goes
back beside its old neighbours. A written `id` follows its block; a block
without one is followed by its content, and when it cannot be told whether it
was removed or rewritten the restore is refused (`DOC_REJECTED`) and nothing is
written. A block that was added after `revision` is not in it and is refused. A
missing dataset or asset the block uses comes back with it. A changed dataset
comes back only when no other block reads it; otherwise it stays, and the answer
lists it in `keptDatasets`. A changed asset always stays and is listed in
`keptAssets`. Deck locks apply as they do to any restore.

### Diff

The diff is an RFC 6902 patch from `from` to `to` that addresses blocks by
`/blocks/@<id>` when every top-level block has a unique id, and otherwise
replaces the `blocks` list. It is checked by applying it before it is returned,
and it carries ids, paths and values, never HTML. `from=0&to=1` gives the
first revision as one `replace` of the whole spec. Beside the patch, `blocks`
lists each added, removed, changed or moved block, nested ones included, as
`{ id, type, kind, fields? }`.

### Restore and Undo

Restore appends a revision whose `specHash` is the earlier revision's
(`kind: restore`, `restoredFrom`). History is never rewritten and the body is
reused, so a restore stores no new bytes. Undo is a restore of
`baseRevision − 1`: the MCP tool's `undo` action does it in one call.

### Export and import

```json
{ "schema": "ak-render.document-export/v1",
  "document": { "documentId", "title", "createdAt", "updatedAt", "headRevision" },
  "revisions": [{ "revision", "baseRevision", "at", "summary", "specHash", "specBytes",
                  "kind", "restoredFrom?", "changedBlocks", "changedFrame", "via" }],
  "bodies": { "sha256:<hex>": <Page Spec> } }
```

An export holds at most 8 MiB of spec bodies. No user id is in it. Any body
can be saved as a `.json` file and compiled locally. Import always creates a
new `documentId`: each revision becomes a `kind: import` revision in order,
and each body is checked against its hash and compiled again. An import
carries at most 100 revisions.

## Remote MCP tool

Where documents are on, `/mcp` lists one more tool, `document`, with an
`action`: `create`, `list`, `get`, `patch`, `history`, `diff`, `restore`,
`undo`, `export`, `import` (`workspaceId` on `create`, `list` and `import`). It runs the same service functions as the REST
routes and answers the same bodies; a refusal is a tool error whose text is
the refusal. Revisions it writes record `actor.via: agent`. Delete and
undelete stay on REST, because ADR 0006 keeps management actions away from
agent tools. Its result contract is `document: 1` in
[`schema/mcp-capabilities.json`](../schema/mcp-capabilities.json), under the
`remoteDocuments` surface. Both production and staging report its hash at
`GET /v1/version`. A deployment with documents switched off reports the
`remote` hash.

## Errors

| Code | Status | Meaning |
| --- | --- | --- |
| `DOC_BAD_REQUEST` | 400 | A malformed argument, or an idempotency key reused for another request |
| `DOC_FORBIDDEN` | 403 | No user (license-only), free tier, or (`reason`) `role`, `scope`, `policy`, `not_member`, `metadata_only`, `agent_not_allowed` |
| `DOC_NOT_FOUND` | 404 | No such document, revision, grant or share; also every document the caller cannot read |
| `DOC_CONFLICT` | 409 | `baseRevision` is not the head; carries `currentRevision` and `changedBlocks` |
| `DOC_REJECTED` | 422 | The write does not apply, validate or compile; carries `diagnostics` |
| `DOC_QUOTA` | 413 / 429 | A size quota (413) or a count quota (429) |
| `DOC_UNAVAILABLE` | 503 | Storage or the index is unavailable, documents are enabled but not bound, or (`reason`) `workspace_membership_unconfigured` / `workspace_membership_unknown` |

Authentication and rate-limit refusals keep the shared failure envelope of the
other routes (`UNAUTHENTICATED`, `RATE_LIMITED`, …).

## Quotas and retention

Defaults set by #297 (ADR 0006 owner decision 5), in `DOCUMENT_LIMITS`:

| Limit | Default |
| --- | --- |
| Spec of one revision (canonical JSON) | 1 MiB |
| Documents per owner, Personal or Workspace (deleted ones count until purged) | 100 |
| Grants, live link shares per document | 50, 20 |
| Stored spec bytes per owner (unique bodies) | 50 MiB |
| Revisions per document | 1,000 |
| Revisions per import | 100 |
| Export size (spec bodies) | 8 MiB |
| Summary, title | 200 characters |
| Writes and reads | the existing `render` and `validate` per-subject rate limits |

Delete is soft. A deleted document answers `DOC_NOT_FOUND`, shows in
`list?deleted=true` and can be undeleted for 30 days; after that an undelete
answers `DOC_NOT_FOUND`, whether or not the purge has run. The document's own
alarm purges its R2 bodies, its storage and its index entry (ADR 0006 owner
decision 4). Revisions are never deleted while a document lives.

## Storage

ADR 0006 storage option B:

- **`DocumentObject`** (binding `DOCUMENTS`), one SQLite-backed Durable Object
  per document, named by its id: `meta` (the head), `rev:<n>` (one immutable
  revision record each), `idem` (remembered keys) and the audit chain
  (`audit-head`, `audit:<n>`, `audit-readers`), and `index-pending` while an
  owner index is behind or bodies await a commit. A change, that record and
  the alarm that will pay it are committed together, before any call to an
  owner index, so an eviction at any point is repaired by the alarm; the alarm
  is only ever moved earlier by a request, never ahead of a purge retry, and is
  put back when someone with access addresses a document without the one it
  needs. Grants, managers and shares are part of `meta`. Every mutating call runs
  under one in-object mutex, so the `baseRevision` check and the commit are
  atomic.
- **`DocumentOwnerObject`** (binding `DOCUMENT_OWNERS`), one per owner, named
  by a SHA-256 digest of the owner scope: the listing index, the
  per-owner quotas and create idempotency keys. ADR 0006 owner question 6 left
  the index to #297; a per-scope Durable Object was chosen over D1 because the
  only query today is "this owner's documents, newest first", it needs no new
  database or cross-store transaction, and the quota check is atomic in the
  same object. D1 stays the option if the dashboard (#299) needs search beyond
  title and dates.
- **`DOCUMENT_BODIES`**, a private R2 bucket of spec bodies at
  `doc/<documentId>/spec/<sha256>.json`, written create-only and read back
  (hash checked) before the head moves. It has no lifecycle rule: bodies live
  as long as their document.

Nothing logs a spec, a title or a token; failure events carry only the route
pattern (`/v1/documents/:id`).

## Migrations, backup and rollback

Ownership added no Durable Object class or migration. The new `meta` fields are
optional and `schema` stays `1`: a document stored earlier reads as its owner's
restricted document with no grants, and its audit chain starts with its next
change. Rolling back to the Personal-only build keeps all data and fails
closed: Workspace documents answer as missing there, and grants and shares are
ignored. Changes made by that build are not audited, and when it purges a
deleted document it leaves that document's audit events (`audit:<n>`,
`audit-head`, which hold user ids) in storage with nothing to remove them later.
The supported rollback is therefore switching the feature off (step 1 below),
not redeploying that build.

The document classes are added by the Durable Object migration
`v3-documents` (`new_sqlite_classes: DocumentObject, DocumentOwnerObject`).
Both the top level (production) and `env.staging` declare the same sequence.
Each environment applies its own migrations. The two live tags remain
unchanged. Stored records carry `schema: 1`. Future versions need readers
that preserve existing records.

Before applying a migration, follow the
[Worker setup](../apps/cloud/README.md#deployment). Bind `DOCUMENT_BODIES`
to `ak-render-documents` in production or `ak-render-documents-staging` in
staging. Keep the bucket private and free of age-based deletion rules.

1. Note the deployed build (`GET /v1/version` → `build`). After the
   migration that build can be redeployed only as step 2 of the rollback
   below allows.
2. Nothing to back up for the first apply: the classes are new and hold no
   data. For a later migration that changes stored records, export each
   document first (`GET /v1/documents/:id/export`); spec bodies are immutable
   in R2 and need no copy.

**Rollback**, in order of reach:

1. Switch the feature off: remove `DOCUMENTS_ENABLED` (or set it to anything
   but `1`) and redeploy. Routes answer 404 and the tool is unlisted; every
   document, revision and body stays stored.
   This is the safe rollback: it needs no other build and loses nothing.
2. Redeploy an older build only if it still exports `DocumentObject` and
   `DocumentOwnerObject` (the real classes or stubs with the same names).
   Once the `v3-documents` migration has run, Cloudflare refuses a deploy
   whose Worker no longer exports a class that a migration created, unless
   that deploy carries a `deleted_classes` migration, which is step 3. A
   build that exports both classes keeps their storage, and re-binding them
   later finds it again. A build from before this feature does not export
   them, so it cannot be deployed to an environment where the migration ran.
3. Deleting the classes (a `deleted_classes` migration) **destroys** every
   document's head and history. Do it only after exporting what must be kept,
   and only on the owner's decision. Then empty the bodies bucket
   (`wrangler r2 object delete`, or delete the bucket).

Scheduled export of heads, logs and audit to R2 (ADR 0006 "Backup") is not
implemented yet; until it is, a document's export bundle is its backup.

## Deployment checks

Wrangler creates the two Durable Object classes on the first deployment of
`v3-documents` in each environment. Use `--env staging` for the staging
Worker. A branch deploy replaces the staging build until the next `dev` deploy.

Run the following checks without a bearer. For staging, set `BASE` to the
staging Worker's own `workers.dev` origin.

```bash
BASE=https://render.agentkit.best
curl -s "$BASE/v1/version" | jq '.tools | index("document")'   # a number, not null
curl -s -o /dev/null -w '%{http_code}\n' "$BASE/v1/documents"   # 401
```

With a bearer, create a document, write at revision 1 twice (the second
answers `DOC_CONFLICT`), restore, diff and export it, and check a second
account's bearer answers `DOC_NOT_FOUND` for the first account's id.

## Not yet implemented

- The dashboard (#299) and break-glass (#300).
- Admin transfer of ownership (an Admin can appoint a manager, who can then
  manage it), and moving a document directly between two Workspaces.
- A Workspace policy from AgentKit: until it sends one, a restricted Workspace
  document whose last manager leaves stays unmanageable.
- A list of Personal documents shared with you: a grantee needs the document id.
- The `ak-render:docs.read|write|share` OAuth scopes (ADR 0006 R5): documents
  use the `render` and `share` grants meanwhile.
- `preview` (a document-bound artifact that re-checks `authorize` on every
  read).
- Scheduled backup export of heads, logs and audit to R2.

For documents kept as files in a local folder, see [document editing](document-editing.md).
