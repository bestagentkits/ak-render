# Document model

A document is a Page Spec that people and agents edit over time: it has a
stable id, a revision history and one storage contract shared by editable
HTML, a local studio and a cloud service (epic
[#216](https://github.com/bestagentkits/ak-render/issues/216)). The code lives
in `src/document/`; the library exports everything named here. The
hosted, staging-only document service is described in
[persistent documents](documents.md).

## What is authored, what is not

The spec is the only authored state. A save writes a spec, never an editor's
internal JSON. Transient view state (the editor mode, the focused block,
collapsed blocks, the scroll position) is `DocumentViewState`: it belongs to
one viewer, never reaches a store, and never changes a spec or a hash.
`viewStateOf(input)` cleans view state read from an untrusted place, such as
local storage, so restoring it cannot inject content.

## Identity and revisions

- `documentIdFrom(seed)` derives a document id (`doc-` and 14 base36
  characters) from a seed such as a file path. Keep the stored id once a
  document exists.
- Each save records a `RevisionMeta`: its id, the `parent` revision, the
  content `hash` (`specHash`, independent of key order and formatting), the
  `specVersion`, `migratedFrom` when the save upgraded an older spec, the
  `actor` (`person`, `agent` or `system`, with an optional name), the `at`
  timestamp and an optional `message`. A revision id is a hash of those
  fields, so it is the same in every store.

## The store contract

`DocumentStore` has three methods, all asynchronous so file, browser and cloud
adapters fit:

| Method | Result |
| --- | --- |
| `load(id, { revision? })` | The head, or the named revision, upgraded to the current schema; `migrated` lists the migrations applied, and `hash` is the hash of the spec as returned (it differs from `revision.hash`, the stored spec's hash, only when a migration ran on load). |
| `save({ id, spec, baseRevision, actor, at?, message? })` | A new revision on `baseRevision` (null creates the document). The same content as the head writes nothing and returns `unchanged: true`. |
| `revisions(id, { limit?, before? })` | Revision metadata, newest first, paged by `before`. `limit` defaults to 50 and clamps to 1–500; a limit that is not a finite number uses the default. |

Failures are typed, never thrown: `DOCUMENT_NOT_FOUND`, `REVISION_CONFLICT`
(the base is not the head; `head` carries the current revision, so the caller
re-reads and reapplies its edit instead of overwriting someone else's) and
`INVALID_DOCUMENT` (`diagnostics` hold the JSON path of each problem).

A save parses YAML or JSON text or takes parsed data, migrates it to the
current schema version, validates it like `validate`, and refuses an action
`target` that names no block (`brokenReferences`). Stored specs are copies, so
a caller mutating its object cannot change history.

`createMemoryDocumentStore({ clock?, migration? })` is the reference
implementation and the contract other adapters must pass.

## Schema migrations

Every stored revision holds a spec in the current schema version. A spec in
an older version is upgraded on save through the migration hook, and a revision
written by an older compiler is upgraded again when it loads; history is never
rewritten. The hook defaults to the compiler's own migrations
(`src/spec/migrate.ts`); `migrateDocumentSpec` runs the compiler's own
`migrateSpec` with the hook's migration list, so a spec the store refuses gets
the same diagnostics, at the same paths, as `validate`. `migrateDocumentSpec`
and `prepareDocumentSpec` expose the same steps to adapters.

## The editor projection

An editor edits a projection, not the spec. `projectSpec(spec)` first writes
every derived block id into the spec (`materializeIds`, so the compiled page
does not change), then returns one `ProjectedBlock` per block: hero, heading,
paragraph (`text`, `rich-text`), quote, callout, divider, list, checklist,
code, table and section (with its child blocks). Each holds only the fields the
editor may change. Every other block, and a list whose items carry badges or
citations, is a `locked` entry that names its whole subtree by id.

`applyProjection(base, blocks)` writes an edited projection back over the
materialized spec. Order and membership come from the projection, so insert,
move and delete are list edits; each block's content starts from the original
block with only its editable fields replaced, so a field the editor never sees
survives. A locked block is copied byte for byte. A prose field that reads the
same as before keeps the author's original value (`proseValue`, `sameProse`,
`spansOf` handle the string and typed-span forms). The write is refused, with
paths, when a locked id is unknown, an id appears twice, a field is invalid or
a target is left naming no block. To duplicate a locked block, copy it in the
spec with `copyWithFreshIds` (or `patch` with `stableIds`) and project again.
