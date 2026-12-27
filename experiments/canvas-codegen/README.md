# Reviewed Canvas handoff

Repository-only P4 experiment for [#267](https://github.com/bestagentkits/ak-render/issues/267).
It is outside the release matrix and the published package. A local map turns a chosen native
frame into React TSX, a Vue single-file component, scoped CSS, embedded fonts and a list of
Tailwind utilities. The design remains canonical. No project path is accepted.

## Prepare and inspect

From the repository root, use Node 22.24.0 and pnpm 9.15.0. Install both lockfiles once.
The root supplies the Canvas sources, esbuild and Playwright Chromium 153.

```sh
pnpm install --frozen-lockfile
pnpm exec vitest run tests/unit/canvas-codegen.test.ts --maxWorkers=1
cd experiments/canvas-codegen
pnpm install --frozen-lockfile --ignore-scripts
pnpm exec tsc -p tsconfig.json
pnpm exec tsx handoff.ts fixture/journey.akdesign fixture/system.json
```

Review the native design, [component map](fixture/system.json), mapped layers, omissions,
warnings and intended adapter. Passing the exact `report.review` value returns candidate files
on stdout. The digest binds the input bytes, map and proposed file hashes. It detects drift.
It cannot identify who reviewed the proposal or grant any editing rights.

```sh
pnpm exec tsx handoff.ts fixture/journey.akdesign fixture/system.json --approve "$REVIEW"
```

The command never reads a target project, imports its code, writes files or deploys. Keep the
report private. Before any manual integration, inspect a separate diff against the current
project, confirm locks and ownership, build both sides, check accessibility at target widths
and test existing events, state and data access. Preserve host logic and pinned revisions.
Discarding the candidate leaves the original design and project unchanged.

## Adapter and source map

A version 1 map sets `frame` to an artboard or frame ID, `lang` to `vi` or `en`, and `width`
to `fluid` or `fixed`. `layers` selects resolved keys. `components` maps a definition ID to
all its visible instances. Missing targets, ambiguous bindings, extra fields, arbitrary tags
and unknown props are refused. Adapters come only from the fixed local `./design-system` module.
Compare the typed [React](fixture/react.tsx) and [Vue](fixture/vue.ts) examples.

| Binding | Allowed props | Semantics |
| --- | --- | --- |
| `Panel` | `variant` of `paper` or `ink` | Section containing the mapped children |
| `Heading` | `level` of 1, 2 or 3 | Heading at the chosen level |
| `Label` | `tone` of `accent` or `muted` | Text span |
| `article`, `section`, `aside`, `div` | None | Container |
| `p`, `span` | None | Text |

Unmapped instances expand with a warning. Unmapped text becomes a paragraph. Shapes are
decorative. A design that uses a shape to convey meaning needs text before handoff.

The private `report` includes version 1, `sourceRevision` from `designHash`, `frame`,
`mapSha256`, candidate `hashes`, token-to-variable pairs and an ordered `layers` list.
Each layer carries `key`, `parent`, `selector`, `binding`, inherited `locks`, `unsupported`
and `warnings`. `key` is the native resolved key, including instance paths such as
`noon/description`. The selector is a class without a leading dot, computed as `ak-` plus
the first 20 hex digits of SHA-256 over UTF-8 `JSON.stringify([document.id, frame, key])`.
It survives reordering, content edits and mode changes. Re-resolve from the source and check
the revision and all file hashes before using a mapping. Never infer a rename from text.
The separate `omitted` list accounts for unpublished descendants without copying their text.

## Rendering limits

The implementation reuses the native parser, visibility and font checks in `prepareFrame`,
and the resolver's `layerCss`. Fluid frames follow available width up to the authored width.
Nested rows, columns, fill, hug and fixed children use flexbox. Fixed frames retain pixel
coordinates. Mode values resolve at generation time. Only referenced tokens become CSS
variables. Numeric variables are unitless and lengths use `calc`. Review token names before
publication. Load a single revision of the stylesheet per document and frame.

Text style comes from the first nonblank fragment. Leading and trailing line breaks
keep their line boxes. Text without a readable fragment blocks generation.
The selected frame clips its output even when clipping is off in the design. A layer
entirely outside that viewport or a nested clipping box blocks both files. Partial
clipping produces a warning. The full text of a partly visible layer remains in the
component and accessible to readers. Remove any sensitive material before generation.
Rotations and mirrors within the selected frame are unsupported.

Generate Tailwind 3 utilities from **only** `utilities.txt` using the `tw-` prefix with
preflight disabled. Then load `fonts.css` and `canvas.css`. The fixture does this with
PostCSS. Design text never becomes Tailwind input, markup, executable expressions or CSS.

This subset supports unstyled ranges of text, a single solid fill, rectangles, ellipses
and uniform radii. Images, paths, rich text runs, links, strokes, shadows, gradients,
interactive layers, wrapped containers and freeform children of fluid layouts block the
whole candidate. A transparent flow item would leave a gap, so it also blocks emission.
Inspect the per-layer reasons in `status: unsupported`. Invalid sources and maps, failed
native preparation and stale reviews stop with an error. Input files are bounded to
48 MiB of design and 128 KiB of mapping, then 2,000 expanded layers and one million text
code units per selected frame.

## Render checks

Run `pnpm --silent compare` here. It builds **only** the checked-in fixture and adapters in
a new scratch directory. It prints measurements to stdout and the path of a fresh temporary
directory with screenshots, reports, source candidates and standalone rendered HTML to stderr.
The React and Vue builds run their own type checks and use the same real Tailwind output.
Chromium visits offline server-rendered HTML with JavaScript disabled, then mounts each
framework on a fresh page and resizes it. The test checks semantic headings and typed props,
embedded font loading, overflow, private text omission, absence of remote requests and every
visible layer box against a native layout recomputed at that width. It requires matching
screenshots across framework and rendering modes and a maximum geometry difference of 1 CSS px.

[Recorded run](results/geometry.json) on Linux x64, Chromium 153.0.8010.12, light and dark
modes, one page at a time. All 24 page renders passed. The maximum difference across 576 layer
boxes was 0.0438 CSS px. The comparison is against source bounds. Pixel equality is between
framework outputs. Eight more renders check multiline Vietnamese text
with token and literal styles in a fixed 200 × 80 frame, including hit testing on both
sides of the clipping edge. These fixtures do not establish general fidelity.
