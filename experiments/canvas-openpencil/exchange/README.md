# Offline .fig exchange experiment (#258)

**Production stays closed.** [ADR 0009](../../../docs/adr/0009-canvas-backend.md)
still applies to import, export, clipboard and storage. This directory is outside the
published package. [The evidence](../results/fig-exchange.json) measures the pinned files
and an AK rendering of each projection. Opening and editing a copy in Figma, pasting into
Figma and comparing live Figma renders remain **unverified**.

## Inputs and permissions

[sources.json](sources.json) is the allowlist. The runner checks SHA-256 for every file
and each external licence before opening the corresponding samples. Bring two local
directories, each containing its original `LICENSE` and the named files directly inside.
The scripts never fetch them. No third-party artwork or exported copies are checked in.

| Set | Origin | What it establishes |
| --- | --- | --- |
| ak (10) | [AK-authored graphs](../fig-samples.mjs), [pinned binaries](../results/samples/) | Synthetic P0 probes from OpenPencil 0.18.0. The prototype already lost its click when this SDK wrote the graph. |
| sketch (10) | [Sketch's fig2sketch tests](https://github.com/sketch-hq/fig2sketch/tree/b2166405694b63838aa8c796a2382116dfe2916b/tests/data), [MIT](https://github.com/sketch-hq/fig2sketch/blob/b2166405694b63838aa8c796a2382116dfe2916b/LICENSE), © 2022 Sketch B.V. and contributors | Independent converter fixtures. The authoring application for each file is unconfirmed. |
| openpencil (1) | [OpenPencil's variable override fixture](https://github.com/open-pencil/open-pencil/commit/85b83cf0505cff720a49b50e0177be8b3b83273c), [MIT](https://github.com/open-pencil/open-pencil/blob/85b83cf0505cff720a49b50e0177be8b3b83273c/LICENSE), © 2026 Danila Poyarkov and OpenPencil contributors | Upstream describes creating this one in Figma. The 41,243-byte file matches the upstream Git LFS SHA-256. The pointer alone is rejected. |

The byte-identical [figler mirror](https://github.com/open-pencil/figler/blob/5a0ef2b5188e3b85b63697d51231f14041a6a4ba/test/fixtures/openpencil/variable-override-precedence.fig)
is another source for the last file. Keep the MIT notices with any local copies or
derived visual material. Preserve the committed synthetic files. Running the historical
`fig-roundtrip.mjs` writer in place can change IDs and invalidate the hashes.

## Reproduce

Use Node 24, the pinned pnpm version and Playwright's CI Chromium 153. From the repository root run

```sh
pnpm install --frozen-lockfile
pnpm exec tsc -p tsconfig.build.json
cd experiments/canvas-openpencil
pnpm install --frozen-lockfile
node --test exchange/adapter.test.mjs
node exchange/evidence.mjs --sketch /local/sketch --openpencil /local/openpencil --fallback-copy
```

The test command needs only the synthetic inputs. The last command exercises **all** files
and checks the tracked report. `--fallback-copy` consents to an in-memory experimental
re-encode of these fixtures. No `.fig` file is written. Append `--png /new/local/directory`
for PNG comparisons, using a new folder outside this repository. Append `--record` only to
regenerate the report after reviewing an intentional change. Browser rasterization may
differ across platforms and browser versions. Inspect differences instead of replacing a
baseline to make a check pass.

## Safety and edit boundary

`openFixture(bytes)` rejects unpinned bytes before invoking the SDK. This limits the
experiment to reviewed archives. It offers no isolation for arbitrary files. It returns

- `source()`, a fresh copy of the original bytes on each call. Keep the original .fig
  as a sidecar. It is the only complete source.
- `design`, a canonical string accepted by AK's `parseDesign`. The source digest
  identifies the revision. Each visible page becomes a group with its own local origin.
  `layers` and `sourceOnly` expose the mapping and limitations before any save.
- `plan(editedDesignText)`, which parses and replays a complete revision under AK locks.
  A plan with `ok: false` cannot write. For a valid plan inspect `risks` and `edits`.
  `write()` cancels. Only `await plan.write('fallback-copy')` attempts an isolated copy.

The adapter accepts opacity and translations representable exactly in the source's
float32 fields on eligible unlocked page children. Translations require an identity
linear transform. It also exercises editing one-line Latin text, including Vietnamese,
with unchanged UTF-16 length and grapheme boundaries, no cached glyph positions and
no changed runs. Unknown edits, lock changes, unsupported descendants, reparenting and
partial application are refused. The experiment requires an original sidecar. It cannot
create a native Figma document from arbitrary AK artwork.

The writer patches fields by source record GUID in the original schema. It re-opens
the result, checks the entire decoded archive against the intended patch, compares
non-canvas ZIP payloads and compares the reprojected AK document to the requested one.
Any drift cancels the copy. A successful copy still retains the **old thumbnail** and
may contain hidden layers, old text, plugin metadata, images and other private data.
It is unsuitable for redaction. The SDK might omit information it cannot decode. The
original is always retained separately. A generated copy is checked in this transaction
only and cannot become another trusted input automatically.

## Reading the report

The report records SDK and browser versions once for all features. Each `layers` tuple
uses the columns named at the top of the report. Record indices are zero-based in the
decoded Kiwi archive. A null index means an expanded instance child. `sourceOnly` lists
every other record, including the document and page records, variables and resources
the scene did not expose. The runner requires each archive record exactly once.
`verifiedEdit` lists the fields actually patched and checked in each fixture.
`permittedRootEdits` describes the candidate fields, subject to validation and locks.

Each comparison uses Chromium offline at device scale 1. Counts include a pixel if
any RGBA channel differs. The optional `roundtrip` image shows three 640 × 360 panels
in order, original AK projection, requested edit and re-opened AK projection.
`editPixels` compares the first two. A zero can indicate occlusion, a locked layer
or an invisible change. `reopenPixels` compares the last two and must be zero.
The external archives also carry real PNG thumbnails. Each `preview-pageN` image
shows the source thumbnail beside one projected page at the archive's rectangle,
background and dimensions. `changedByPage` reports every page as the metadata
does not reliably identify which page the thumbnail depicts. Differences include
missing features, page choice, font fallback and antialiasing. A stale embedded
thumbnail is only a reference. The 1 × 1 synthetic placeholders are excluded.

## Compatibility matrix

OpenPencil core, scene-graph, fig and kiwi are 0.18.0. Chromium is 153.0.8010.12.
The 21 inputs include 476 raw records and 272 projected scene layers, including
expanded children. A successful re-encode verifies the requested change and preservation
of other decoded records. It provides no guarantee of native Figma semantics.

| Feature and example | Projected into AK | Checked on the way back and limitations |
| --- | --- | --- |
| Geometry, constraints and layout · `constraints`, `autoLayout`, `stacks_wrap` | Boxes, constraints, row/column, alignment, spacing, padding and wrap | Root translation and opacity. Nested sizing, wrapping and source reflow can differ. No editing layout semantics. |
| Text · `text` | UTF-16 ranges, weight, size, tracking, line height and glyph colour | The probe changes only **Việt → việt**. The original runs stay intact. Font substitution and line breaks vary. |
| Masks · `mask` | Locked ellipse | A style edit must fail. This is the sole read-only round trip. No mask compositing in AK. |
| Paths · `path`, `vector`, `structure` | Cubic handles, disjoint contours and simple filled regions | The complex vector projects to separate faces and strokes. Joins can differ. Raw vector blobs are compared. No path edits. |
| Components and variants · `variants`, `sections`, `prototyping_swaps_and_instances` | Component definitions and simple axis/value names | Instances are static, locked trees. Their bindings, overrides and component properties live in the archive. |
| Variables · `variables`, `variable-override-precedence` | A single-mode solid colour binding maps to a token | String variables, modes and precedence remain source-only. Preserving records does not demonstrate override behaviour in AK. |
| Effects and paints · `effects`, `gradient`, `corners`, `noise_and_grain`, `broken_images` | Basic shadows, solid colours and strokes, gradient stops and radii | Transforms, noise, smoothing and stroke details can differ. Image fills remain in the archive. The deliberately broken references are never resolved. |
| Navigation · `prototype`, `prototyping`, `prototyping_components`, `prototyping_swaps_and_instances` | One direct click edge among 25 raw interaction entries in three Sketch files | No overlay, swap or transition semantics. Test the synthetic graph before and after the original SDK writer to expose its missing reaction. No fabrication of a replacement. |

The visual probe loads the embedded AK fonts before taking real browser screenshots.
The three `ink` values count pixels distinguishable from the background in each panel.
All panels must contain ink. Only the mask must show no edit. The text probe must show
a change with its position and opacity held constant (#444). A matching pair of blank
images fails this check. The results do not establish an interchange standard or
satisfy the remaining native checks in ADR 0009.

Reviewing the external thumbnails also shows concrete projection losses. On page 2 of
`variable-override-precedence`, “Button-sm” and “Learn more” wrap onto two lines
(`font-and-layout`). Vector corners in `corners` lose rounding (`path-corners`).
The path in `vector` has small gaps between independently stroked edges
(`vector-as-faces`, `stroke-details`). These discrepancies block a fidelity claim
even when the same AK projection is stable across an export and re-import.

Paint annotations follow the final AK fields (#445). Layers 2 and 3 in
`noise_and_grain` lose their text gradients (`text-gradient`, `text-paint`).
AK ignores a group's own shadow, so layer 2 of `structure` reports `group-shadow`
as a limitation. The runner checks each layer's solid colours, tokens, gradient
stops, solid strokes and shadows against the serialized projection, including the
paths created for a split vector.

## Prototype probe

After the same install and build, run this from `experiments/canvas-openpencil`
with the pinned Sketch fixtures and licence above.

```sh
node exchange/prototype.mjs --sketch /local/sketch --fallback-copy
```

Only this opt-in probe projects overlay and dissolve interactions into
[typed AK links](../../../docs/canvas-prototype.md). Its inputs are the pinned
test hashes in `sources.json`. It checks the licence and file hashes locally.
The baseline probe remains unchanged.

| Sketch fixture | Interactions | Click navigation | Click overlay | Of these, dissolve | Source only |
| --- | ---: | ---: | ---: | ---: | --- |
| prototyping.fig | 19 | 1 | 14 | 0 | 1 swap, 3 close |
| prototyping_components.fig | 2 | 0 | 2 | 2 | — |
| prototyping_swaps_and_instances.fig | 4 | 0 | 3 | 2 | 1 swap |

The projection keeps page groups. Two links lead to component definitions.
These are structural checks, not standalone playable screens. See the per-layer
warnings for grouped targets, timing, overlay placement, dismissal and the five
source-only actions. Native hover and Back are outside this probe.

On `prototyping.fig`, the runner redirects the overlay in record 49 and navigation
in record 61 to frame 36. Only the destination of an existing direct click on an
eligible child can change, to a frame on the same page. The adapter lists eligible
targets in `redirectTo`. It refuses a new trigger, action or transition. Cancellation
is the default. With explicit consent the runner generates copies of all three
archives in memory and decodes them again. It checks the whole archive against
the expected two ID edits in the first copy, no changes in the others, exact AK
reprojection and unchanged original bytes. It never opens a Figma client. Native
playback, authoring and clipboard fidelity are still unverified.
