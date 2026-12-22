# ADR 0009 — Canvas backend for `.akdesign`

- **Status:** Proposed (needs owner approval)
- **Date:** 2026-12-22
- **Scope:** the canvas editor (epic [#247](https://github.com/bestagentkits/ak-render/issues/247),
  feasibility issues [#249](https://github.com/bestagentkits/ak-render/issues/249) and
  [#250](https://github.com/bestagentkits/ak-render/issues/250)). The spike lives in
  `experiments/canvas-openpencil/`, which the npm package does not ship. Non-editable compiler
  output is unchanged; the editable runtime gains a conditional delete (`deleteIf`) that the
  design store uses.

## Context

The canvas needs a scene model, safe edit commands for people and agents, a renderer and exchange
with other tools, all offline and deterministic. The candidate was the OpenPencil SDK: MIT packages
`@open-pencil/{core,scene-graph,canvaskit,fig,kiwi,vue}` 0.18.0 on npm.

## Decision

AK owns the document, the commands, the locks and the history (`src/design/`). OpenPencil is not a
runtime dependency. Its `.fig` codec is the one part worth adopting later, behind an import/export
adapter, once someone has verified it against Figma.

| Module | Decision | Evidence | Fallback or next step |
| --- | --- | --- | --- |
| Document and scene model | Replace with `.akdesign` | The spike found no native format (it saves `.fig`) and one node id changed on reopen. SDK types were not inspected | — |
| Commands, locks, history | Replace with `src/design/commands` | A write to a locked node is accepted | — |
| Renderer | Defer the SDK; start with SVG/DOM, **provisionally** until a GPU run | Table below | Raw CanvasKit behind the same model if pan cost at 20k matters |
| Text shaping | Use the browser | SVG/DOM text shapes Vietnamese with no extra payload | CanvasKit plus fonts (HarfBuzz) if line breaks must match across machines |
| Auto layout | Defer; Taffy (WASM, 259 KB) is the candidate | `.akdesign` already stores the container and item settings | A small own row/column solver |
| Vector paths | Own `path` nodes | Schema holds cubic subpaths | The SDK's `svgToVectorPaths` worked on the spike's path (1 path, 4 segments) |
| `.fig` codec (`@open-pencil/fig`, `kiwi`) | Adopt later behind an adapter | Self round trip below | No `.fig` support |
| HTML, SVG, PNG, PDF export | Own, from the `.akdesign` model | SDK export keeps Vietnamese text in SVG, but runs from its own scene graph | — |
| Vue UI SDK | Do not adopt | Adds Vue (>= 3.5.43 is wanted by a transitive dependency) to a repository with no UI framework | — |

## Evidence

All runs: headless Chromium 159 in a Linux container with software GL. No GPU, Safari, Firefox,
iOS or IME claim follows from them.

### Offline round trip (nested card, Vietnamese text, SVG path, reused instance, locked widget)

- Create, edit, save `.fig`, reopen, agent patch and undo all ran with no network request refused:
  every asset was served locally. Saving the same graph twice gave the same bytes.
- Reopening kept all 10 nodes. The id of the instance's child text layer changed (the page id did
  not), the page size changed from 0 to 100, and plugin data was added. Widget plugin data
  survived.
- The agent patch changed only its target and undo restored an empty diff.
- The instance showed an edited definition after reopen only because the script called
  `syncInstances` by hand; automatic propagation was not observed.
- The write to the locked widget was accepted.
- 18.3 MB loaded (script 2.3 MB gzip; CanvasKit WASM 10 MB; fonts), JS heap about 33 MB
  (`results/scenario.json`). For comparison, the whole `src/design` model is 20 KB gzip
  (`results/model-bench.json`).
- Packaging needs four bundler workarounds outside Vite: stubs for Node built-ins, `?url` imports,
  copying `new URL(..., import.meta.url)` assets and renaming three files all called `worker.js`
  (save hung without this while building the spike; the results do not record it). Opening from `file://` was not exercised; browsers refuse ES modules
  and `fetch` there, so a single-file editor would need inlining.

### Rendering, first frame / pan frame in ms

| Layers | OpenPencil WebGL | OpenPencil software | CanvasKit WebGL | CanvasKit software | SVG DOM |
| --- | --- | --- | --- | --- | --- |
| 100 | 696 / 21 | 148 / 15 | 93 / 8 | 12 / 7 | 9 / 14 |
| 1,000 | 1,578 / 70 | 1,037 / 40 | 131 / 31 | 49 / 20 | 20 / 13 |
| 5,000 | 3,119 / 176 | 1,829 / 114 | 196 / 56 | 108 / 35 | 71 / 25 |
| 20,000 | 8,443 / 547 | 7,927 / 465 | 342 / 144 | 250 / 93 | 369 / 61 |

Four layers in five are rectangles and one in five is a text label. The raw CanvasKit case fails
unless a test string leaves dark pixels, so its font is loaded and draws; the other engines have no
pixel check. The raw CanvasKit and SVG rows draw less than the SDK does (no scene graph, picking or
effects), so they are a floor, not a like-for-like comparison. SVG times include waiting for the
next frame. The container is shared and runs differ widely (compare orders of magnitude, not
milliseconds). "WebGL" here is software GL, so no renderer choice follows for real hardware.
Source: `results/render-bench.json`.

### The AK model (Node, `model-bench.mjs`, `results/model-bench.json`)

| Layers | Bytes | Serialize ms | Parse ms | Committed edit ms | Edit ms, every layer locked |
| --- | --- | --- | --- | --- | --- |
| 100 | 27 KB | 1 | 12 | 2 | 2 |
| 1,000 | 274 KB | 13 | 18 | 16 | 12 |
| 5,000 | 1.4 MB | 35 | 111 | 62 | 77 |
| 20,000 | 5.6 MB | 120 | 410 | 326 | 380 |

At 20,000 layers in one session (median of 7): one `set` 269 ms, 500 moves in one batch 359 ms;
with every layer geometry-locked, one `set` 395 ms and renaming the design 406 ms. Each batch still
revalidates the whole document; locked layers are compared only when something they depend on was
replaced. That is too slow to run on every pointer move: a UI moves pixels locally during a drag
and commits when the pointer stops.

### Exchange routes

| Route | Verdict | Basis |
| --- | --- | --- |
| `.akdesign` native | Go | Round-trip and determinism tests in `tests/unit/design-model.test.ts` |
| `.fig` export | No-go until verified in Figma | Only OpenPencil has read the files |
| `.fig` import | No-go until verified on authorized samples | None are available here |
| `.fig` as storage | No-go | Prototype reactions are dropped on the codec's own round trip |
| Figma clipboard | No-go (unverified) | Needs Figma |
| SVG path import | Go for single paths, with diagnostics | Spike only tested one shape |
| SVG, HTML, PNG, PDF export | Go, to be built on `.akdesign` | No exporter exists yet |

In the self round trip of ten authored samples, text, mask, path, gradient, variables, variants,
constraints, auto layout and effects survived (the reader adds defaults). Prototype reactions did
not. The files are in `results/samples/`, written by `fig-roundtrip.mjs`, ready to be opened in
Figma. An importer or exporter must report every feature it cannot carry and never flatten silently.

Current AK exports were not measured against this: a Page Spec has no free-positioned layers,
paths, instances or locks, so there is no equivalent input.

## Decisions made while implementing

Made in the implementation session, not approved by the owner; this ADR stays Proposed.

- **Format policy.** Fields this version does not know, on known nodes and elsewhere, are kept with
  a `DESIGN_UNKNOWN` warning, like unknown node types, and are still scanned for unsafe keys and
  non-finite numbers. Commands cannot write them. A change of meaning or a removed field bumps the
  format version and ships a migration.
- **Locks in history.** Undo, redo and restore take the same `allowLockChanges` permission as
  commands.
- **Concurrent writers.** A revision is committed by adding the one successor of its parent, so a
  second writer gets `REVISION_CONFLICT` even without `navigator.locks`.
- **Renderer.** The choice stays provisional until a GPU run.

## Costs and obligations

- Of 96 bundled packages in the spike, `elkjs` is `EPL-2.0 OR GPL-3.0-or-later` and needs a legal
  decision before shipping; `jszip` is dual MIT/GPL (take MIT); the other package licences are
  permissive (`mdn-data` is CC0). The codec-only dependency tree needs its own check when adopted.
- Loaded assets: the CanvasKit (BSD-3-Clause), HarfBuzz and Taffy (MIT) WASM files, by package
  licence only; code linked inside them is not itemised. Inter is under the SIL Open Font License
  1.1, which must ship with it. `OpenPencilEmojiMetrics` states a copyright and derivation from Noto
  Color Emoji but no licence: settle that before shipping. Full list: `results/licenses.json`.
- The SDK is at 0.x; pin exact versions and re-run the spike on each upgrade.

## Unmet acceptance criteria

[#249](https://github.com/bestagentkits/ak-render/issues/249) and
[#250](https://github.com/bestagentkits/ak-render/issues/250) stay open for these. This machine
cannot produce the evidence.

- **Real Figma files:** open each file in `results/samples/` in Figma desktop, compare layers, text,
  components, variables and prototype links, save it from Figma and re-import it. Import authorized
  Figma-authored samples.
- **Adapter comparison:** no `.fig` adapter exists yet, so no result of one was compared with a
  source file.
- **Clipboard capture:** copy frames both ways between Figma and the SDK and keep the payloads.
- **GPU baseline:** on hardware with a GPU, run `node build.mjs src/bench.js && node bench.mjs`, and
  repeat in Safari and Firefox.

## Also not verified here

- **Vietnamese IME:** on macOS and Windows, type a paragraph with Telex and VNI into a text layer;
  check composition, caret position and undo grouping.
- **`file://`:** open a built editor by double-click.
