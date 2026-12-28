# Canvas import and export

How a [design file](design-files.md) leaves as a portable package, YAML or JSON and comes back, and
how one of its frames is [exported as a picture or a page](#frame-export).
The code is in [`src/canvas/io/`](../src/canvas/io/index.ts) and
[`src/canvas/cli/`](../src/canvas/cli/export.ts). None of it needs the network. Only PNG, JPEG and
PDF export need a browser.

WebP export is not available; asking for it says so and writes nothing. The `canvas import`
command does not read SVG or image files: [Canvas Studio](canvas-studio.md) does.

A separate [static snapshot experiment](../experiments/canvas-import/README.md)
imports local HTML and TSX into editable layers from a repository checkout.
The [source diff experiment](../experiments/canvas-sync/README.md) uses the
private origin map to propose bounded changes for review.

## Commands

```
ak-render canvas export <design.akdesign|package.zip|design.yaml|design.json>
                        [--format package|yaml|json] [--out <file>] [--include-history]
                        [--force] [--dry-run] [--json]
ak-render canvas import <package.akdesign.zip|design.yaml|design.json> [--out <file.akdesign>]
                        [--force] [--dry-run] [--json]
```

- `export` also takes a package, YAML or JSON file as its input. Without `--format`, the ending of
  `--out` decides; without either, it writes a package.
- Without `--out`, the output is named after the input, beside it. When that name is the input
  itself, `export` adds `.export` before the ending and `import` adds `.imported`.
- For these three formats, `--out` must end in `.akdesign.zip` or `.zip` (package), `.yaml` or `.yml`, or `.json` or
  `.akdesign` (both JSON), and agree with `--format`. Anything else is a usage error.
- **The input is never written over**, under any of its names, links included, with or without
  `--force`.
- An existing file is replaced only with `--force`. A link, folder or device is never written to.
  The file is written whole or not at all. A process killed while writing can leave a
  `.ak-render-*.tmp` file beside the output and, on a filesystem without hard links, an empty
  output file.
- `--dry-run` reads and checks everything, including that the folder can be written to, and leaves
  no file.
- `--json` prints one object: what was written and every warning, or the refusal and its
  diagnostics. Exit status is 0 on success, 1 when a file was refused or not written, and 2 when the
  command was asked for something it does not do.

## Package (`.akdesign.zip`)

A zip file:

```
manifest.json              format "akdesign-package", version 1, the hash and size of every file
design.akdesign            the design, with the bytes of its assets taken out
assets/<sha256>.<ext>      one file per distinct asset
history/0001.akdesign      earlier versions, only when asked for
```

- **The same design gives the same bytes.** Entries are stored uncompressed, sorted by name, with
  one fixed timestamp.
- **It reads back equal except unused assets.** The manifest records which assets had their bytes
  moved to a file, so the design comes back as it was written, less what is left out below.
- **It can be zipped again.** Deflated entries are read. The folder entries and `META-INF` manifest
  that `zip -r`, Python's `zipfile` and `jar` add are skipped, and so are `__MACOSX/` and
  `.DS_Store`. None of them is extracted. The whole package may sit inside one folder, as a file
  manager's compress action leaves it; every check applies to what is inside. Anything beside that
  folder, or a second level of folders, is refused: zip that one folder, or its contents.
- **It opens offline** when the design holds its asset bytes. An asset the design only references
  has no file, and a widget layer points to a file outside the design; both are warned about.
- **Fields this version does not know** stay in the design file and travel with it.
- **Drafts are never packaged.**

### Assets nothing uses

A design file can hold a picture that no layer uses: one edited outside Studio, or saved by an
older version. [Studio](canvas-studio.md#shapes-paths-and-pictures) removes a picture's bytes when
it deletes or replaces the last use, but leaves one that was already unused when it opened the file.
Package, YAML and JSON exports leave unused assets out and warn with their count. The design file is
not changed.

An asset is kept when any text or key in the design, in a field this version knows or not, equals
its id, or names its font family. Only the asset's own entry does not count. Fonts of the default
family are always kept. So an asset may travel that nothing shows, but one in use is not lost.

### History

Earlier versions hold content that was later removed, the names of who saved them and their notes.
They are left out unless `--include-history` is given. Every export says how many were left out,
and warns when they are in. Each version keeps the assets it uses, so it can be restored; an asset
only an earlier version used is not in a package without history. A version that had unused assets
left out no longer matches its revision hash, so the manifest records a second hash for it. A
revision's message and actor name travel up to 10,000 characters each; a longer one is refused.

The command line has history only when its input is a package that carries it. `writeDesignPackage`
also takes revisions from a revision store. `import` writes the current design and leaves the
package's history where it is, with a warning.

### What a reader refuses

A package is untrusted input. The whole directory is checked before anything is inflated, and each
entry is inflated no further than the size it declares. Refused: a name other than the ones above
and the skipped ones above (so no path traversal or absolute path), two names that differ only in letter case, symbolic links
and other special entries, encrypted, zip64 and multi-disk files, entries that overlap, a file over
a limit below, a checksum or SHA-256 that does not match, a file the manifest does not list or no
design uses, the same bytes in two asset files, an asset file whose ending contradicts its type, a
manifest that repeats a key, and a design that does not validate.

## YAML and JSON

JSON is the design file itself. YAML holds the same value. Both are read with the design file's
checks and diagnostics, and writing either keeps every value and unknown field.

The YAML read is the JSON-like part of it. Refused: anchors and aliases, directives, any explicit
tag other than `!!map`, `!!seq` and `!!str`, keys that are not strings, repeated keys, `.inf` and
`.nan`, and more than one document. A closer with nothing to close is refused while the file is
split into tokens, and parsing ends at the first syntax error. YAML is written only when reading it
back gives the same design. YAML has its own limits, and a design that passes them is exported as
JSON instead. In measurements the largest design that fit had about 5,000 layers of 44 values each,
or 12,000 layers of 19 values each. JSON has no such limit, only those of the design file.

## Editable HTML

Use an editable copy for a private handoff or to continue work offline.
**It contains the entire native design, including hidden layers, private
metadata and unused assets.** To share a frame publicly, use `--format html`.
A filename ending in `.html` alone always requests a published frame.

```sh
ak-render canvas export print.akdesign --format editable-html
ak-render canvas export print.akdesign --format editable-html --out workshop.html --dry-run --json
ak-render canvas export print.akdesign --format html --frame board --out public.html
```

The first command creates `print.editable.html` beside the input. This format
accepts the same four inputs as other exports. It accepts `--out` ending in
`.html` or `.htm`, `--force`, `--dry-run` and `--json`. The [file safety rules](#commands)
apply. There is no frame selection for this whole-design copy. Package history,
local drafts, agent grants and external widget files are never bundled. Widgets
remain references with visible placeholders. The command reports limitations
and the byte count, including in a dry run.

Open the file directly from disk. No server, account or network is needed.
The file contains the [Canvas SDK](canvas-sdk.md), fonts, embedded assets and a
preview for reading without JavaScript. In a current browser with JavaScript,
select a layer, drag or nudge a free layer with the arrow keys, or change plain
text and press **Apply**. Lock checks still apply. Use **Undo** and **Redo**
within this tab. Printing uses the last applied design. If you are still typing,
the printout notes that pending text is excluded. For styled runs, new layers and asset changes, download the
native source and open it in [Canvas Studio](canvas-studio.md).

- **Save a copy** builds an independent file with a fresh file identity. It
  retains stable design and layer IDs. Select a new, empty destination. If
  the picker is unavailable, write permission is denied, the target already
  contains data or the write fails, the browser requests a download instead.
  Cancelling the picker leaves edits in memory and starts no download.
- **Download editable HTML** always requests a separate file. **Download
  .akdesign** gives the original native format with the applied edits. Check
  downloads before closing the tab. There is no autosave, shared history,
  storage or automatic refresh of pinned frames.
- **Publish HTML** runs the same [frame exporter](#frame-export) as the CLI.
  It omits the editor, document identity and private source. Review picture
  metadata, cropping and other [sharing limits](#what-a-file-tells). The CLI
  can also write a separate layer report.

A copy must fit in 64 MiB including the preview, source, runtime and portable
font data. Native design and image bounds still apply. Include the bytes of
every asset. The exporter refuses fonts without editable embedding rights,
unavailable fonts and missing picture files. It carries a stored form of
compressed WOFF and WOFF2 fonts for the offline renderer while preserving the
original bytes in the native source. Decoding happens again in the browser.
If a browser lacks a required editing capability, the file explains the limit
and keeps a preview and native download where possible.

For Node, import the opt-in compiler separately. Supply a validated
`DesignDocument`, such as the `document` returned by a successful `parseDesign`.

```ts
import { compileEditableCanvas } from '@bestagentkits/render/canvas-editable';

const { html, bytes, warnings } = compileEditableCanvas(document);
```

From a checkout run `pnpm build` first. It writes the browser runtime beside the
compiler in `dist`. Run `pnpm exec vitest run tests/unit/canvas-offline.test.ts`
and `pnpm exec playwright test --project chromium --workers 1 tests/browser/canvas-offline.spec.ts`
to reproduce the offline edit, download and reopen checks. The automated picker
uses a test handle that writes to disk. The operating system dialog itself
needs manual verification.

## Frame export

```
ak-render canvas export <design> --format svg|png|jpeg|pdf|html [--frame <id|name>] [--out <file>]
                        [--scale <1-3>] [--timeout <ms>] [--chromium <path>]
                        [--force] [--dry-run] [--json]
```

One artboard or frame becomes one file. The input is any of the four that `export` takes, and the
rules above for the output, `--force`, `--dry-run`, `--json` and the exit status hold here too.
Exit status is also 2 when no frame or several frames answer to what was asked, and the refusal
names the frames; with `--json`, `error.frames` holds the `id` and `name` of every one of them.

- `--frame` takes an id, or else a name. It may be left out when the design has one artboard or
  frame.
- `--format` may be left out when `--out` ends in `.svg`, `.png`, `.jpg`, `.jpeg`, `.pdf`, `.html`
  or `.htm`. Without `--out`, the file is named after the input and placed beside it.
- The frame keeps its own rotation and flips; the file is the upright box around it. PNG, JPEG and
  PDF round that box up to whole pixels and are white where nothing is painted.
- The frame is drawn by the same layout and renderer as [Canvas Studio](canvas-studio.md).
- A [layer report](#layer-report) is written beside the file, as `<file>.report.json`. Both are
  checked before anything is written, and both are put in place or neither is. If one cannot be
  written, or the export is cancelled, no new file stays, and with `--force` the files that were
  there are put back.
- `--dry-run` writes nothing and starts no browser, so it does not find a browser that is missing,
  a font that the browser refuses, or a failed capture. It gives no size for PNG, JPEG and PDF.

| Format | What it holds |
| --- | --- |
| `svg` | Paths as paths, text as selectable text with its fonts embedded, pictures embedded. Shadows are SVG filters. No script and no external reference. Text links are not kept. |
| `png` | One picture at `--scale` device pixels per pixel (1 to 3). A large one is captured in bands and joined. |
| `jpeg` | The same at quality 90, in one capture, so it has a lower size limit. |
| `pdf` | One page at frame size (one pixel is 0.75 point), with text and links. A shadow is a picture of its own, and what casts it stays text and vectors, except as said under [Shadows and the edge of the file](#shadows-and-the-edge-of-the-file). The same design and the same browser give the same bytes. |
| `html` | One offline file without JavaScript, with a content security policy that allows only its own styles, pictures and fonts. |

PNG, JPEG and PDF use a local Chrome, Edge or Playwright Chromium (`--chromium` names one) through
`playwright-core`, `playwright` or `@playwright/test`. Nothing is downloaded, the page reaches no
network or file, and `--timeout` (default 60,000 ms) bounds the drawing. `--scale` goes with PNG and
JPEG; `--timeout` and `--chromium` with PNG, JPEG and PDF.

Ctrl-C (also `SIGTERM` and `SIGHUP`) at any point before the command ends stops the export with
`CANCELLED` and exit status 1, closes the browser and leaves neither new file, in every format.
Windows can stop a process without telling it; a folder named `.ak-render-*` may then stay beside the output, and it
is safe to delete.

### Fonts

The export stops instead of drawing text in another family:

| Code | Meaning |
| --- | --- |
| `FONT_MISSING` | A layer asks for a family that is neither in the design nor bundled. |
| `FONT_NOT_LOADED` | A font file of the design cannot be read, or the browser refuses it. |
| `FONT_NOT_EMBEDDABLE` | The font's own embedding rights forbid it: SVG and HTML need permission to embed for editing; PNG, JPEG and PDF need permission to print. |

A weight or slant is another matter. When the family has no face of the weight or italic that a text
asks for, the text is drawn in the nearest one the family has. The export warns with `FONT_STYLE`,
and the report marks the layer `converted` with the style asked for and the style drawn.

Characters that a font does not have are drawn by whatever shows the file, or by the machine that
makes a PNG, JPEG or PDF. The report names those layers, and the export warns. The bundled families
are embedded whole or by script, as in Studio.

PDF text is embedded as Chromium embeds it. With the bundled variable fonts that is glyph outlines
(Type 3 fonts): it can be selected and searched, but a design tool may import it as shapes.

### Shadows and the edge of the file

A layer counts as outside the frame only when none of its paint reaches it: its box, stroke, outer
shadow and the ink of its text are all looked at.

The file is the size of the frame, so the frame's own outer shadow and outside stroke are cut off at
its edge. The export warns with `FRAME_PAINT_CUT` and the report says so on the frame's layer. To
keep them, put the frame inside a larger artboard, with room around it, and export that artboard.
Artboards only sit at the top level, so when the exported layer is itself an artboard, change its
type to frame first.

An ellipse whose stroke is wider than the ellipse itself is filled solid in a PDF, while Chromium leaves
a hole in its middle on screen and in the other formats. Print output in Chromium draws it that way.

A shadowed box shows everything that leaves it, such as text too long for it or an outside stroke,
and casts its shadow from that too.

In a PDF, a shadow is drawn apart from what casts it, so that text and links under it stay text and
links. That holds while no more than three shadowed boxes that cast from their content are held one
in another. When more are, the outermost of them and all inside it are part of one picture: their
text cannot be selected and their links are lost. The export warns with `SHADOW_RASTERIZED`, naming
the links, and the report marks those layers `rasterized`. Drawing each such level takes time, about
half a second on a page of 900 by 900 pixels, so very deep nesting may need a larger `--timeout`.

### Layer report

```json
{ "format": "html", "frameId": "page", "limits": ["..."],
  "layers": [{ "id": "page", "outcome": "editable" },
             { "id": "secret", "outcome": "omitted", "reason": "hidden" }] }
```

Every layer under the frame appears once: `editable`, `converted`, `rasterized` or `omitted`, the
last three with a reason. `editable` means the layer is still its own shape or text in the file, not
that the file can be opened as a design again. In PNG and JPEG every visible layer is `rasterized`.
Layers inside an instance are named `<instance id>/<definition id>`. `limits` lists what the format
cannot carry at all. Package, YAML and JSON carry every layer and write no report.

### What a file tells

A file you send holds more than the eye sees. In SVG, HTML and PDF:

- **Left out:** hidden and fully transparent layers with everything inside them, layer names, notes,
  comments, ids, history and file paths. A bundled or embedded font keeps its family name, and text,
  links (PDF and HTML) and picture descriptions are content.
- A nested frame under a hidden or fully transparent layer cannot be exported
  directly by ID or name. Show its ancestors first.
- **Cropped pictures are whole.** A picture that a layer shows only part of is embedded as its
  original file, with the cut-away part in it. The export warns with `CROPPED_PICTURE` and the
  report names the layers. Export PNG or JPEG to send only what shows.
- **Picture metadata is kept.** Pictures are embedded as their original files, so EXIF, XMP and
  comments go with them, which can say when, where and with what a photo was taken. When a picture
  carries such data, the export warns with `PICTURE_METADATA` and the report names the layers.
  Replace the picture with a copy saved without it, or export PNG or JPEG.
- **Layers outside the frame** that are not hidden stay in the file. The export warns with
  `OUTSIDE_FRAME`. Hide them to leave them out. Content that a clipping box covers in part is also
  whole in the file.

The report beside the file names layers by id and is for you; it does not need to be sent along.

Other warnings: `FONT_FILE` (something about a font file of the design) and `LAYER_CHANGED` (a
widget drawn as a placeholder, a layer type this version does not know, a picture drawn as a grey
box, or characters a font lacks).

### Freeform and responsive limits

An exported frame is a fixed composition, not a responsive page.

- The HTML keeps the frame's size and proportions. In a narrow window it is scaled down as a whole;
  it never reflows, and text never rewraps. Browsers without CSS `atan2` scroll instead of scaling.
- Auto layout is written as flex boxes with the sizes the design resolved to, so the boxes do not
  grow or shrink with their content. The layers of a wrapping box are placed where the design put
  them, so that its lines break as designed. Other layers are placed at fixed positions. Constraints and
  `fill` or `hug` sizing are not kept.
- Reading order is layer tree order, which is also paint order, not the order by position. Layers
  are plain boxes: no headings, lists or landmarks are inferred.
- A box with an inner shadow, and a box that casts its shadow from what it holds, is drawn as one
  inline SVG with that content, and the report says so. Its text stays selectable and its links work.
- The page's title is "Design frame" and its language is undetermined; set both before publishing.

### Checking an export elsewhere

The tests open the SVG and HTML in Chromium and read the PDF's structure. They do not prove how
other programs show the files. To check one:

1. Export a frame with text, a shadow, a cropped picture and a path, as `svg`, `pdf` and `html`.
2. Open the PDF in Acrobat and Preview: one page, same look as Studio, text can be selected.
3. Import the SVG and the PDF into Figma and Illustrator: paths stay editable; note what becomes
   outlines or pictures.
4. Open the SVG and HTML in Safari and Firefox, and the HTML in a window 320 px wide.

## Limits

The writer and the reader apply the same ones ([`limits.ts`](../src/canvas/io/limits.ts)). The
design file's own [limits](design-files.md) apply as well.

| What | Limit |
| --- | --- |
| Package file | 264 MiB |
| All files in a package together, uncompressed | 256 MiB |
| Entries in a package | 4,096 |
| `manifest.json` | 8 MiB and 500,000 values |
| All designs in a package together, current and earlier | 10,000,000 values |
| One design in a package | 1,200,000 values |
| Distinct assets across those designs, as base64 | 128 MiB |
| One design file, JSON or YAML file | 64 MiB on disk, 48 Mi characters parsed |
| Values in one design | 2,000,000 |
| Lexer tokens and lines inside them in a YAML file | 1,500,000 |
| `[` and `{` in a YAML file | 400,000 |
| Double-quoted text in a YAML file, quotes included | 8,000,000 characters |
| One asset | 16 MiB |
| Earlier versions in a package | 100 |
| Revision message or actor name | 10,000 characters |
| PNG | 16,384 wide, 65,535 high, 16,384² pixels |
| JPEG | 16,384 a side and the pixels of one capture |
| PDF page | 19,200 pixels a side |
| Pictures and fonts inside one SVG or HTML file | 192 Mi characters |

A picture past a limit is refused with `EXPORT_TOO_LARGE` before a browser starts. The browser
drawing a 4,000 by 28,000 PNG of 200 shadowed shapes took about 0.5 to 0.8 GB (proportional set
size, sampled on Linux).

Values are commas and opening brackets outside strings, counted before parsing. The designs of a
package are counted together before the first is parsed. Nothing parsed from an earlier version is
kept, so memory goes with the largest design and with the bytes of the package and its assets, and
the total of values is bounded for time. The writer checks each earlier version as the reader will,
and stops as soon as the package is too large. A design too large for a package still exports as
JSON when it fits a JSON file; past that, make it smaller or split it. Versions too large to travel
with a design can be left out.

Measured on a shared, busy 4-core Linux machine with a 2 GB JavaScript heap, as peak resident memory
of the whole process, which also holds file bytes outside that heap. The layers are text, shapes,
images and 24-point paths, 44 values each, and share one small picture. Times vary with the load.

| Designs in the package | Write | `import` | `export --include-history` of it |
| --- | --- | --- | --- |
| 10,000 layers and 20 earlier versions (212 MiB) | 30 s, 0.8 GB | 24 s, 0.5 GB | 43 s, 0.9 GB |
| 2,000 layers and 100 earlier versions (204 MiB) | 32 s, 0.6 GB | 18 s, 0.4 GB | 48 s, 0.8 GB |
| 900,000 values with 22 MiB of assets and 7 earlier versions (158 MiB) | 114 s, 1.7 GB | 66 s, 1.6 GB | 170 s, 1.7 GB |
| 1,150,000 values and 7 earlier versions, 96 MiB of distinct assets (253 MiB) | 130 s, 2.2 GB | 76 s, 1.8 GB | 183 s, 2.4 GB |

The last row is the largest memory measured. Also measured: a history whose assets carry large
unknown fields (251 MiB) exported again at 2.0 GB, and reading the costliest YAML file tried within
the limits took about 2.0 GB. These are the worst shapes tried, not a proven ceiling.
