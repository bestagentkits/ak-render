# Canvas graphics and static print import

Opt-in P4 work for #269. This checkout-only tool uses the same native
commands, validation, revision checks and undo history as Studio. The
[release matrix](../../docs/canvas-matrix.md) remains **NO GO**. The public
package, ordinary pages, Studio and the embedded SDK load none of this code.
There is no automatic flattening, upload or network lookup.

## Try both workflows

Use Node 22.24, pnpm 9.15 and Playwright Chromium 153. From the repository root
run the following once to build the native modules and install the isolated
dependency. The runtime itself works offline.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm exec playwright install chromium
cd experiments/canvas-graphics
pnpm install --frozen-lockfile
pnpm test

work=$(mktemp -d)
node cli.mjs edit postcard.akdesign operations.json "$work/card"
node sample-pdf.mjs "$work/print.pdf"
node cli.mjs import-pdf "$work/print.pdf" "$work/print"
node ../../dist/cli.js canvas export "$work/card/result.akdesign" --frame card --format html --out "$work/card.html"
node ../../dist/cli.js canvas export "$work/print/result.akdesign" --frame pdf-p1 --format html --out "$work/print.html"
```

Open either `result.akdesign` in [Local Studio](../../docs/canvas-studio.md).
The destination directory must be new. It holds the result, the byte-for-byte
source, the edit recipe if present and a final `report.json` with source and
result hashes. Keep this directory **private**. The original PDF stays outside
the design. The editable design can contain hidden originals. Check the
[sharing limits](../../docs/canvas-export.md) before distributing a frame.
A refusal leaves inputs untouched. If a process is interrupted, discard any
incomplete output directory and rerun to another one.

## Native transactions

The edit recipe is a JSON array of 1–32 operations, up to 128 KiB. Native
CLI input is limited to 8 MiB. [The postcard](operations.json) demonstrates
the command shapes. For interactive use, call `edit(session, action, baseHash)`
from [graphics.mjs](graphics.mjs) or `importPdf(session, bytes, prefix, baseHash)`
from [pdf.mjs](pdf.mjs) with a `createDesignSession` from
`../../dist/design/index.js`. Each action previews, validates a native reopen
and commits one undoable step. Call `session.undo({ allowLockChanges: false })`
or `session.redo({ allowLockChanges: false })`. History is local to the session.
The recipe and original allow a CLI run to be replayed.

Select adjacent free siblings. Existing locks on a source, its descendants
or ancestors stop the operation. These commands never grant access, alter a
lock or edit a shared component. Layout-managed layers, constraints,
components, widgets and interactive operands are outside this subset.
IDs for new results must be unused.

| Operation | Parameters and behavior |
| --- | --- |
| `union`, `intersect`, `subtract`, `xor` | `ids` names two closed shapes or paths with one solid fill and no stroke. `subtract` takes the second from the first. The new `id` takes the first paint and opacity. Inputs stay hidden in place. |
| `outline` | `target` is a shape or path with one centered solid stroke and no fill. `id` receives its painted outline. Round, square and butt caps, round or miter joins. No dashes, bevel joins or type-to-glyph conversion. |
| `mask` | Wrap `ids` in a native clipping frame `id` at `x,y,width,height` with optional `radius`. Nest these rounded rectangular masks to intersect them. Children retain their own transforms, IDs and text. Freeform alpha masks are unsupported. |
| `resizeMask` | Supply an existing unrotated, unflipped clipping frame `id` and a replacement box. Child positions are adjusted to hold their place. |
| `network` | Supply `id`, optional `parent`, `vertices` in parent coordinates, `edges` with zero-based `from` and `to` plus optional `out` and `in` handles, stroke `color` and `width`. Up to 1,000 vertices and 1,000 edges. Each edge is one open native cubic or line. |
| `moveVertex` | Supply the network `id` and exact `from` and `to` points in path-local coordinates. Edges sharing an endpoint move together, including handles. Crossings alone create no junction. Moving one endpoint independently in Studio disconnects it. No second graph is stored. |
| `flatten`, `blur`, `duotone` | Use a clipped frame or artboard `target` and a new image `id`. Render explicitly to a single transparent PNG at frame resolution. Blur takes a positive `radius` up to 32. Duotone maps weighted sRGB brightness between six-digit `low` and `high` hex colors. The original stays hidden and editable. |

Boolean and stroke commands transform points into parent space, use native
winding rules and sample curves at 0.1 units on a 1/256 grid. Very thin
features and sharp corners may change. Empty, degenerate or over-budget
inputs are refused. The cap is 512 segments per operand and 20,000 points
per result. [Clipper 6.4.2](https://www.npmjs.com/package/clipper-lib)
is isolated here, under the Boost Software License 1.0, pinned by this
directory's lockfile. No dependency is added to the root project.

Raster operations use the offline Chromium frame exporter. Whole-pixel sides
are limited to 2,048, area to 1,048,576 pixels, visible decoded pictures to
8,388,608 pixels and capture time to 30 seconds. Effects end at frame edges.
The report identifies rasterized and omitted layers. Text remains text on the
hidden source. The new picture has no editable text, links or motion.

## Supported PDF subset

The reader accepts a deliberately small, static subset of classic PDF 1.x.
It reads data tokens only. It never opens a PDF viewer, runs embedded code,
resolves external references or guesses how to flatten unknown objects.
Unsupported features refuse the entire transaction, even on the last page.
This tool is unsuitable for general PDF conversion or print fidelity checks.

- One classic cross-reference table with direct stream lengths, generation
  zero, a flat page tree and one content stream per page. Raw and Flate
  streams only. No incremental updates, object streams, encryption, actions,
  annotations, attachments, forms, embedded fonts or external content.
- Up to 2 MiB input, 64 indirect objects, eight pages, 4 MiB decoded streams
  total and 256 KiB drawing instructions per page. Each media box starts at
  zero with sides up to 4,096 points. One design unit per point on white.
  Up to 16 saved graphics states, 10,000 path points per page, and 512 paint
  objects overall. Native validation bounds also apply.
- **Outlined** paths support `m l c h re f f* S B B*`, grayscale or RGB fills
  and strokes, positive stroke width, and `q Q cm`. Fill paths may be
  transformed. Strokes require uniform scaling. Native miter limits can
  change sharp joins.
- **Editable** text accepts one positioned, printable ASCII literal in a
  `BT ... ET` block with Helvetica Type 1, `Tf`, `Td` or translation-only
  `Tm` and `Tj`. Each paint object keeps its text. The bundled face replaces
  Helvetica. Baselines and spacing can differ. Unsupported glyph encodings,
  rotations, kerning and text arrays are refused.
- **Rasterized** image paints accept `Do` with an upright 8-bit DeviceRGB
  XObject up to 1,024 pixels per side. Original samples are preserved.
  Exact integer enlargements up to 2,048 per side and 1,048,576 pixels
  repeat samples to preserve hard edges at 1:1 on the pixel grid (#464).
  Fractional placement can still blend colors at 1:1. The report checks
  each image's top-left corner after all transforms and the page-height
  conversion, even when several uses share a PNG. Other scales retain
  source resolution and report possible interpolation individually.
  Total painted image pixels are capped at 4,194,304.

## Evidence

`pnpm test` exercises self-crossings, holes, rotations and flips, nested
mask edits, a shared junction, locks, native text and undo/redo after every
postcard operation. Chromium checks clipping, filter output and every pixel
of the imported 56 × 56 grid. The print fixture has two paths, editable
“Summer print” and one rasterized image. Poppler's `pdfinfo` and
`pdftotext` independently identify one 320 × 180 point page and the same
text. The Chromium export at 1:1 now has four colors with 784 pixels each
in that grid, compared with 289 blended colors before the fix.

For visual comparison, run `pdftoppm -scale-to-x 320 -scale-to-y 180 -png
-singlefile "$work/print.pdf" "$work/reference"`, then export the native
print frame with `--format png` and compare the rectangle at (224, 79).
The text substitution remains visible. Compare individual objects and read
their recorded losses before accepting the import.
