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
a control character are refused when typed or pasted. With JavaScript off, and in
print and Read mode until the copy differs from the file as opened, the compiled
page is what shows. After an edit, Read mode shows the editor read-only. After a
save in an open tab, print shows that read-only view too, because the compiled
page is behind the file; changed inspector blocks print as summaries until the
saved file is reopened.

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
history store `spec.assets` media once, by content: the same bytes under any id,
in any number of drafts and snapshots, are kept once and referenced from each
(see [Drafts and history](#drafts-and-history)). They key the stored base64
itself rather than trusting `sha256`, because a draft may hold an entry that
`validate` would still refuse.
The helpers are `assetDigest` and `contentAssetId` in
`src/spec/embedded-assets.ts`; `sha256Bytes` (`src/spec/sha256.ts`) is
synchronous and dependency-free, so the compiler, a Worker and a page opened
from `file://` compute the same digest.

**Guards.** Deleting a block that an action elsewhere targets (a button that
expands a section) is refused with the reason; so is a copy that would leave a
target naming nothing. Viewer state (a filter chosen in a locked control, a
tab opened while reading) is never written into the spec: the saved spec only
changes through edits.

### Drafts and history

An editable page also carries its document identity (`#ak-edit-document`,
`{"id":"doc-…"}`): by default an id derived from the spec's content, or the
`documentId` compile option when a saved document is emitted again, so its
drafts and history follow it. Drafts and snapshots live in the browser
(IndexedDB, database `ak-render-documents`), never in the file, and nothing in
them reaches the network. The logic is browser-safe and unit-tested in
`src/document/` (`local-history.ts`, `draft-controller.ts`, `block-diff.ts`);
`src/editor/runtime/history.js` is the page glue.

- **Undo** stays in the editor and ends with the tab.
- **Drafts.** About a second after the last change (`DRAFT_DELAY_MS`), and at
  least every `DRAFT_MAX_WAIT_MS` while changes never pause, the
  tab writes its own draft record, keyed by document id, file path and tab
  session, with the spec hash of the file it was made on and a checksum. The
  status line says *saving a draft*, *draft kept in this browser · the file is
  unchanged*, *not saved* (out of space, storage blocked, or another error,
  each with a hint to download a copy) or *unavailable* (the browser keeps no
  drafts; work stays in the tab). It never says the file was updated. Content
  with a problem to fix (an emptied required field) is kept as a draft too,
  marked `invalid`, so a crash never loses it; the status line and the
  recovery card say it needs a fix, and nothing saves, downloads or publishes
  it until it is fixed. Two tabs
  never overwrite each other: each keeps its own draft, and a
  `BroadcastChannel` makes both status lines say the file is being edited in
  another tab. When the page is hidden or closed, content not yet stored is
  also written synchronously to `localStorage` (`draft-journal.js`) and turned
  into a draft on the next open; the limits are in
  [the user guide](editable-html.md).
- **Recovery.** On open, drafts of the same document that hold work the file
  does not are offered in a card: from this file, from this file but made on an
  older version of it (stale base hash), or from another copy of the document
  at a different path. Files that merely share a name have different ids and
  never see each other's drafts. Nothing is applied until the person chooses
  Restore draft; Compare lists the differing blocks; Discard asks twice. A
  restored draft is written again under the new tab's key before the old
  record is removed. A record that fails its checksum is reported and left in
  place, never loaded or deleted.
- **Media, once.** Drafts and snapshots both keep media out of their records:
  strings of 128 characters or more that start with `data:`, and the base64
  `data` of each entry of the root `assets` map (referenced from blocks as
  `asset:<id>`), are stored once, by content, in an asset table and
  referenced by JSON Pointer. A draft rewritten after every pause in typing
  writes only the text around its media, a snapshot recovers its media after
  the document deleted it, and history never enters compiler input. Assets
  are written before the record that names them, so an interrupted write
  never leaves a draft or snapshot without its media; a record whose media
  is missing is reported and left in place.
- **Reclaiming media.** A file that no draft record and no snapshot record
  names any more (the draft was rewritten without it, or discarded) is
  removed by `reclaimMedia` (`src/document/media-reclaim.ts`), when an
  editable page opens and whenever the person chooses **Free space** in
  History. The cleanup on open (`reclaimMediaIfDue`) runs at most once a day
  for the origin: it records when it last finished in the asset table
  (`~reclaimed-at`), because its scan holds the media lock and the autosave of
  every other tab waits for it. A refused or failed cleanup is not recorded,
  so the next open tries again. The asset table is shared by every document in the browser, so the scan
  covers every draft and snapshot of every document, and any asset key found
  anywhere in a record counts, even inside a longer string, so a record that
  fails its checksum still keeps its media. Named snapshots and their media are never removed, and no record
  is ever deleted here. Every media writer (a draft write, a snapshot) stores
  its media and adds the record that names them while holding the cross-tab
  media lock (`ak-render-media`, Web Locks); cleanup holds the same lock, so
  no tab can start using a file between the scan and the delete. Before it
  deletes, cleanup raises a counter in the asset table (`~epoch`); a tab that
  sees it change forgets which media it believed were stored and writes them
  again, so an undo that brings an image back never names a removed file.
  Files are deleted one at a time: a cleanup cut short leaves only unused
  files behind, and the next run finishes. Where the browser has no Web
  Locks, cleanup refuses (`NO_LOCK`) instead of risking another tab's work.
  The database is at version 2 (`src/editor/runtime/idb-backend.js`): a page
  built with a runtime from before the media lock opens at version 1, gets a
  `VersionError`, and keeps its drafts in the tab only, so it never writes
  media the cleanup cannot see. The upgrade from version 1 keeps every
  record.
  The History panel says how many images or files drafts and snapshots keep,
  their size, how much of it nothing uses, and what **Free space** removes.
- **Snapshots.** History saves a named snapshot: an immutable revision with
  its parent, `specHash` content hash, actor and time (`RevisionMeta`). The
  head check and the write run under one cross-tab lock (Web Locks), so a
  snapshot on a head that moved (another tab saved one) is refused with
  `REVISION_CONFLICT` and the panel saves it again after the new head;
  identical content writes nothing. Where no lock exists, or an imported
  history adds a sibling, history can fork: `listSnapshots` returns every
  `heads` entry, and the panel says how many branches there are, marks the
  latest snapshot of each, and compares any branch with the newest one.
  Either branch restores. Snapshots are never changed or pruned
  automatically.
- **Diff and restore.** Compare diffs by stable block id (`diffSpecs`): added,
  removed, changed (with the fields) and moved blocks, plus page-level keys.
  Restore first keeps what is open as a snapshot, then records the restored
  content as a new revision on top of the head, and loads it into the editor.
  "File on disk" compares with and restores the file's own content the same
  way. The panel shows how much of the browser's storage is in use and whether
  the browser may evict it.

`window.akEditor.history()` reports the draft state, `flushDraft()` writes a
pending draft now and `media()` reports the stored media (after the cleanup on
open), for tests and hosts.

### Save and export

`compileEditable(spec, options)` (and the CLI's `--editable`) is
`compile(spec, { editable: true })` plus the compiler's own browser bundle,
carried inert (`<script type="text/plain" id="ak-edit-compiler">`) and run under
the page's script nonce the first time the page saves or exports. Every file
the page writes is compiled fresh from the current, validated spec by the same
code as the CLI, never serialized from the live editor DOM, so it is
byte-identical to what Node would write. `pnpm build` writes the bundle to
`dist/editor/editor-compiler.bundle.js` (`scripts/generate-editor-compiler.mjs`);
it is not committed, so a compiler change never needs a regenerated file. The
code that draws [canvas frames](canvas-bridge.md) follows the compiler in the
same file and is carried only by a page that has a `canvas-frame` block. A
page from plain `compile(..., { editable: true })` carries no compiler: it
edits, keeps drafts and history, and offers Download copy (the spec) but no
Save. A theme passed as an option is kept in `#ak-edit-document` so the page
recompiles with it, and so are the presets of its theme that are not built in
(a `--theme-file`, a user or project preset): as typed theme data (`themes`,
the preset fields without file path or origin, never CSS), which the in-page
compiler validates like a preset file and adds to its catalog, so a branded
page saves and exports exactly as the CLI compiles it. Local model and
point-cloud files are not available in the page.

The compiler bundle is the largest part of such a page. Measured for a
one-block spec: 106 KB as an ordinary page, 605 KB editable without the
compiler, 4,054 KB with it (the bundle is 3,449 KB, about 2 MB of it the 3D
block's runtime and outline fonts). It is carried as inert text, so a reader
pays only for the bytes: in Chromium the page's `load` moved from about 64 ms
to 127 ms, and the first Save evaluates the bundle in about 22 ms. It is not
compressed (decompressing would tie the page's bytes to a zlib version and
break determinism) or split per page (a 3D block restored from history or a
draft would then fail to save). Per the principles in `AGENTS.md` there is no
size budget.

| Action | What happens |
| --- | --- |
| Save (`Mod-S`) | With the File System Access API: the first save asks which file to write (confirmed by the person), checks write permission, and reads the file first. If it is not the editable page this tab opened or last saved (same document id and content hash), it asks before overwriting (Overwrite, Save as new, Cancel; Cancel has the focus, and Escape, Close or a click outside the menu also cancel). A second Save or export while one runs says so instead of doing nothing. Later saves reuse the confirmed file. Without the API, or when permission is refused or revoked, it downloads the updated editable page under the file's name and says it is in the downloads folder. Drafts are separate: a successful save makes the saved content the new baseline, and the draft goes once it matches. |
| Save As | Writes an independent document with a new document id, so it shares no drafts or history with the original. The tab keeps editing the original. |
| Export editable | Downloads `<name>-editable.html`: the current spec, its media and the editor, same document id. History is off by default; ticking it shows a warning that snapshots can hold text and media that were deleted or never published. Included snapshots (`ak-history/1`, with their media) are imported into the browser's history when the copy opens, after each one verifies its content hash with its own media. |
| Export published | Downloads `<name>-published.html`, compiled without `editable`: no editor, source, compiler, document id, drafts, history or local paths, and nothing is uploaded. It is the page the CLI would compile from the same spec. |

Not yet: saving to a document store, regenerating the page in place, nested
lists, editing list titles and quote citations, editing opaque blocks, and
review comments anchored to block ids.
