# Local documents and Docs Studio

A folder of Page Specs is a set of documents with history. No account and no
network are involved: the files on disk are the source of truth.

## Filesystem layout

```
reports/
  q3.yaml                         the document: a Page Spec `ak-render` renders
  .ak-docs/
    lock                          held while a process writes (root only)
    lock.wait-*                   one per writer waiting its turn; gone once it has had it
    q3.yaml/
      revisions/00000001-r-….json one saved version each, never rewritten
      backup/<hash>.yaml          text a save replaced that history cannot rebuild
      index.json                  cache of what each version holds; safe to delete
      pending.json                only while a save is in progress
      id                          the document's id
      damaged/                    records moved aside by a recovery
  .ak-docs/unlinked.json          why a renamed file was not followed; safe to delete
```

- Commit `.ak-docs/` with the documents to share history, or ignore it to keep
  history on one machine. Deleting it removes history and nothing else.
- A save edits the text already in the file, so comments, key order, quoting and
  a byte order mark stay. When YAML cannot express an edit that way (for example through an
  alias), the file is rewritten, the earlier text goes to `backup/`, and the
  save says so (`preserved: false`).
- A file is listed when it has `version` and `blocks`. One with `blocks` alone
  is listed too, with the next step: add `version: 1` and `meta.title`. It can
  be edited as it is; a save adds only what the edit sets, never a language,
  title, theme or policy you did not write. Other YAML and JSON is left out.
- Opening a document never rewrites it. Block ids of a hand-written file are
  kept in history and written into the file by the next save.
- An edit made by another program becomes its own revision, so a save made on
  the older version is refused instead of overwriting it.
- A block keeps its id across outside edits only on clear evidence: the same
  content, words added or removed, or a fixed typo inside the same parent. A
  rewritten block gets a new id, so a pending edit by id is refused instead of
  landing on other content. A kept id does not mean a kept meaning: added or
  removed words include negations ("Do delete" to "Do not delete"), so read the
  block again before acting on it.
- A file that cannot be read (too large, a second YAML document, broken syntax)
  is listed as `unreadable` with the reason. Studio explains it, and a file that
  parses but has never validated, in place of the page, with the next step.
