# ADR 0004 — WebM capture of diagram motion

- **Status:** Accepted (not implemented)
- **Date:** 2026-12-14
- **Scope:** local export (`src/export/page-export.ts`), diagram motion
  (`src/motion/diagram-motion.ts`). Issue
  [#127](https://github.com/bestagentkits/ak-render/issues/127), epic
  [#121](https://github.com/bestagentkits/ak-render/issues/121).

## Context

Diagram export ships as a standalone SVG (`exportDiagramSvg`) and as part of
the page PNG and PDF export. Both capture a settled drawing: the export runs
under reduced motion and settles every diagram with `settleDiagrams()`
(`src/export/page-export.ts`), which calls `window.akRenderDiagram.freeze()`
before the capture, so a diagram reads the same whatever motion preset it
names or state it was left in (`tests/browser/diagram-png-export.spec.ts`: the
"settling diagrams before a capture" tests leave a deep-linked selection, a
sequence mid-step and a running flow with motion allowed, and fail without the
freeze). #127 asked whether an opt-in
WebM capture of the motion itself fits the product boundaries: offline,
deterministic, local is canonical ([ADR 0001](./0001-page-spec-compiler-boundary.md)),
and motion decorates but never carries information
([ADR 0002](./0002-motion-policy.md)).

## Measurement

A prototype recorded one diagram panel with `edge-flow` for 3 seconds at
1280×720, three times in a row on the same machine, with Playwright's
`recordVideo` (bundled Chromium, `file://` page, no network):

| Run | Wall time | Bytes | Frames (25 fps) | Duration | SHA-256 |
| --- | ---: | ---: | ---: | ---: | --- |
| 1 | 4072 ms | 201,684 | 112 | 4.48 s | `52363574d6ad…` |
| 2 | 4035 ms | 181,549 | 107 | 4.28 s | `b97d1ebc67e0…` |
| 3 | 4088 ms | 185,000 | 107 | 4.28 s | `cbec6d6ea9c7…` |

Offline held: the page made zero network requests. Nothing else did:

- **Not deterministic.** Every run produced different bytes, a different
  length and a different frame count. The recorder samples the compositor on
  the wall clock, so frame timing follows machine load.
- **Not controllable.** The codec is fixed to VP8 at 25 fps with no quality
  setting, and the clip starts when the browser context opens, so it includes
  blank and loading frames before the page draws.
- **Not a document.** Motion is decoration by policy. A clip adds no
  information the settled PNG or SVG lacks, and the loop recipes
  (`edge-flow`) have no natural end to record to.

A deterministic clip would need frame stepping instead of recording: pause
every animation, seek `document.getAnimations()` to fixed times, capture a PNG
per frame, then encode. Encoding WebM needs a VP8/VP9 encoder and a Matroska
muxer, which means a native dependency (for example ffmpeg) or a large
bundled encoder, and even then VP8 encoder output is not guaranteed
byte-stable across versions.

## Decision

**WebM capture is not implemented.** It cannot meet the deterministic
boundary, and its only benefit is decoration that the motion policy already
treats as optional. Diagram export stays the settled SVG, PNG and PDF.

## Consequences

- Export receipts keep describing one still frame; no video format is added
  to `ak-render export`.
- If a moving preview is wanted later (a gallery or social clip), build it as a
  separate opt-in tool outside the compiler: frame-stepped PNG capture through
  the existing freeze and animation APIs, encoded by an encoder the user
  installs. It would report its output as non-deterministic, like the 3D PNG
  exports of `globe-3d` and `product-3d`, and never feed back into compiled
  pages.
