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
spec with `copyWithFreshIds` (or `patch` with `stableIds`) and project again,
or add a locked entry with a new id and `source` naming the block it copies:
the merge copies that subtree with fresh nested ids and points targets inside
the copy at the copy (`copyBlockFresh`, `src/spec/block-references.ts`).

`projectSpec(spec, { inspector: inspectorTypes() })` also projects the types
configured in an inspector (below) as `widget` entries whose fields are all
the block's props but `id` and `type`. The merge keeps the original key order
and bytes when nothing changed, drops a prop the widget removed, and refuses a
widget that tries to carry child blocks. Validation then refuses invalid props
with their paths, as for any other edit.

## Authoring metadata

Every registered block type declares how an editor treats it
(`BlockModule.authoring` in `src/registry/block-module.ts`; the core types are
classified in `src/registry/authoring.ts`, and a test fails when a registered
type has no classification):

| Editing | Types | In the editor |
| --- | --- | --- |
| `direct` | headings, paragraphs, quotes, callouts, lists, checklists, tables, code, sections, dividers | typed into |
| `inspector` | KPI rows, stats, charts, timelines, steps, progress, key-value, alerts, images, video, audio, attachments | a preview, configured in a side panel |
| `opaque` | layouts, diagrams, 3D, interactive controls and every other type | a locked unit, kept byte for byte |

Each entry also has an insert-menu `category` (text, data, media, structure,
advanced), whether it is `insertable`, the `defaults` a new block starts from
(they validate on their own), and which props the inspector shows. A module
can carry its own `authoring`; otherwise the table applies; an unknown type is
opaque. `authoringOf` and `authoringCatalog` read it.
`editorManifest(registry)` turns it, with each type's existing prop schema,
into the insert menu and inspector controls an editable page embeds
(`#ak-edit-registry`), so a control always follows the prop it edits.
Identity, actions (`on`) and bindings (`bind`) never get a control, and a value
in a form the control does not edit (a chart series bound to a dataset field,
an icon) is shown as kept and never overwritten.

## Editable pages

`compile(spec, { editable: true })` (CLI: `ak-render spec.yaml --editable --out page.html`)
emits the same page plus two things: the spec with every block id written in,
as inert JSON (`#ak-edit-source`), and the block editor runtime with its
stylesheet. The editor bundles a pinned Tiptap (`src/editor/`, built by
`pnpm editor:generate`, checked by `pnpm editor:check`), so the page stays one
offline file under the same nonce-only policy. A page compiled without
`editable` carries none of it, byte for byte. A live preview frame
(`livePreview`) never carries the editor: `editable` is ignored there and the
compile result has a warning (`details.reason: "live-preview"`) saying so.

The page opens in **Read** mode, showing the compiled page. **Edit** replaces
it with the editor; **Review** shows the edited copy read-only and marks the
blocks that changed or are new, each with a label in the page's language
("Changed"/"New", Vietnamese "Đã đổi"/"Mới"). Link addresses with whitespace or
a control character are refused when typed or pasted. With JavaScript off, in
print, and in Read mode before any edit, the compiled page is what shows.

The editor opens on `projectBlocks` of the embedded spec and writes every
change back with `mergeProjection` (`src/document/projection-core.ts`, the part
of the projection that needs no compiler), then runs quick required-field
checks. The status line says whether the copy has no changes, unsaved changes
(kept in the tab) or needs a fix. **Download copy** saves the updated Page Spec
as `<title>.page.json`; compile it to get the updated page. `window.akEditor`
exposes `spec()`, `status()` and `setMode(mode)` for tests and hosts.

What the editor handles directly: the hero title and description, headings (type `## `
or `### `), paragraphs with bold, italic, code and links (`Mod-B`, `Mod-I`,
`Mod-K`), quotes, callouts, dividers, flat bulleted lists, checklists, code
blocks with a language, simple tables and sections. Type `/` on an empty line,
or use Insert, to add a block; Alt-Arrow moves a block, `Mod-Shift-D`
duplicates it and `Mod-Shift-Backspace` deletes it; undo and redo work across
all of them. Interface text follows the page language (English, Vietnamese).

The insert menu is generated from the registry and grouped by category; it
offers only insertable types, each with valid defaults. An inspector block
(KPI row, chart, timeline, image…) shows its rendered preview; **Edit**, a
double click or Enter opens the inspector beside the page (a bottom sheet on
narrow screens). Each field writes back as it changes: an invalid value is
marked on the field and named in the status line, and undo restores it. Every
other block shows as a locked preview and comes back unchanged; it can be
moved or duplicated (with fresh ids), and controls in it keep working.

**Images, audio, video and files.** Insert Image, Video, Audio or File
attachment asks for a local file. It is checked (type, actual content, size)
and stored in the spec's root `assets` as base64, and the block refers to it as
`asset:<id>`; nothing is uploaded or fetched. An image needs alt text, and new
audio or video a text description, before the copy can be downloaded. The
limits and formats are in [media policy](media-policy.md#embedded-files). A
file no longer used by any block is dropped from the downloaded copy. The
size and count caps are checked against the files the copy holds at the moment
a file is added, so files picked in quick succession cannot pass them together.

**Content hash of embedded files.** Each file the editor embeds records
`sha256`: the SHA-256 of its decoded bytes, as 64 lowercase hex digits. Its id
is derived from the same digest (`<kind>-<first 16 hex digits>`, for example
`image-3f2a…`), so picking the same file twice reuses one entry. In a spec
written by hand `sha256` is optional; when present, `validate` decodes the file
and refuses a digest that does not match, at `$.assets.<id>.sha256`. Drafts and
history store `spec.assets` media once, keyed by this digest (or by the digest
they compute when an entry has none), and keep a reference in each snapshot.
The helpers are `assetDigest` and `contentAssetId` in
`src/spec/embedded-assets.ts`; `sha256Bytes` (`src/spec/sha256.ts`) is
synchronous and dependency-free, so the compiler, a Worker and a page opened
from `file://` compute the same digest.

**Guards.** Deleting a block that an action elsewhere targets (a button that
expands a section) is refused with the reason; so is a copy that would leave a
target naming nothing. Viewer state (a filter chosen in a locked control, a
tab opened while reading) is never written into the spec: the saved spec only
changes through edits.

Not yet: saving to a document store, regenerating the page in place, nested
lists, editing list titles and quote citations, editing opaque blocks, and
review comments anchored to block ids.
