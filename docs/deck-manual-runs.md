# Deck manual runs

Some results of the [deck matrix](deck-support.md) need the real application or
hardware. No script can produce them. Until a person signs a run here, those
rows are `manual-pending` and the milestone is not ready.

## Prerequisites

- A checkout with the deck HTML player and the PowerPoint export in it. Without
  them there is nothing to sign.
- Node.js, `pnpm install` and `pnpm exec playwright install chromium`.
- The application or hardware for the row you sign.

## Make the files

```sh
pnpm deck:matrix --out deck-matrix-out
```

The files to test are in `deck-matrix-out/files/`:

| File | Signs |
| --- | --- |
| `matrix-en.pptx`, `matrix-vi.pptx` | the PowerPoint and Keynote rows |
| `matrix-en-notes.pptx`, `matrix-vi-notes.pptx` | the same rows; these carry speaker notes |
| `matrix-en.html`, `matrix-vi.html` | the Safari, phone, display and presenter rows |

A run records the SHA-256 of **every file its row uses**: both languages, and for
PowerPoint and Keynote the files with and without notes, so test them all.
`deck-matrix-out/deck-matrix.md` ends with these hashes ready to copy. Take the
hashes from that file only: the applications write to a file they open, so a hash
computed from a tested file may not be the hash of the generated one. When a
generated file changes, the signature is stale and the row is open again; a
commit that leaves the bytes alone does not reopen it.

**Save a copy before you test**, open and edit the copy, and leave the files in
`deck-matrix-out/files/` as they were made:

```sh
cp -R deck-matrix-out/files "$HOME/deck-manual-copy"
```

A run replaces only the six files above and leaves anything else in the folder
alone. It refuses to start when one of those names is a link or a directory.

## Get a file onto a phone

On the computer that made the files, on the same network as the phone:

```sh
python3 -m http.server --bind <computer LAN address> -d deck-matrix-out/files 8000
```

Open `http://<computer LAN address>:8000/matrix-en.html` in Safari or Chrome.
Wait for it to load, turn on airplane mode, then run the checks. Stop the server
afterwards. A file opened from the iOS Files app is only previewed and runs no
script, so it does not count.

## What to expect

Each deck has 39 slides, 2 of them hidden. The HTML and the PowerPoint file made
without options show 37; printing the HTML gives 37 pages. A PowerPoint export
that includes hidden slides has 39.

In the English deck the column chart reads 12, 18, 21, 30 for Vietnam and 9, 11,
15, 19 for Region. The bar chart has four cities. The pie and doughnut charts
show Vietnam only. Both languages use the same values.

## Checks

| Row | Checks |
| --- | --- |
| `manual.powerpoint-windows`, `manual.powerpoint-macos` | Opens with no repair prompt. Double-click and edit a text box, a table cell and a chart. "Edit data" opens the chart workbook with the values above. Start Slide Show (F5 on Windows) and Presenter View, and go through all slides. The `-notes` file shows notes in the notes pane; the other has none. Note substituted fonts. Save and reopen. |
| `manual.keynote-macos` | Opens without errors. Edit text, table and chart data. Play the slideshow with the presenter display and check notes and fonts. Export to PDF and count 37 pages. |
| `manual.safari-macos` | Turn the network off and play the HTML with the arrow keys to the last slide and back. Print to PDF and count 37 pages. |
| `manual.ios`, `manual.android` | Play offline by touch in portrait and landscape; read every slide without zooming. |
| `manual.display-4k` | Present full screen on a real 4K display or projector; nothing is clipped or blurred. |
| `manual.presenter-hardware` | Drive the deck with a clicker forwards and back, with the deck on a second screen. |

Put a screenshot of each run in `docs/artifacts/deck-manual/` as PNG, JPEG or
WebP. Crop out account names and file paths.

## Sign-off form

Add one entry per run to the block under "Signed runs". Every field is required
text, with no `<...>` placeholder left. `result` is `pass` or `fail`, `app` and
`os` must fit the row, and `date` is the day of the run.

```yaml
- row: manual.powerpoint-macos
  app: Microsoft PowerPoint
  version: "<exact version from About>"
  os: "macOS <version>"
  files:
    matrix-en.pptx: "sha256:<hash>"
    matrix-en-notes.pptx: "sha256:<hash>"
    matrix-vi.pptx: "sha256:<hash>"
    matrix-vi-notes.pptx: "sha256:<hash>"
  result: pass
  screenshot: docs/artifacts/deck-manual/<file>.png
  signer: "<who did the run>"
  date: "<YYYY-MM-DD>"
  notes: "<font substitutions, anything odd>"
```

A recorded `fail` keeps its row open, even once its hashes are stale. Remove the
entry only after the fault is fixed and you have tested the new files. An entry
whose `result` is not exactly `pass` or `fail` keeps its row open too.

## Signed runs

Replace the `[]` line with your entries. Commit the entries and their
screenshots first. Then run `pnpm deck:matrix` on that commit and commit the
updated `docs/artifacts/deck-matrix.json` and `.md`. In this order the artifact
names a commit that holds the signatures, and `--require` accepts the tree.

```yaml deck-manual-runs
[]
```
