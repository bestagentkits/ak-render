# Editing a saved document with revisions

A document is a Page Spec file plus its revision history, kept in one folder. A person and an agent can both change it, and a write made on an old revision is refused instead of overwriting the other's work. The same rules serve `ak-render document` and the local MCP `document` tool; action names and `DOC_*` refusals follow the hosted tool described in [documents](documents.md); arguments and answers [differ in places](#differences-from-the-hosted-tool). The storage format belongs to `src/document/file-store.ts`, the rules to `src/document/document-service.ts`.

## Where it runs

- CLI: `ak-render document <action> ... --root <dir>`. The root defaults to `AK_RENDER_DOCUMENTS_DIR`, then the current directory. Add `--actor agent` when an agent drives it.
- MCP: start `ak-render mcp` with `AK_RENDER_DOCUMENTS_DIR=<dir>`. Without it the `document` tool is not listed. Every path stays inside that folder, hidden names are refused, and nothing is uploaded or published.

## Example

An agent drafts `report.yaml`. It reads the outline (revision 1), a person then rewrites the conclusion (revision 2), and the agent's chart update, still based on revision 1, arrives late.

```sh
ak-render document outline report.yaml --root reports --actor agent
# doc-… revision 1: Quarterly report
#   intro (hero) Quarterly report
#   revenue-chart (chart) Revenue
#   conclusion (text) Draft conclusion.

ak-render document patch report.yaml '[{"op":"replace","path":"/blocks/@conclusion/text","value":"Approved by Lan."}]' --base 1 --root reports

ak-render document patch report.yaml '[{"op":"replace","path":"/blocks/@revenue-chart/title","value":"Revenue, FY26"}]' --base 1 --root reports --actor agent
# DOC_CONFLICT: baseRevision 1 is not the head 2; nothing was written.
# changed blocks: conclusion
# next: ak-render document read <id> --block revenue-chart,conclusion --root <dir>

ak-render document read report.yaml --block revenue-chart,conclusion --root reports
ak-render document patch report.yaml '[{"op":"replace","path":"/blocks/@revenue-chart/title","value":"Revenue, FY26"}]' --base 2 --root reports --actor agent
ak-render document diff report.yaml --from 2 --to 3 --root reports
```

Windows PowerShell 5.1 (and PowerShell before 7.3) drops the double quotes
inside inline JSON on its way to a program. There, put the operations in a file
and pass its name.

A printed command whose path holds `$`, a backtick, `%` or a curly double quote
has no form that PowerShell and cmd both read on Windows. It is then written for
PowerShell and labelled `(PowerShell only)`, or `"shell": "powershell"` in JSON.

Revision 3 differs from revision 2 only in the chart title. The person's conclusion and all three revisions remain. The tool call for the same edit is `{"action":"patch","documentId":"…","baseRevision":2,"ops":[…]}`.

## Rules

