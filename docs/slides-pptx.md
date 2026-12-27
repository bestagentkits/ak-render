# PowerPoint export of a deck

A deck ([docs/deck.md](deck.md)) exports to a native `.pptx` from the resolved
geometry, offline and with no added dependency (`src/deck/pptx/`). Export is one
way: edits made in PowerPoint or Keynote are not read back into the deck.

```bash
ak-render export <deck|-> --format pptx --out talk.pptx \
  [--strict] [--allow-fallback] [--allow-overflow] [--include-notes] [--include-hidden] \
  [--include-author] [--scheme <light|dark>] [--theme <preset>] [--json]
```

The library call is `exportDeckPptx(input, options)`; it returns
`{ok, bytes?, report?, diagnostics}`. Exit code 1 means the deck is invalid or a
loss was refused, and nothing is written. Exit code 2 means the file could not be
written. The same deck and options give identical bytes: part order and
timestamps are fixed. `--out` may not be the input deck under any spelling. When
`--out` is standard output, the summary or `--json` report goes to stderr, and a
failed write is refused there too (exit 2). Where stderr goes to the same file or
pipe (`2>&1`), the report, loss list included, is not printed, so that the file
stays intact: keep stderr separate, or use `--out <file>`, to read the losses.

The `.pptx` options above are refused by other commands and formats. A `.pptx`
export in turn takes only `--format`, `--out`, those options, `--scheme`,
`--theme` and `--json`, and refuses any other by name.

## Report

`--json` prints the report: one entry per visible object, by slide and id, with a
`status` (`editable`, `vector`, `bitmap`, `unsupported`), a `loss` (`none`,
`minor`, `major`, `critical`) and a reason. `vector` is reserved: nothing is exported that
way yet. `bitmap` means an authored picture stored as a picture. No slide, text or
table is ever rendered to an image.

- A **critical** loss fails the export. `--allow-fallback` is the explicit
  alternative: a labelled placeholder (with the alt text), or a table or chart
  without its rotation.
- Content that would be clipped fails the export with the web deck's finding:
  text or a table that does not fit at the smallest size, or a chart with more
  categories than can be named. `--allow-overflow` writes the file anyway and
  reports each such object as a **major** loss.
- `--strict` fails when authored content is lost, and names each object: an
  object with a `minor`, `major` or `critical` loss (text or a table
  likely to be cut with common fonts, `deck/text-likely-cut`, is a major one), a
  missing glyph, or a dropped speaking-time target. What comes from the theme is only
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
old content. PNG and PDF export write the same way, and also
move their receipt to stderr when `--out` is standard output.

A write into a pipe or device waits for a reader, so nothing is staged then and
SIGINT, SIGTERM or SIGHUP end it at once. The replacement of a file is staged as
`.ak-render-<random>` beside the target; those signals remove it before the
process ends. During PNG and PDF browser work they also close the browser first,
and the process then ends by the signal. A program that calls the exporter and
listens for the signal itself is never exited by it. A killed process (SIGKILL,
power loss) can leave it behind. Later exports do not delete such a file, because they cannot
tell it from another process's work: remove it by hand once no export is running.

A brand kit's palette and fonts are used, and its logo is placed as a picture.
PowerPoint export draws a PNG, JPEG or GIF logo; a WebP or SVG logo is left out
and the report says so (`brand-logo`).

## Compatibility

