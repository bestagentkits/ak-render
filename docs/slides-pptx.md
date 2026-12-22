# PowerPoint export of a deck

A deck ([docs/deck.md](deck.md)) exports to a native `.pptx` from the resolved
geometry, offline and with no added dependency (`src/deck/pptx/`). Export is one
way: edits made in PowerPoint or Keynote are not read back into the deck.

```bash
ak-render export <deck|-> --format pptx --out talk.pptx \
  [--strict] [--allow-fallback] [--include-notes] [--include-hidden] \
  [--include-author] [--scheme <light|dark>] [--theme <preset>] [--json]
```

The library call is `exportDeckPptx(input, options)`; it returns
`{ok, bytes?, report?, diagnostics}`. Exit code 1 means the deck is invalid or a
loss was refused, and nothing is written. Exit code 2 means the file could not be
written. The same deck and options give identical bytes: part order and
timestamps are fixed. `--out` may not be the input deck under any spelling.
These options are refused by
other commands and formats.

## Report

`--json` prints the report: one entry per visible object, by slide and id, with a
`status` (`editable`, `vector`, `bitmap`, `unsupported`), a `loss` (`none`,
`minor`, `critical`) and a reason. `vector` is reserved: nothing is exported that
way yet. `bitmap` means an authored picture stored as a picture. No slide, text or
table is ever rendered to an image.

- A **critical** loss fails the export. `--allow-fallback` is the explicit
  alternative: a labelled placeholder (with the alt text), or a table or chart
  without its rotation.
- `--strict` fails on any loss in authored content: any object loss, a missing
  glyph, or a dropped speaking-time target. What comes from the theme is only
  reported: font substitution (fonts are never embedded) and decoration with no
  native form. Leaving out private content (notes, hidden slides and objects,
  author) is not a loss.
- The `deck` entries cover the whole file, each with its own `loss`. Omitted
  hidden content is counted, never named.
- Every report carries `verification`, which states what has not been checked.

`--out` behaves like a plain write: a symbolic link's target is updated, an
existing file keeps its mode, a read-only file is refused, and a pipe or device
is written into. One difference: a regular file is replaced in one step, so a
reader never sees half of it, and any other hard link to the old file keeps the
old content. PNG and PDF export write the same way.

## Compatibility

