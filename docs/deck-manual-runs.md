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

`deck-matrix-out/deck-matrix.md` lists the SHA-256 of each one; `sha256sum
deck-matrix-out/files/*` gives the same values. Sign the hash of the file you
actually tested. When the output changes, that signature is stale and the row is
open again; a commit that leaves the bytes alone does not reopen it.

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

Each deck has 30 slides, 2 of them hidden. The HTML and the PowerPoint file made
without options show 28; printing the HTML gives 28 pages. A PowerPoint export
that includes hidden slides has 30.

In the English deck the column chart reads 12, 18, 21, 30 for Vietnam and 9, 11,
15, 19 for Region. The bar chart has four cities. The pie and doughnut charts
show Vietnam only. Both languages use the same values.

## Checks

| Row | Checks |
| --- | --- |
| `manual.powerpoint-windows`, `manual.powerpoint-macos` | Opens with no repair prompt. Double-click and edit a text box, a table cell and a chart. "Edit data" opens the chart workbook with the values above. Start Slide Show (F5 on Windows) and Presenter View, and go through all slides. The `-notes` file shows notes in the notes pane; the other has none. Note substituted fonts. Save and reopen. |
| `manual.keynote-macos` | Opens without errors. Edit text, table and chart data. Play the slideshow with the presenter display and check notes and fonts. Export to PDF and count 28 pages. |
| `manual.safari-macos` | Turn the network off and play the HTML with the arrow keys to the last slide and back. Print to PDF and count 28 pages. |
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
  fileHash: "sha256:<hash of the file you tested>"
  result: pass
  screenshot: docs/artifacts/deck-manual/<file>.png
  signer: "<who did the run>"
  date: "<YYYY-MM-DD>"
  notes: "<font substitutions, anything odd>"
```

A recorded `fail` keeps its row open, even once its hash is stale. Remove the
entry only after the fault is fixed and you have tested the new file.

## Signed runs

```yaml deck-manual-runs
[]
```
