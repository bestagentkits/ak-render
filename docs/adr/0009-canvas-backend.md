# ADR 0009 — Canvas backend for `.akdesign`

- **Status:** Proposed (needs owner approval)
- **Date:** 2026-12-22
- **Scope:** the canvas editor (epic [#247](https://github.com/bestagentkits/ak-render/issues/247),
  feasibility issues [#249](https://github.com/bestagentkits/ak-render/issues/249) and
  [#250](https://github.com/bestagentkits/ak-render/issues/250)). The spike lives in
  `experiments/canvas-openpencil/`, which the npm package does not ship. Compiler output does not
  change.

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
| Document and scene model | Replace with `.akdesign` | No native format (writes `.fig`); node ids are random per session; no prototype field | — |
| Commands, locks, history | Replace with `src/design/commands` | A write to a locked node is accepted | — |
| Renderer | Defer the SDK; start with SVG/DOM | Table below | Raw CanvasKit behind the same model if pan cost at 20k matters |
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
- Reopening kept all 10 nodes. The page id changed, the page size changed from 0 to 100, and plugin
  data was added. Widget plugin data survived.
- The agent patch changed only its target and undo restored an empty diff. The instance followed
  its definition after reopen.
- The write to the locked widget was accepted.
- 18.3 MB loaded (script 2.3 MB gzip; CanvasKit WASM 10 MB; fonts), JS heap about 33 MB. For
  comparison, the whole `src/design` model is 16 KB gzip.
- Packaging needs four bundler workarounds outside Vite: stubs for Node built-ins, `?url` imports,
  copying `new URL(..., import.meta.url)` assets and renaming three files all called `worker.js`
  (without this, save hangs). Opening from `file://` was not exercised; browsers refuse ES modules
  and `fetch` there, so a single-file editor would need inlining.

### Rendering, first frame / pan frame in ms

| Layers | OpenPencil WebGL | CanvasKit WebGL | CanvasKit software | SVG DOM |
| --- | --- | --- | --- | --- |
| 100 | 444 / 19 | 156 / 14 | 21 / 5 | 21 / 14 |
| 1,000 | 995 / 67 | 196 / 16 | 43 / 28 | 44 / 20 |
| 5,000 | 2,579 / 119 | 380 / 32 | 128 / 38 | 97 / 17 |
| 20,000 | 13,049 / 644 | 520 / 128 | 188 / 78 | 346 / 36 |

Every layer is visible, four in five are rectangles and one in five is text. The raw CanvasKit and
SVG rows draw less than the SDK does (no scene graph, picking or effects), so they are a floor, not
a like-for-like comparison. SVG times include waiting for the next frame. Source:
`experiments/canvas-openpencil/results/render-bench.json`.

The AK model on the same machine (Node): a committed edit takes 2 ms at 100 layers, 12 ms at 1,000,
39 ms at 5,000 and 267 ms at 20,000, because each batch revalidates the whole document. A UI should
move pixels locally during a drag and commit when the pointer stops.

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
not. An importer or exporter must report every feature it cannot carry and never flatten silently.

Current AK exports were not measured against this: a Page Spec has no free-positioned layers,
paths, instances or locks, so there is no equivalent input.

## Costs and obligations

- Of 96 bundled packages in the spike, `elkjs` is `EPL-2.0 OR GPL-3.0-or-later` and needs a legal
  decision before shipping; `jszip` is dual MIT/GPL (take MIT); the rest are permissive. Full list:
  `results/licenses.json`. The codec-only dependency tree needs its own check when adopted.
- The SDK is at 0.x; pin exact versions and re-run the spike on each upgrade.

## Not verified here

- **Figma:** open each exported `.fig` in Figma desktop, compare layers, text, components,
  variables and prototype links, then save it from Figma and re-import it. Copy frames both ways
  through the clipboard.
- **Vietnamese IME:** on macOS and Windows, type a paragraph with Telex and VNI into a text layer;
  check composition, caret position and undo grouping.
- **GPU and other browsers:** run `experiments/canvas-openpencil/bench.mjs` on hardware with a GPU,
  and repeat in Safari and Firefox.
- **`file://`:** open a built editor by double-click.
