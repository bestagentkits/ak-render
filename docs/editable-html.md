# Editable HTML

An editable page is one HTML file that a person can read, edit and save in a
browser, offline, with no account and nothing to install. The design is in the
[document model](document-model.md#editable-pages); this page is the user guide,
the support matrix and the release checklist (epic
[#216](https://github.com/bestagentkits/ak-render/issues/216)).

```bash
ak-render report.yaml --editable --out report.html
```

A page compiled without `--editable` carries no editor code.

## Using the page

1. Open the file. It starts in **Read** mode.
2. **Edit** changes text and blocks in place, in the page's own theme. A
   hero's eyebrow, actions and picture, a callout's tone word and a list or
   table title are shown where the page shows them, but are not typed into.
   **Insert** (or `/` on an empty line) adds a block, image, video, audio or
   file; media is embedded in the file and nothing is uploaded. **Review**
   marks what changed.
3. **Save** (`Ctrl+S` or `⌘S`) writes the page to a file you choose, or
   downloads an updated copy where the browser cannot write files.
4. **History** keeps named snapshots in this browser; compare and restore them.
5. **More options** (the arrow joined to **Save**) has Save As, Export
   editable and Export published.

Send the **published** export to readers. It holds the current content only: no
editor, source, drafts, history, document id or local paths. An editable copy
holds the whole source, including text that no block shows, so share it only
with people who may read the source. History goes into an editable export only
when you tick it, and then every snapshot can be read, including deleted text.

## Save contract

| Action | Result | What it does not do |
| --- | --- | --- |
| Autosave | A draft in this browser about a second after a change, and at least every three seconds; the status line says so, or says why not | It never changes the file |
| Save | Writes the file you confirmed, after checking permission and that the file has not changed; otherwise downloads an updated copy and says so | It never reports a download as a save; the page stays unsaved |
| Save As | An independent copy with a new document id | It shares no drafts or history |
| Export editable | Source, media and editor; history only by opt-in | |
| Export published | A fresh compile of the current content | No upload |

**Print.** Until you save in the open tab, the browser prints the compiled page
as it was opened, so unsaved edits are not on paper. After a save, the compiled
page is behind the file, so print shows what is open in the editor instead,
including edits made after that save, in the editor layout. Charts and other
drawings keep their fills there. A chart, KPI row or other inspector block that
changed since the page was opened, or was added, prints as a summary rather
than the finished graphic; unchanged ones print finished. For a finished
printout, reopen the saved file or print the published export.

**Leaving the page.** While there are words that neither the file nor a stored
draft holds (a draft write still due, or a browser that keeps none), closing,
reloading or navigating away brings up the browser's own leave prompt. A draft
is written about a second after a change, and at least every three seconds while
changes never pause. When the page is hidden, reloaded or closed, content not yet stored is also written at once to this
browser's `localStorage` and becomes a draft on the next open. The latest text
is **not** guaranteed to survive when:

- the browser or device crashes, loses power or the process is killed (up to
  about the last three seconds are lost);
- the browser refuses storage, or its quota is full;
- what is not yet stored is larger than 2,000,000 characters (large media added
  just before leaving);
- the page is left in the moment after loading, before storage has opened.

In those cases the last stored draft remains. Save before closing matters.

**Block actions.** Move, duplicate and delete act on one block: the one with the
outline, which the button tooltips also name. It is the block last clicked,
typed in or reached with the keys, the first block with selected text after a drag, or the block
whose settings are open. If the browser or a script has since moved the
selection elsewhere, nothing changes, the status line says so and the block is
selected again for a second press.

**Reordering.** In Edit, a handle stands beside the block under the pointer, or
beside the outlined block after a click, tap or key. Drag it with a mouse or a
finger: a line shows where the block will land, and Escape cancels. One Undo
takes the move back. Like Move up/down and `Alt+↑↓` (which also work with the
handle focused as plain `↑↓`), a drag moves a block among its siblings: a block
in a section stays in that section.

**Narrow screens.** Below 640 px the toolbar is one row; **More** shows the
formatting, block, history and download actions.

**Agents.** An agent that edits the saved spec later passes the hash it read
(`ak-render patch report.yaml ops.json --base-hash <hash>`); a patch made on an
older version is refused with `SPEC_PATCH_CONFLICT`. The source of an editable
page is the JSON in `<script id="ak-edit-source">`.

## Recovery

| Problem | What to do |
| --- | --- |
| Tab closed or browser crashed before Save | Reopen the same file in the same browser. Choose **Restore draft** on the card, then Save. Anything typed since reopening is first kept as a snapshot; if it cannot be kept, the draft is not restored. |
| Chose **Not now** on the card | It is hidden for this visit only. The draft is listed under **History** and the card returns on the next open. |
| The file changed on disk | Save asks before overwriting. Choose **Save as new** to keep both, then compare. |
| "Draft not saved" or "keeps no drafts" | Save or export before closing the tab: work lives only in this tab. |
| "Browser storage stopped working" (site data was cleared) | Save or download the file to keep the open edits, then reload. Earlier drafts and snapshots are gone with the site data. |
| Saved copy went to Downloads | Replace the old file with the downloaded one. |
| A change was wrong | **History**, then **Restore** a snapshot or **File on disk**. The current work is kept as a snapshot first. |
| Moved to another computer or browser | Drafts and history stay behind. Export editable with history before moving. |
| Page does not open for editing | The content still reads with scripts off. Recompile from the spec in `ak-edit-source`. |

While a restore runs, editing is paused. A restored draft takes the other tab's
latest text, and its old record is removed only after that tab is closed and the
record is unchanged, so you may see one extra draft rather than lose one.

Drafts and history are removed by clearing site data, private windows and
browser storage eviction. They are not a backup.

## Support matrix

"Tested" means an automated run in headless Chromium on Linux
(`tests/browser/docs-gate*.spec.ts` and `tests/browser/editable-*.spec.ts`).
"Not verified" means nobody has run it; it is not a claim that it works.

| Environment | Edit and export | Save to the same file | Status |
| --- | --- | --- | --- |
| Chromium, desktop, `file://` | Yes | Yes (File System Access API) | Tested; the native file picker is replaced by a test double |
| Chrome, Edge with a real file picker | Expected | Expected | Not verified |
| Firefox | Expected | Downloads a copy (no file API) | Not verified: no Firefox binary in the test environment |
| Safari (WebKit), macOS | Expected | Downloads a copy | Not verified: no WebKit binary |
| iOS Safari, Android Chrome | Unknown | Downloads a copy | Not verified |
| Vietnamese input methods | Composed and NFD text survive | | Simulated only (see below) |

| Condition | Result in Chromium |
| --- | --- |
| No network | Edit, save and export make no request |
| Storage refused | Warning in the status line; editing, snapshots in the tab and downloads work |
| Keyboard only | Edit, type, save, history and published export work |
| Light and dark | Toolbar, editor, history and save menu pass axe |
| Reduced motion | No editor transition or animation |
| Print | See "Print" above |
| Scripts off | Original and saved files read completely; no editor |

Run the gate in another engine after `playwright install firefox webkit`:

```bash
AK_DOCS_GATE_BROWSER=firefox pnpm exec playwright test docs-gate --project chromium
```

The `--project` name stays `chromium`; the variable selects the engine. The
Chromium-only composition events fall back to inserted text elsewhere.

## Manual checks before claiming support

The automated Vietnamese test uses Chromium's composition protocol. It is
**not** a real input method. Record date, device, browser version and result for
each row you run.

**Vietnamese input** (macOS Telex, Windows Unikey and EVKey, Gboard, iOS
keyboard):

1. In Edit mode type `Được duyệt, nghiệm thu đường ống.` in a paragraph, the
   title, a list item, a table cell and a KPI label.
2. Delete back into a syllable and change its tone.
3. Type `/` on an empty line with the input method on; the insert menu opens.
4. Undo and redo; save, reopen, and compare the text character by character.

**Mobile** (iOS Safari, Android Chrome):

1. Open the file from the Files app or downloads. Note whether scripts run
   (some file previews do not).
2. Switch modes; select, type and use the toolbar with the on-screen keyboard
   open. Nothing important may be hidden behind it.
3. Insert a photo, open its settings, then open History and More options.
4. Save: the copy downloads. Open the copy and confirm the edit and the photo.

**Desktop browsers** (Chrome, Edge, Firefox, Safari): Save twice to a real file
and reopen it; change the file in another program and save again (it must ask);
deny write permission (it must download instead).

## Performance

Medians of 5 runs on the two feasibility fixtures of
[ADR 0007](adr/0007-offline-editor-feasibility.md), Chromium 159, Linux
container with 4 shared cores, pages from `compileEditable`:

```bash
AK_DOCS_GATE_PERF=1 pnpm exec playwright test docs-gate-compare --workers=1 --project chromium
```

| Fixture | Page load | Editor mount (first Edit) | Heap, mounted and after typing | DOM nodes | Keystroke to frame, median / p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Small | 302 ms | 60 ms | 2.4 / 3.9 MB | 1,122 | 8.3 / 21.5 ms |
| Large (195 blocks) | 367 ms | 171 ms | 3.4 / 4.8 MB | 17,758 | 11.8 / 22.6 ms |

Load, mount and heap come from a run at a load average near 4; the keystroke
column from runs near 11 to 13. For comparison, the ADR's Tiptap spike page for
the large fixture, measured with the same keystroke method in alternating runs
with the product page, gave 8.4 / 17.2 ms (on a quieter machine the ADR recorded
8.4 / 16.7 ms). The product page costs more script per key: the toolbar state on
every keystroke, and at most every 150 ms a rebuild of the Page Spec. Once a copy
is unsaved, the status line and draft can trail typing by that interval; Save and
export take the latest text, and leaving the page is covered above.

Default pages are unaffected: the corpus pages (`fixtures/pages`) and the small
feasibility fixture compile byte for byte as they did before the editor was
added (32 pages compared).