- A slide deck opens in the deck editor when Studio can draw it and save it
  back; see [Slide decks](#slide-decks).
- Only visible `.yaml`, `.yml` and `.json` files under the chosen folder are
  used. Links, hidden names and paths outside the folder are refused.

## Command line

```bash
ak-render docs create q3.yaml --title "Q3 report" --root reports
ak-render docs list --root reports --query q3
ak-render docs history q3.yaml --root reports
ak-render docs restore q3.yaml r-1a2b3c --root reports
ak-render docs export q3.yaml --root reports --out q3.html
ak-render docs export q3.yaml --root reports --out q3-edit.html --editable --history all
ak-render docs recover q3.yaml --root reports
ak-render docs import q3-edit.html q3-copy.yaml --root reports
ak-render docs studio reports
```

`--json` prints one object; a refusal carries `code`, `message` and, when one
is known, `remediation.command`. A published export (the default) has no
editor, source or history. `export --out` refuses any document of the folder and
anything inside `.ak-docs/`, and never writes a page over an existing `.yaml`,
`.yml` or `.json` file. An invalid or missing file is not exported unless
`--revision <id>` names a saved version. An editable export carries no history unless
`--history all` or a list of revision ids asks for it.

## Docs Studio

`ak-render docs studio [folder|file]` serves an app on `127.0.0.1` (port 4873;
`--port 0` picks a free one) and prints a private URL. Given a single file, it
can open only that file. It lists and searches documents, opens them in the
same editor an editable page carries, shows history with preview, changes and
restore, imports an editable page with its history, and exports. Press `/` to
search and use the arrow keys to move through the list. On a narrow screen the
header takes two rows: the list button and title, then the actions, with the
theme switch drawn as a half circle.

The app speaks English or Vietnamese, following the browser's language, with a
switch in the sidebar; new documents take that language. A file broken or
deleted by another program can be replaced with the **Replace file** button after
a confirmation. Export of such a file asks which saved version to use, starting
with the last good one. A link or folder standing where a file was has to be
removed or moved first.

The editor speaks the language of the document (`meta.locale`). For a document
that names none, a host may set the interface language with `locale` (for
example `"vi"`) in the `#ak-edit-host` marker it adds to the page; it is never
written into the document or its files.

A file that does not validate shows its first problems and how many there are,
and opens by itself once it is fixed. Large files are checked in the background.
The list looks eight folders deep, so the Studio refuses to create or rename a
document below that.

Saving on a version that is no longer current asks what to do: overwrite, keep
both, or cancel. Unsaved work stays as a draft in the browser.
Closing or reloading the tab asks first only while words are neither saved nor
stored as a draft. Words typed on an export copy whose history was set aside are
offered on the file now at that name: save them as a new file, download or
discard them.
A browser keeps drafts per address, so they belong to one port: start the Studio
on the same port to see them again. They follow a file renamed outside it.

The server answers only its own session URL, checks `Host` and `Origin`,
requires a session header for writes and loads nothing from the network. Do not
share the URL while it runs.

## Slide decks

To work with a deck on AK Cloud, see [Cloud decks](./cloud-docs-editing.md#slide-decks).
Opening a deck from a folder never uploads it.

A `kind: deck` file opens in the [deck editor](./slides.md#editing-in-the-browser),
served over the file itself: **Save** writes the YAML or JSON you have, keeping
comments, through the same revision checks as a page. No Studio-only format
exists. History, Preview, Changes and Restore are Studio's own.

- **Create** with New document, Kind **Slide deck**. **Search**, **Rename** and
  **Duplicate** work as for pages.
- **Files beside the deck.** A `model-3d` or `point-cloud-3d` block with a local
  `src` is read from the deck's folder and drawn in the editor; the source keeps
  the relative path. Moving or duplicating the deck into another folder copies
  those files (and the buffers and images a `.gltf` names) along, and any local
  image or media a block loads. A `src` the compiler reads is taken as written;
  anything the page loads is read as a URL. Files are copied, not moved, since
  other documents may use them. Files not found are named. A file already there
  with other content, a link on the way, a file in `.ak-docs/`, one that cannot
  be read or a path outside the folder refuses the whole action and writes
  nothing. A copy is at most 32 MiB a file, 128 MiB in all. Only the current
  version's files are carried, so Restore says first which files an older
  version draws and no longer finds. Moving the whole folder needs nothing.
- **Locks.** Taking a lock off in the editor and saving is your consent for that
  lock. A save or restore that overrides one you did not take off is refused.
- **Export** writes a published copy, an editable copy, a presenter copy
  (private: it holds notes), PowerPoint, PDF or a ZIP of one PNG per slide. Each
  is made by the code the command line uses, on the deck's folder, so the same
  source and compiler version give the same bytes as `ak-render deck.yaml`
  (with `--editable` or `--presenter`) and `ak-render export`. PDF and PNG need a
  browser installed on this computer. A deck with a widget that needs a file
  beside it has no editable copy, as `--editable` refuses it, and a 3D figure has
  no PowerPoint form.
- Duplicate or Move to another folder copies the files a deck draws beside
  itself, of the types that draw them. Any other name is reported as missing, and
  nothing is copied out of or into saved history or a version-control folder.
- A deck Studio cannot draw (for example a missing figure file) or cannot save
  (a read-only folder) shows a panel naming the commands that read, change and
  render it. A valid deck that cannot be drawn, in a folder that can be written,
  keeps History, Rename and Duplicate, so a restore can be undone there.

## Backup and recovery

- **Back up** by copying the folder, including `.ak-docs/`.
- **Undo a change**: `docs history`, then `docs restore`. A restore adds a
  revision; it removes nothing. A deck restore that would override a lock is
  refused, naming the locks; `--overwrite` accepts that.
- **Damaged history record**: nothing is changed on its own. `docs recover
  <path>` (or **Recover history** in Studio) records the file as a new revision
  and keeps the damaged record.
- **Damaged state file** (a move journal or pending-save note): it is moved into a
  `damaged/` folder, bytes intact. A history that cannot be read is reported
  `unreadable` for that document; the others keep working.
- **File deleted or broken by hand**: history is intact. Run
  `docs restore <path> <revision> --overwrite`.
- **Comments lost to a rewrite**: copy the text from `.ak-docs/<file>/backup/`.
- **Interrupted save** (crash or power loss): the next open finishes it, unless
  the file was edited since, in which case the edit wins. A save that failed
  with an error is never applied later.
- **Moved or renamed**: moving the whole folder keeps everything. A file renamed
  by hand keeps its history when it stays in the same folder with the same
  content; otherwise move `.ak-docs/<old name>/` to the new name. When two
  files hold that content, neither is taken for it, then or later: copy the one
  you mean onto the old name, or move the history by hand. A file
  that AK Render never saw beside the missing one cannot be told from a rename,
  for example an identical file never opened while Studio was closed: it takes
  the history and its browser draft, and the recovery card names the file the
  words were typed in.
- **A name a deleted file still holds**: create and rename refuse it and give
  the `docs restore` command. A deleted export copy holds nothing once AK Render
  has seen it missing; its history moves to `.ak-docs/retired/`. A file that
  lands on the name before that keeps the copy's history, or takes a missing
  document's when it holds that document and its bytes differ from the export.
- **`LOCKED`**: another process is writing. A lock left by a dead process is
  broken automatically.