- `get` answers an outline (`key`, `type`, short `text`); `blocks` reads those blocks and the datasets they use; `includeSpec` reads everything. No answer holds HTML or binary data.
- `restore` with `blocks` (CLI `--block <id,...>`) brings back only those blocks, everything inside them included, and leaves every other edit. A block still there stays in place; a removed one goes back beside its old neighbours. Ids are the ones the named revision answers with; one it does not have is refused (`DOC_NOT_FOUND`). A block without a written `id` is followed by its content, and when it cannot be told whether it was removed or rewritten the restore is refused (`DOC_REJECTED`) with nothing written. A changed dataset that other blocks also read is left as it is and listed in `keptDatasets`; a changed asset is always left and listed in `keptAssets`. Confirmation, stale bases and deck locks work as in a whole restore. `undo` takes no `blocks`.
- A patch applies completely or not at all. A failed operation or an invalid result is `DOC_REJECTED` and writes no revision.
- A conflict lists `changedBlocks` (including blocks whose data changed), `changedDatasets`, and in `overlap` the blocks your edit reaches that someone else also changed. Read them before writing again.
- A block keeps its id when another program edits the file, or a whole spec arrives without ids, as long as its content still identifies it.
- A save keeps the file's comments and layout where it can. When it cannot (anchors and aliases, for one), the reply carries `layout.preserved: false` and `layout.backup`, the path of the old file inside the folder; the CLI also warns on stderr.
- Revision numbers never move. A damaged older record leaves a gap. A record over 32 MB counts as damaged.
- A repair the filesystem refuses (rewriting an `id` file, moving a stray file, following a renamed document) is left for a later read and does not stop reading. A save whose own writes fail still reports the failure.
- A renamed file keeps its history only when exactly one new file and exactly one history without a file in that folder match, from YAML to JSON too; a file moved to another folder is never followed. Otherwise the file gets its own new id, and `get` and `list` keep a `note` saying why (naming at most three files and a count) for as long as a history it concerns has no file. A neighbour that cannot be read and could be the renamed file is named in that note, never its contents. The note is kept in `.ak-docs/unlinked.json`; it decides nothing, and may be deleted. Equal content is never proof: a file with its own history that holds what the missing one last did, or one that was already in the folder beside it (as far as the running Studio or server has seen), leaves it unfollowed. A file that could ever have been more than one of two matches is remembered in the history (`ambiguous`): no file is taken for it again until its own file is back.
- A spec file that was deleted, or edited by hand so that it no longer validates, makes `get` answer from the history with `file` and `warning`. `patch` and `undo` are refused (`DOC_FILE_MISSING`, `DOC_FILE_INVALID`). A confirmed `restore` writes the file again and keeps the replaced bytes as a backup, named in `replaced.backup`. When a link or a folder stands where the file was, the refusal says so and offers no restore, because it cannot work: remove or move that first.
- `export` of an invalid or missing file is refused (`DOC_FILE_INVALID`, `DOC_FILE_MISSING`) and names the last good revision. Naming a revision exports that one, with `file` and `warning` in the reply. The same holds for `docs export --revision` and for Studio, which offers the saved versions.
- A keyed edit that changes nothing, sent on an old revision while the file is invalid, is `DOC_FILE_INVALID`. A true replay of a saved edit answers as before and says `file: "invalid"`.
- `unchanged: true` means the file on disk was not written.
- A new document never writes into an existing history. An id that has one, deleted or not, is refused (`DOC_BAD_REQUEST`, with a message starting `ALREADY_EXISTS`); a file in the way that is not a document is named, without that prefix. When only the file name's history is taken, the new file is `<id>-2.yaml`. An exported copy holds no name once AK Render has seen it missing (any `list`, `get` or Studio look at the folder): a new file, a create or a rename there then starts clean, and the copy's history is moved to `.ak-docs/retired/`. A file that lands on the name before that keeps the copy's history, or takes a missing document's history when it holds that document and its bytes differ from the export. A deleted document's name stays held, and the refusal says how to bring its file back (`ak-render docs restore <path> <revision>`, which asks the person before `--overwrite` writes the file again).
- An argument the tool does not list is refused (`DOC_BAD_REQUEST`) and nothing is done.
- If the newest revision record cannot be read and the file has changed since the one before it, reads of the head and all writes are refused. Ask the person, then run `ak-render document recover <id> --root <dir> --confirm` (tool call `{"action":"recover","documentId":"…","confirm":true}`): the file as it is becomes a new revision, and the unreadable record is moved aside in the history, not deleted.
- `idempotencyKey` makes a retried write answer from the revision it saved (`replay: true`), from any process. A replay carries no diagnostics. When others have written since, it says `headMoved: true` and names `currentRevision` in place of `document.headRevision`; read the document before writing. The keys live in the history, so deleting `.ak-docs/` forgets them and a retried append is applied again. A retry that saved nothing is answered `ok` only while the head still holds what it asked for, and is a conflict otherwise.
- A block id is never given out twice, even after its block is removed.
- A document id that two histories claim, as after a folder with its `.ak-docs/` was copied, names neither: use the path, or the id `list` shows for each.
- The revision records say which document a history is. An `id` file that disagrees with them is kept under `damaged/` and rewritten. A history whose records name several documents, with no `id` file to choose, is opened by path only.
- `index.json` in a history caches what each revision holds, about 2 KB per revision of a 100-block document. Past 32 MB it is no longer written or updated, and saves read every revision again: slower, never wrong.
- `restore`, `undo`, `recover`, replacing the whole document (`spec`, or an operation on `""` or `/blocks`), overwriting an existing file and exporting an HTML reading copy need `confirm: true` (`--confirm`). Ask the person first; the flag records that answer, it does not verify it. The `next` call of a refusal never carries the flag; it is a read (`get`, `history` or `list`). Neither does a command suggested in a message or a Studio panel: running it asks first, and the person's answer is what adds the flag.
- `export` never replaces a document or anything in `.ak-docs/`, confirmed or not; that includes a spec file an earlier export wrote, which is a document too. A page is never written over an existing `.yaml`, `.yml` or `.json` file.
- `export` writes a file in the folder: `.yaml`/`.json` is the spec, `.html` is a clean page with no editor or history. Sending it anywhere is a separate, deliberate step.

## Differences from the hosted tool

| | Local (`ak-render document`, stdio MCP) | Hosted |
|---|---|---|
| Actions | `recover`; no `import`, no delete, no `list` with `deleted` | `import`, and `list` with `deleted`; no `recover` |
| `documentId` | a `doc-…` id or a file path; `create` may choose it | a `doc_…` id; `create` assigns it |
| Revisions as arguments | a number, or the store's `r-…` id | a number |
| Confirmation | `restore`, `undo`, whole-document `patch`, overwrite and HTML export need `confirm` | no `confirm` argument; `restore`, `undo` and a whole-`spec` patch run at once |
| `get` | outline with `key`, `type`, `text`, `in`; `blocks` reads named blocks; `query` belongs to `list` | metadata, outline of top-level blocks, `includeSpec`; `blocks` reads named blocks |
| `diff` | changed blocks and fields, no operations | JSON Patch `ops`, plus changed blocks and fields |
| File edited or deleted outside | `DOC_FILE_INVALID`, `DOC_FILE_MISSING` | no file, so no such codes |
| Changed blocks | nested blocks too, plus `changedDatasets` | `changedBlocks` holds top-level blocks; `diff` `blocks` and conflict `changedNested` add nested ones |
| Conflict | adds `changedDatasets`, `overlap`, `next` | `currentRevision`, `changedBlocks`, `changedFrame` |
| `export` | writes `out` in the folder | returns an export bundle |

A client that drives both should send `confirm` only to the local tool, whose schema declares it.

## Cost

`pnpm build && node benchmarks/document-edit-cost.mjs` compares the targeted flow with rewriting the whole spec. Its token figures are estimates (bytes divided by four), not measurements from a model.
