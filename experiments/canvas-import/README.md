# Static snapshots to editable Canvas layers

Repository-only P4 experiment for [#270](https://github.com/bestagentkits/ak-render/issues/270).
Use local snapshots and code you have permission to inspect. The public CLI,
Studio, Worker, SDK and [release gate](../../docs/canvas-matrix.md) are unchanged.

The importer reads one HTML or TSX file, a stylesheet and a list of approved raster
assets. It creates a native artboard, editable text and image layers, flex frames
and reusable components. It never opens a website, evaluates a component, follows
a URL, resolves project imports or embeds a web view. Source files stay in place.
Keep them and the private origin report. The design becomes the editable document.

## Run the example

Start at the repository root with Node 22.24.0 and pnpm 9.15.0.

```sh
pnpm install --frozen-lockfile
pnpm build
cd experiments/canvas-import
pnpm install --frozen-lockfile --ignore-scripts
node cli.mjs tsx coast 768 fixture/coast.tsx fixture/coast.css --asset coast.png fixture/coast.png
```

Read the preview, especially `omitted`, `approximations` and layer warnings.
Replace REVIEW with the digest from that preview and choose a **new** directory.

```sh
node cli.mjs tsx coast 768 fixture/coast.tsx fixture/coast.css --asset coast.png fixture/coast.png --approve REVIEW ./coast-768
```

Use an existing parent directory. Open `result.akdesign` in Local Studio and check
the layers against the original. A complete export also has `origin.json`. If a
write is interrupted, discard that directory and retry in a new one. Existing files
and directories are never overwritten. Use `html coast 768 fixture/coast.html`
instead of the first three arguments and source path for the HTML version.

Only explicit local paths supplied on the command line are read. Repeat
`--asset ALIAS PATH` for each approved file. A bare alias such as `coast.png`
in the markup must match that list. Remove private data from image files first.
The original image bytes, including any metadata, become part of the design.

## Supported input

- One outer flex container. Give each layer a unique literal `id` and one or more
  classes. Keys start with an ASCII letter and contain up to 64 letters, digits,
  underscores or hyphens. Plain text belongs in its own element. Scripts, handlers,
  active content, mixed markup, unknown attributes, hidden layers, missing pictures
  and unsupported expressions are omitted or reported. No source markup is stored
  in the design. Omitted regions take no space and can move other layers.
- [HTML](fixture/coast.html) uses `data-component` to name a reusable layout.
  Every descendant has a unique `data-slot` within the component. Matching calls
  need the same structure and styling. Values can differ. Different structures
  and incomplete component uses are isolated.
- [TSX](fixture/coast.tsx) uses a named default function with a final static JSX
  return. A local component is a named function returning JSX in one statement
  with plain destructured props. Each self-closing call supplies literal strings,
  forwards `id` to the root and uses the same slot markers as HTML. Text and image
  slots can read these props. JSX text or string props with an ampersand are
  omitted for review before whitespace normalization. HTML character references
  are decoded by the HTML parser and have no writable source range.
  Nested component calls and dynamic state are outside
  the subset. Module statements and function setup are never run. Runtime behavior,
  conditional rendering and event semantics require a separate review.
- [CSS](fixture/coast.css) uses single class selectors in source order and integer
  `min-width` or `max-width` media queries. Import one width at a time. Flex rows
  support fixed widths and equal shares with `flex: 1`. Columns stretch or take
  fixed pixel widths. Supported values include uniform padding and gaps, alignment,
  radius, six-digit colors, AK Geist, pixel sizes, unitless line heights and letter
  spacing. The reference assumes border-box sizing and zero browser margins.
  Unknown layout properties isolate their region. Unrecognized selectors,
  imports, important declarations and ambiguous origins stop the import.
  Browser defaults, inherited styles and intrinsic sizes can differ.
- Use 240–4096 CSS pixels. Limits are 256 KiB of UTF-8 markup, 64 KiB of CSS,
  1,024 declarations, 3,000 visited nodes, depth 24, 500 mapped layers and
  256 Ki UTF-16 units of expanded text. Up to 16 PNG, JPEG or WebP images,
  2 MiB each, 8 MiB total and 16,777,216 pixels in total. The native image
  probe checks headers. Inspect actual decoded output before publication.

## Private origin contract, version 1

`inspectSnapshot(session, input)` returns `{document, report}` without applying
changes. Supply `{namespace, format, source, css, width, assets}` where `assets`
is a map of aliases to bytes. Pass the reviewed digest to
`importSnapshot(session, input, report.review)` to apply one native, undoable
batch of top-level inserts and asset additions. Creation never updates existing
IDs or changes locks. Source, CSS, asset, viewport, namespace, result or session
drift invalidates review. The digest detects drift and grants no permissions.

The report records source and CSS SHA-256 values, approved asset hashes,
selected breakpoints, native `baseHash`, `revision`, `resultSha256` and `frame`.
Each entry in `layers` identifies its origin with `key` (the HTML ID, or
`instanceId/slot`) and `id` (the corresponding resolved Canvas key, including
the instance path). These identities survive text, order and viewport changes.
The namespace must remain stable. Never infer renames from text.

`start` and `end` are zero-based UTF-16 offsets with exclusive end. The enclosing
range identifies the source element. A component's children can reference its
template, while `fields.text` can point at the individual call's prop.
`fields` holds exact text, alt and image literals when available. `styles` maps
active properties to CSS value ranges. Each span includes its SHA-256 and syntax
(`html-text`, `jsx-text`, `html-attribute`, `jsx-attribute` or `css`). Quotes
are excluded. Normalized, entity-decoded or missing ranges are read-only.
A range can serve several layers and widths. Reparse and check all hashes, scope,
locks, shared consumers and syntax before proposing any change. The report gives
no authority to rewrite a file.

## Evidence

Run `pnpm test`, then `pnpm --silent compare` here with Chromium 153 available.
The comparison uses only the supplied fixture, the checked-in [original print](fixture/print.mjs)
and embedded fonts, with scripts and network disabled. It compares the reference HTML
and native offline HTML against the same frame geometry. It parses the TSX without
executing it and requires identical reopened native bytes from HTML and TSX.

[Recorded run](results/geometry.json) on Linux x64, Chromium 153.0.8010.12.
Nine widths covered both sides of all three breakpoints. Across 342 box comparisons
the largest source deviation was 0.0438 CSS pixels and the largest native export
deviation was 0.0281. The gate allows one CSS pixel. The runner prints a fresh
directory containing designs, reports, self-contained HTML and PNG files.
This single Vietnamese sample does not establish general web or framework fidelity.
