# ADR 0008 — Slide deck handoff and playback

- **Status:** Accepted for implementation; desktop verification pending
- **Date:** 2026-12-22
- **Scope:** slide decks (epic
  [#227](https://github.com/bestagentkits/ak-render/issues/227), P0 gates
  [#228](https://github.com/bestagentkits/ak-render/issues/228) and
  [#229](https://github.com/bestagentkits/ak-render/issues/229)). The spikes
  live in [`experiments/slides-handoff/`](../../experiments/slides-handoff/README.md)
  and [`experiments/slides-playback/`](../../experiments/slides-playback/README.md),
  which the npm package does not ship. Page Spec output does not change.

## Context

One deck source has to present offline as HTML and hand off to PowerPoint as
editable native objects. The stop conditions are full-slide rasterization,
loss of core editability, unreadable layout, a mandatory server, network
traffic, unsafe markup, lost edits or a second canonical model.

PowerPoint, Keynote, Safari, iOS and Firefox were not available. Every result
below comes from Linux with LibreOffice 24.2 and headless Chromium.

## Decisions

1. **One canonical model.** The deck document (`kind: deck`, see
   [deck.md](../deck.md)) is the only source. HTML, PPTX and the audience copy
   are projections of it. Office edits are not imported back.
2. **One geometry.** Both adapters consume `resolveDeck()`: a 1280 by 720
   stage where one unit is 9,525 EMU. Text size comes from bundled font
   metrics, not from a browser.
3. **PPTX: a narrow in-house OOXML writer**, not PptxGenJS.
4. **Playback: a small native controller**, not reveal.js. reveal.js is not
   added as an adapter now. It stays an option if a need appears that the
   controller should not grow to cover.
5. **Publishing uses the audience projection.** Notes and hidden slides are
   removed from the model before rendering, not hidden in the output.

## Evidence: PPTX

| | In-house | PptxGenJS 4.0.1 (MIT) |
| --- | --- | --- |
| Minified bundle | 16.7 kB | 404.9 kB |
| Fixture file | 24 kB | 128 kB |
| Byte identical across runs | yes | no; identical once timestamps are removed |
| Package integrity | clean | 4 content type overrides without a part |
| Title placeholders | yes | needs its own masters |

Both produced editable text, picture, shapes, table and chart. python-pptx
edited and reopened both, and LibreOffice opened and resaved both with object
types and notes intact. Geometry and HTML were byte identical across runs.
Chromium broke 11 of 12 paragraphs where the estimate said.

The writer costs us the OOXML we support: every new object type, step animation
or font embedding is ours to write and verify. That is accepted because the
object set is closed and typed, determinism is a product rule, and the library
would still not cover reading order or steps without patching its output.

## Evidence: playback

| | Native | reveal.js 6.0.2 (MIT) |
| --- | --- | --- |
| Runtime, gzip | 2.2 kB | 62.9 kB (JS and CSS) |
| Sample audience file, gzip | 61 kB | 120 kB |
| Steps, back, hidden slide, resume | pass | pass |
| Speaker window under a `default-src 'none'` policy | pass | refused (it uses frames) |
| All slides readable without script | pass | fail with its stylesheet as shipped |
| Reduced motion shows complete slides | pass | not by default |
| External requests | 0 | 0 |

Both ran from `file://` and loopback. The native edit, save and reopen cycle
kept every slide and object ID. The speaker view would need the page policy
loosened. That the other reveal.js failures can be fixed by configuration or
added CSS is **unverified**: the spike did not try it.

Sizes are recorded by each spike's `build.mjs` in its `results/sizes.json`.

## Ownership split with Docs

Slides reuse what [#216](https://github.com/bestagentkits/ak-render/issues/216)
owns and do not fork it.

| Concern | Owner |
| --- | --- |
| Block and object identity rules (`src/spec/block-identity.ts`) | shared; Docs defined them |
| Inline rich text marks a spec can store | Docs |
| Asset embedding and validation | shared compiler code |
| Editor library, save contract, persistence, revision checks | Docs ([ADR 0007](0007-offline-editor-feasibility.md)) |
| Deck schema, layouts, text metrics, geometry, audience projection | Slides |
| Playback, presenter view, PPTX writer | Slides |
| Cloud identity, ACLs, durable revisions | #131 |

## Fallbacks and risks

- **Objects with no native PPTX form** (`block` widgets, `step` reveals) get a
  declared fallback listed in the compatibility report, per object. A whole
  slide is never rasterized; strict export fails instead.
- **Fonts are named, not embedded.** A machine without them substitutes and may
  rewrap. The deck keeps a width margin; font embedding is open.
- **PowerPoint may repair a file that LibreOffice accepts.** This is the main
  open risk of the in-house writer.
- **Blocked popup:** notes open beside the slide. **Fullscreen refused:** the
  slide already fits the viewport. **No script:** slides read in order.

## Pending before release

The manual steps are in the two spike READMEs: PowerPoint on Windows and
macOS, Keynote, desktop Safari, Firefox, iOS Safari, Android, a physical
clicker and a second screen. A repair prompt, a flattened slide or a lost edit
there reopens decision 3 or 4.
