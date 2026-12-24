# Spike: deck to HTML and native PowerPoint

Not shipped and not part of the published package. It asks whether one deck
source can produce an offline HTML deck and an editable PPTX with the same
geometry, and which PPTX writer to build on. The decision is in
[ADR 0008](../../docs/adr/0008-slides-handoff-and-playback.md).

```sh
pnpm install --ignore-workspace   # PptxGenJS only; the root install provides esbuild and Playwright
node build.mjs                    # two independent runs into out/
python3 -I inspect_pptx.py out    # needs python-pptx, lxml, LibreOffice, poppler, ImageMagick
node measure.mjs                  # Chromium line breaks, width error, network
```

Source: [`fixtures/decks/handoff.yaml`](../../fixtures/decks/handoff.yaml), bilingual,
long Vietnamese titles, picture, shapes, table, editable chart, notes, a hidden
slide. The `missing-font` variant names a font that exists nowhere.

## Measured here (Linux, LibreOffice and Chromium only)

Recorded in [`results/summary.json`](results/summary.json) and
[`results/chromium.json`](results/chromium.json).

| | In-house writer | PptxGenJS 4.0.1 |
| --- | --- | --- |
| Minified bundle ([`sizes.json`](results/sizes.json)) | 16.7 kB | 404.9 kB |
| File for the fixture | 24 kB | 128 kB |
| Two runs, byte identical | yes | no |
| Two runs, identical after removing timestamps | yes | yes |
| Relationship and content type problems | none | 4 content type overrides for slide masters that do not exist |
| Title placeholders (outline, accessibility) | yes | no (needs its own master definitions) |
| python-pptx: edit text, swap picture, replace chart data, reopen | pass | pass |
| LibreOffice open, PDF, resave keeps object types and notes | yes | yes |
| Licence | this repository (MIT) | MIT, plus jszip and others |

HTML and geometry were byte identical across runs, also with the missing font.
Chromium broke 11 of 12 paragraphs where the estimate said; the cover title put
one more word on line two because the estimate is 1.9 to 4.9 percent wide (36
samples, never narrow). LibreOffice has no Fraunces here and substitutes it, so
its wrapping differs; box, size and object positions do not.

## Object inventory and loss report

| Deck content | PPTX result |
| --- | --- |
| Title slot text | editable title placeholder |
| Other text, lists, marks | editable text boxes; `code` uses JetBrains Mono |
| Picture | native picture; `cover` as a source crop |
| Shapes with text | native preset shapes |
| Table | native table |
| Chart | native chart with an embedded workbook |
| Notes | notes pages, only when asked |
| Hidden slide | hidden slide; absent from the audience copy |
| `step` reveals | **not written** (slides appear complete) |
| `block` widgets | **not written**; needs a declared vector or bitmap fallback |
| Reading order differing from paint order | **not preserved** (shape tree is paint order) |
| Fonts | **not embedded**; named only, so a machine without them substitutes |

## Not verified here: PowerPoint and Keynote

Needs a person with the desktop apps. Run `node build.mjs`, copy
`out/handoff.native-1.pptx` and `out/missing-font.native-1.pptx` across, then in
PowerPoint (Windows and macOS) and in Keynote:

1. Open the file. Record the app version, OS, and any repair prompt, conversion
   notice or font warning. A repair prompt is a failure.
2. Compare all five slides with `results/handoff-native-libreoffice.jpg`; slide 5
   is hidden. Screenshot each slide.
3. Change the cover title and check it shows in outline view.
4. Replace the picture on slide 2 (Change Picture, or Replace in Keynote).
5. Edit the chart data on slide 3, change Q4 and confirm the bar follows.
6. Edit a table cell; move a shape; open presenter notes on slides 1 to 3.
7. Save, close, reopen. Confirm the edits and that nothing became a picture.
8. In Keynote also export back to PPTX and repeat step 1 in PowerPoint.

Status of these steps: **pending**.