**Not verified in PowerPoint or Keynote.** The table states what is written and
what [was checked](#verification).

| Deck content | PowerPoint object | Editable | Loss |
| --- | --- | --- | --- |
| Text, bullets, bold, italic, code, Vietnamese, right-to-left | Text box; the slide title uses the title placeholder | Text runs | none; refused if it does not fit, major with `--allow-overflow` |
| `http`, `https`, `mailto` links; `#slide-id` | Hyperlink; slide jump | Yes | relative, omitted-slide or over 2000 characters: minor, text kept |
| PNG, JPEG, GIF, with `cover` or `contain` | Picture with the original pixels and alt text; EXIF orientation becomes rotation and flip | Swap, crop | none; damaged file: critical |
| Other picture types (WebP, AVIF, SVG) | none | | critical |
| Rect, round rect, ellipse, triangle | Preset shape with its label | Yes | none; the reason says when an ellipse or triangle label may wrap differently |
| Line, arrow | Connector | Yes | none; a label is a separate text box beside the line |
| Table | Native table; on a slide with a background, on a page-coloured panel | Cells | rotated: critical; does not fit: as for text |
| Bar, column, line, area, pie, doughnut | Native chart with an embedded workbook and the web deck's value axis; [value labels](#chart-labels-and-legends) where they fit; a doughnut's total and series name as a text box over the hole | Data and style | rotated: critical |
| `block` objects (diagrams, mockups and other page blocks) | none | | critical |
| `canvas-frame` block ([design frame](canvas-bridge.md#slide-decks)) | none for the drawing. With `--allow-fallback`, a labelled box with its caption, words and links as text; what does not fit the box is in its alternative text, and the report says how much | Text | critical |
| Rotation of text, pictures and shapes | Rotation | Yes | none |
| Theme colours and fonts | Theme colour slots and major/minor fonts | Yes | fonts are not embedded |
| Reveal steps, motion | Not exported; the finished slide is shown | | none; a `reveal-steps` note names the objects |
| Deck title and description | File properties (title, description); the author only with `--include-author` | Yes | none |
| Hidden slide | Left out unless `--include-hidden`, which keeps it hidden; it does not advance page or section numbers | Yes, when included | reported |
| Hidden object | Left out | | reported |
| Speaker notes | Left out unless `--include-notes` | Yes, when included | reported |

Layout decoration is drawn as native shapes behind the content, in the web
deck's stage positions: accent rules, footer, live slide number, section number
and wash, quote mark and bar, comparison cards and heading underlines, cover
and closing circles, KPI separators, process cards, step circles and connectors,
roadmap bars, washes and phase numbers. They are marked decorative and are not
listed as objects. The web's text hierarchy is applied as run and paragraph
styling in plain text boxes: large accented key figures over small muted labels,
comparison column headings, and process and roadmap headings over muted detail,
anchored to the top. Agenda rows are auto-numbered paragraphs with row rules,
and kickers use all-caps and character spacing as text formatting. Radial glows
and the leading zero of agenda numbers are not drawn; a `layout-decoration`
notice names them by slide. Office
does not move decoration or underlines when content is edited or moved.
A paragraph whose first
letter is right-to-left is marked so; table column order is not mirrored. A
turned picture keeps its rotation when swapped in an Office application.

Muted and accent words take the web deck's mix on tinted and border slides,
and elsewhere where the theme's own colour is under 4.5:1. A chart with no
`alt` is described by the same summary of its data as on the web. Two or more
pie or doughnut charts on one slide are composed as on the web: the same
diameter, type size and legend with a column of shares.

## Privacy

Everything in the file comes from `audienceDeck`: speaker notes, hidden slides,
hidden objects, timing, locks and the assets only they use are not written.
`--include-notes` and `--include-hidden` add notes and hidden slides back; a
hidden slide is not a privacy boundary for whoever has the file. Page and
section numbers count only the slides the show presents, as the web deck does; a
hidden slide itself shows the number the next shown slide takes. PowerPoint's
own slide number field counts hidden slides, so from the first hidden slide on
the page number is written as fixed text and does not follow reordering.
Comparison, process and roadmap text takes the size and placement the web deck
gives it, on the same cards. A shape label with no `color` of its own takes an
ink that reads at 4.5:1 or better on the shape's fill, or on the slide where the
shape has none; an author's `color` is kept, with a `ui/text-contrast` warning
when it reads worse than that. Link targets
are limited to `http`, `https` and `mailto` when relationships are written.

Pictures lose EXIF, XMP, IPTC, comments, text chunks, thumbnails and appended
data; colour profiles are kept and pixels are not re-encoded. The author name is
written only with `--include-author`. Text visible in the pixels stays.

## Chart labels and legends

Labels follow the [web deck's rule](slides.md#chart-value-labels), decided from
the chart's frame, the theme's text metrics and the same collision check. Numbers
show two decimals from 1 up and three significant digits below, and large values
take the axis unit (`M`, `B`, `T`); the workbook keeps full precision. Labels
left out are named by series and category in the report and in a
`chart-labels-omitted` note, which is not a loss: the values are still in the
chart data.

- The legend has a box of its own and the plot gets the rest. It goes above the
  plot while that takes at most 30% of the frame's height, and otherwise beside
  it, at most 40% of the width. A pie's is beside the pie.
- The legend is drawn as shapes and text boxes where a chart's own would not do:
  horizontal bars, which applications list in different orders, shares after
  slice names, and names too long for the box. A name wraps to a second line
  before it is shortened. Among similar names a cut keeps, in whole words, the
  words that set each apart, and the start of the name, cut inside a word where
  that word is too long; where the words do not fit, names are cut inside words
  and, if they would still read alike, numbered. A cut inside a word never
  splits an emoji or an accented letter. The report gives each in full.
  A drawn legend does not follow edits to the chart data.
- The chart data and the embedded workbook always hold the full category and
  series names.
- An area chart draws its lines as a second set of line series over the same
  data, which carries the labels and the legend keys.
- A pie or doughnut writes every share on its slice, or, if any slice cannot hold
  its share, every share after its name in the legend.
- After the chart data is edited, label positions are not checked again, left-out
  labels stay left out, and drawn legends and the doughnut total
  are fixed. The report says so for each chart affected.
- Pie and doughnut charts need values that are not negative and not all zero;
  the deck does not validate otherwise.

Series colours and dash or marker marks are the ones the web deck uses
([chart series](slides.md#chart-series-and-colours)). The first six colours are
the theme's `accent1` to `accent6` on a plain slide, so a series added in
PowerPoint keeps the palette; series 7 and 8, the colours of strong slide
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
   Chart Data). The bars must follow. On a deck with many series, long names, an
   area chart and a horizontal bar chart, also check that no legend covers the
   plot, that legend order matches the bars from top to bottom, and that area
   labels and dashed marks sit as in the web deck.
6. Follow both links on the first slide in slide show mode.
7. Check that the notes are in the presenter view.
8. Save, close and reopen. The changes must persist with no warning. In Keynote,
   also export back to PowerPoint and reopen that file.