**Not verified in PowerPoint or Keynote.** The table states what is written and
what [was checked](#verification).

| Deck content | PowerPoint object | Editable | Loss |
| --- | --- | --- | --- |
| Text, bullets, bold, italic, code, Vietnamese, right-to-left | Text box; the slide title uses the title placeholder | Text runs | none; minor if it does not fit |
| `http`, `https`, `mailto` links; `#slide-id` | Hyperlink; slide jump | Yes | relative, omitted-slide or over 2000 characters: minor, text kept |
| PNG, JPEG, GIF, with `cover` or `contain` | Picture with the original pixels and alt text; EXIF orientation becomes rotation and flip | Swap, crop | none; damaged file: critical |
| Other picture types (WebP, AVIF, SVG) | none | | critical |
| Rect, round rect, ellipse, triangle | Preset shape with its label | Yes | minor if an ellipse or triangle label may wrap differently |
| Line, arrow | Connector | Yes | a label becomes a separate text box: minor |
| Table | Native table | Cells | rotated: critical |
| Bar, column, line, area, pie, doughnut | Native chart with an embedded workbook and the web deck's value axis; [value labels](#chart-labels) where they fit; a doughnut's total and series name as a text box over the hole | Data and style | rotated: critical |
| `block` objects (diagrams, mockups and other page blocks) | none | | critical |
| Rotation of text, pictures and shapes | Rotation | Yes | none |
| Theme colours and fonts | Theme colour slots and major/minor fonts | Yes | fonts are not embedded |
| Reveal steps, motion | Not exported; the finished slide is shown | | minor per object |
| Deck title and description | File properties (title, description); the author only with `--include-author` | Yes | none |
| Hidden slide | Left out unless `--include-hidden`, which keeps it hidden | Yes, when included | reported |
| Hidden object | Left out | | reported |
| Speaker notes | Left out unless `--include-notes` | Yes, when included | reported |

Layout decoration is drawn as native shapes behind the content, in the web
deck's stage positions: accent rules, footer, live slide number, section number
and wash, quote mark and bar, comparison divider and heading underlines, cover
and closing circles, KPI separators, process step circles and connectors,
roadmap bars, washes and phase numbers. They are marked decorative and are not
listed as objects. The web's text hierarchy is applied as run and paragraph
styling in plain text boxes: large accented key figures over small muted labels,
comparison column headings, and process and roadmap headings over muted detail,
anchored to the top. Radial glows, agenda numbering and row rules, and kicker
capitals are not drawn; a `layout-decoration` notice names them by slide. Office
does not move decoration or underlines when content is edited or moved.
A paragraph whose first
letter is right-to-left is marked so; table column order is not mirrored. A
turned picture keeps its rotation when swapped in an Office application.

## Privacy

Everything in the file comes from `audienceDeck`: speaker notes, hidden slides,
hidden objects, timing, locks and the assets only they use are not written.
`--include-notes` and `--include-hidden` add notes and hidden slides back; a
hidden slide is not a privacy boundary for whoever has the file. Link targets
are limited to `http`, `https` and `mailto` when relationships are written.

Pictures lose EXIF, XMP, IPTC, comments, text chunks, thumbnails and appended
data; colour profiles are kept and pixels are not re-encoded. The author name is
written only with `--include-author`. Text visible in the pixels stays.

## Chart labels

A value label is written only where it fits, decided per point from the chart's
frame, the theme's text metrics and the same collision rule as the web deck.
Numbers show two decimals from 1 up and three significant digits below, and
large axis ticks take a unit (`M`, `B`, `T`), as in the web deck; the workbook
keeps full precision. Labels left out are named by series and category in the
report and in a `chart-labels-omitted` note, which is not a loss: the values are
still in the chart data.

- Area charts have no value labels in PowerPoint.
- A pie or doughnut slice too small for its share gets the share after its name,
  in the legend and in the workbook's category column.
- After the chart data is edited, label positions are not checked again, left-out
  labels stay left out, and the legend shares and the doughnut total are fixed
  text. The report says so for each chart affected.
- Pie and doughnut charts need values that are not negative and not all zero;
  the deck does not validate otherwise.

Series colours are the ones the web deck uses ([chart series](slides.md#chart-series-and-colours)).
The first six are the theme's `accent1` to `accent6` on a plain slide, so a series
added in PowerPoint keeps the palette; series 7 and 8, the colours of strong slide
backgrounds, `info`, `warning` and `border` are written as literal colours and do
not follow a theme change.

The `editorial` theme's body face is the system serif stack. The web draws the
reader's system serif; PowerPoint names `Fraunces`, the face the deck measures
with, and substitutes it where it is not installed.

## Verification

`tests/unit/deck-pptx.test.ts` checks content types, relationships, slide, chart
and workbook XML, determinism, privacy, picture orientation and metadata, output
path safety and the report. All eight EXIF orientations of one picture render
upright in LibreOffice 24.2.

Checked by hand on Linux with `fixtures/decks/pptx-handoff.yaml`: LibreOffice 24.2
opens the file, renders it close to the resolved geometry and keeps charts,
tables, notes and hidden slides through a resave; python-pptx 1.0 opens it and
replaces chart data. Neither is PowerPoint or Keynote.

### PowerPoint and Keynote: not verified

Produce the file, then run the steps once in each application and record the
platform, application version and every warning.

```bash
ak-render export fixtures/decks/pptx-handoff.yaml --format pptx \
  --include-notes --include-hidden --out handoff.pptx
```

1. Open the file. There must be no repair or conversion dialog; note any missing
   font message.
2. Compare each slide with the web deck: line breaks, Vietnamese accents, image
   crop, chart colours, table rules, the rotated triangle. The last listed slide
   is hidden.
3. Change the title on the first slide, and a table cell.
4. Select the picture on the second slide and replace it (PowerPoint: Change
   Picture; Keynote: Replace) with another PNG.
5. Edit chart data on the revenue slide (PowerPoint: Edit Data; Keynote: Edit
   Chart Data). The bars must follow.
6. Follow both links on the first slide in slide show mode.
7. Check that the notes are in the presenter view.
8. Save, close and reopen. The changes must persist with no warning. In Keynote,
   also export back to PowerPoint and reopen that file.
