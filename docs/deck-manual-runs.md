# Deck manual runs

Some results of the [deck matrix](deck-support.md) need the real application or
hardware. No script can produce them. Until a person signs a run here, those
rows are `manual-pending` and the milestone is not ready.

## Steps

1. Note the commit you are testing and build it (`pnpm build`).
2. From `fixtures/decks/matrix/matrix-en.yaml` and `matrix-vi.yaml`, make the
   HTML with `ak-render <deck> --out deck.html`, and the PowerPoint file with
   `ak-render export <deck> --format pptx --allow-fallback --out deck.pptx`,
   once as is and once with `--include-notes`.
3. Compute the fixture hash you are signing against:
   `node -e "import('./scripts/deck-matrix.mjs').then((m) => console.log(m.fixtureHash()))"`.
4. Do the checks for the row, take screenshots, and put them in
   `docs/artifacts/deck-manual/`. Crop out account names and file paths.

| Row | Checks |
| --- | --- |
| `manual.powerpoint-windows`, `manual.powerpoint-macos` | Opens with no repair prompt. Double-click and edit a text box, a table cell and a chart. "Edit data" opens the chart workbook. Notes pane matches the export options. Hidden slides only when asked. Note substituted fonts. Save and reopen. |
| `manual.keynote-macos` | Opens without errors. Edit text, table and chart data. Check presenter notes and fonts. Export to PDF. |
| `manual.safari-macos` | Play the HTML offline with the keyboard, then print to PDF and count the pages. |
| `manual.ios`, `manual.android` | Play offline by touch in portrait and landscape; read every slide without zooming. |
| `manual.display-4k` | Present full screen on a real 4K display or projector. |
| `manual.presenter-hardware` | Drive the deck with a clicker and on a second screen. |

## Sign-off form

Add one entry per run to the block below. Every field is required; `result` is
`pass` or `fail`, and `screenshot` is a path in this repository. A run signed
against other fixtures, or with a missing file, is not counted.

```yaml
- row: manual.powerpoint-macos
  app: Microsoft PowerPoint
  version: "<exact version from About>"
  os: "<name and version>"
  fixtureHash: "sha256:<from step 3>"
  result: pass
  screenshot: docs/artifacts/deck-manual/<file>.png
  signer: "<who did the run>"
  date: "<YYYY-MM-DD>"
  notes: "<font substitutions, anything odd>"
```

## Signed runs

```yaml deck-manual-runs
[]
```
