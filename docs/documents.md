# Persistent documents (experimental, staging only)

> **Status: experimental.** Persistent documents run only where the Worker has
> `DOCUMENTS_ENABLED=1` and its document bindings, which today is the staging
> environment (`env.staging` in [`apps/cloud/wrangler.jsonc`](../apps/cloud/wrangler.jsonc)).
> Production does not serve them: `/v1/documents` is a 404 there and `/mcp`
> does not list the `document` tool. Turning them on in production needs a
> production migration and deploy, which only the owner approves (#297).

A **document** is a Page Spec with a stable id and an append-only history of
immutable **revisions**. It is the cloud counterpart of a spec file you keep
editing, for agents and people who want history, compare, Undo and safe
concurrent edits. It is separate from the short-lived render artifacts (one
hour), shares (30 days by default) and durable report destinations, which keep
their own lifetimes and contracts.

The local document model (ids, revisions, the `DocumentStore` contract and
the editor projection) is in [document model](document-model.md).

Local compilation stays canonical and never needs this service
([ADR 0001](./adr/0001-page-spec-compiler-boundary.md) §5): every revision can
be exported as plain Page Spec JSON and compiled with `ak-render` offline.

The design, threat model and owner decisions are in
[ADR 0006](./adr/0006-persistent-collaborative-documents.md). This page
describes what is implemented (#297, first deliverable) and what is not.

## What is implemented

- Personal documents only: the owner is the AgentKit user behind the bearer.
  Workspace ownership, grants, visibility changes, transfer, the dashboard and
  break-glass belong to #298, #299 and #300.
- Create, read, list with a cursor, write by JSON Patch on `/blocks/@<id>`
  pointers (or a whole spec) at an explicit `baseRevision`, typed conflict
  answers, history, block-level diff, restore and Undo (both append a
  revision), export and import, soft delete with a 30-day restore window and a
  purge after it, quotas.
- The same operations over REST and the remote MCP `document` tool, behind one
  policy function (`authorizeDocument` in
  [`document-contract.ts`](../apps/cloud/src/document-contract.ts)).

## Model

```text
Document  { documentId, owner: { kind: personal }, visibility: restricted, title,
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

Every write is validated and compiled with the same compiler and budgets as
`POST /v1/render` before it commits; a write that does not compile never
becomes a revision.

## REST API

All routes need an AgentKit bearer with the render grant (until the
`ak-render:docs.*` OAuth scopes of ADR 0006 R5 exist) and a user account: a
license-only credential and a free-tier OAuth account are refused
`DOC_FORBIDDEN` before any lookup. Reads count against the `validate` rate
limit, writes against `render`, per subject. Bodies are JSON, at most 1 MiB.

| Route | Does |
| --- | --- |
| `POST /v1/documents` | Create: `{ spec, summary?, idempotencyKey? }` → `201 { ok, document, revision }` |
| `GET /v1/documents?limit=&cursor=&deleted=true` | List: metadata only, newest created first; `nextCursor` while more remain |
| `POST /v1/documents/import` | Import an export bundle as a new document: `{ bundle, idempotencyKey? }` → `201` |
| `GET /v1/documents/:id?revision=&spec=1` | Metadata, the revision (head by default), its outline; the spec with `spec=1` |
| `POST /v1/documents/:id/revisions` | Write: `{ baseRevision, ops \| spec, summary?, idempotencyKey? }` → `201 { ok, document, revision }` |
| `GET /v1/documents/:id/revisions?limit=&cursor=` | History, newest first |
| `GET /v1/documents/:id/diff?from=&to=` | `{ from, to, ops, changedBlocks, changedFrame }`; defaults to head−1 → head |
| `POST /v1/documents/:id/restore` | `{ baseRevision, revision, summary?, idempotencyKey? }`: append a revision whose body is `revision`'s |
| `GET /v1/documents/:id/export` | `{ ok, bundle }`, an `ak-render.document-export/v1` bundle |
| `DELETE /v1/documents/:id` | Soft delete: `{ ok, document, purgeAfter }` |
| `POST /v1/documents/:id/undelete` | Undo a delete inside the restore window |

### Writing at a revision

Send the head you last read as `baseRevision`. If the document moved on, the
answer is `409`:

```json
{ "ok": false, "code": "DOC_CONFLICT", "message": "…", "currentRevision": 7,
  "changedBlocks": ["revenue-chart"] }
```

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
last 64 create or import keys.

### Diff

The diff is an RFC 6902 patch from `from` to `to` that addresses blocks by
`/blocks/@<id>` when every top-level block has a unique id, and otherwise
replaces the `blocks` list. It is checked by applying it before it is returned,
and it carries ids, paths and values, never HTML. `from=0&to=1` gives the
first revision as one `replace` of the whole spec.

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
`undo`, `export`, `import`. It runs the same service functions as the REST
routes and answers the same bodies; a refusal is a tool error whose text is
the refusal. Revisions it writes record `actor.via: agent`. Delete and
undelete stay on REST, because ADR 0006 keeps management actions away from
agent tools. Its result contract is `document: 1` in
[`schema/mcp-capabilities.json`](../schema/mcp-capabilities.json), under the
`remoteDocuments` surface; `GET /v1/version` on a documents-enabled deployment
reports that surface's hash, and production keeps reporting `remote`.

## Errors

| Code | Status | Meaning |
| --- | --- | --- |
| `DOC_BAD_REQUEST` | 400 | A malformed argument, or an idempotency key reused for another request |
| `DOC_FORBIDDEN` | 403 | The credential has no user (license-only) or is on the free tier |
| `DOC_NOT_FOUND` | 404 | No such document or revision; also every document the caller does not own |
| `DOC_CONFLICT` | 409 | `baseRevision` is not the head; carries `currentRevision` and `changedBlocks` |
| `DOC_REJECTED` | 422 | The write does not apply, validate or compile; carries `diagnostics` |
| `DOC_QUOTA` | 413 / 429 | A size quota (413) or a count quota (429) |
| `DOC_UNAVAILABLE` | 503 | Storage or the index is unavailable, or documents are enabled but not bound |

Authentication and rate-limit refusals keep the shared failure envelope of the
other routes (`UNAUTHENTICATED`, `RATE_LIMITED`, …).

## Quotas and retention

Defaults set by #297 (ADR 0006 owner decision 5), in `DOCUMENT_LIMITS`:

| Limit | Default |
| --- | --- |
| Spec of one revision (canonical JSON) | 1 MiB |
| Documents per Personal owner (deleted ones count until purged) | 100 |
| Stored spec bytes per owner (unique bodies) | 50 MiB |
| Revisions per document | 1,000 |
| Revisions per import | 100 |
| Export size (spec bodies) | 8 MiB |
| Summary, title | 200 characters |
| Writes and reads | the existing `render` and `validate` per-subject rate limits |

Delete is soft. A deleted document answers `DOC_NOT_FOUND`, shows in
`list?deleted=true` and can be undeleted for 30 days. Then the document's own
alarm purges its R2 bodies, its storage and its index entry (ADR 0006 owner
decision 4). Revisions are never deleted while a document lives.

## Storage

ADR 0006 storage option B:

- **`DocumentObject`** (binding `DOCUMENTS`), one SQLite-backed Durable Object
  per document, named by its id: `meta` (the head), `rev:<n>` (one immutable
  revision record each) and `idem` (remembered keys). Every mutating call runs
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

The document classes are added by the Durable Object migration
`v3-documents` (`new_sqlite_classes: DocumentObject, DocumentOwnerObject`).
It is declared **only in `env.staging`**: an environment's `migrations` replace
the top level's, so the staging list repeats the two live tags unchanged. The
top-level (production) list is untouched. The stored records carry
`schema: 1`; a later change to them adds a reader for the new version rather
than rewriting stored records.

**Before applying it anywhere** (owner step for production):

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

## Staging

Resources: the R2 bucket `ak-render-documents-staging` (create it once with
`npx wrangler@4.147.0 r2 bucket create ak-render-documents-staging`) and the
two Durable Object classes, created by the `v3-documents` migration on the
first `npx wrangler@4.147.0 deploy --config apps/cloud/wrangler.jsonc --env staging`.
A deploy from a branch replaces the staging build until the next `dev` deploy.

Smoke check without a bearer:

```bash
BASE=https://ak-render-cloud-staging.<account>.workers.dev
curl -s "$BASE/v1/version" | jq '.tools | index("document")'   # a number, not null
curl -s -o /dev/null -w '%{http_code}\n' "$BASE/v1/documents"   # 401
```

With a bearer, create a document, write at revision 1 twice (the second
answers `DOC_CONFLICT`), restore, diff and export it, and check a second
account's bearer answers `DOC_NOT_FOUND` for the first account's id.

## Not yet implemented

- Workspace documents, roles, grants, visibility, transfer, link shares
  (#298); the dashboard (#299); break-glass (#300).
- The `ak-render:docs.read|write|share` OAuth scopes (ADR 0006 R5): documents
  use the render grant meanwhile.
- `preview` (a document-bound artifact that re-checks `authorize` on every
  read) and the per-document audit hash chain.
- Scheduled backup export of heads, logs and audit to R2.
- Production: no production bucket, class or flag exists.

For documents kept as files in a local folder, see [document editing](document-editing.md).
