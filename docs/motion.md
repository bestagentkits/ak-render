# Motion recipes

A block can opt into one named, compiler-owned motion recipe:

```yaml
- type: card
  title: Revenue is up 12%
  motion: reveal-soft          # or: motion: { preset: reveal-soft }
```

The spec only names the recipe. It cannot supply CSS, keyframes, selectors,
timings or scripts, and an omitted `motion` keeps the block's existing
behaviour. The registry lives in [`src/motion/recipes.ts`](../src/motion/recipes.ts),
and the library exports it as `MOTION_RECIPES`, `getMotionRecipe` and
`motionPresetsFor`. `describe --compact` lists the recipes specific to a block
type under `motion:`, and [discovery](#discovery-and-audit) searches and
describes them.

## Recipes

| Recipe | Blocks | Plays | Under restrained, still, print and without JS |
| --- | --- | --- | --- |
| `reveal-soft` | section, card, callout, alert, quote, image, video, chart, table, code, comparison, key-value, diagram-panel, data-table, testimonial, pricing, metric-breakdown, story | Once, as the block scrolls into view: fades and rises | Shown in place |
| `stagger` | stats, steps, timeline, list, card-grid | Once, on arrival: items one after another, the delay capped after the eighth | Every item at once |
| `figure-roll` | stats, kpi | On arrival, and each time `visibleWhen` shows the block again: figures roll up | Figures in place |
| `fade-swap` | any block but `page`; needs `visibleWhen` | Each time a state change shows the block | Appears at once |
| `tabs-slide` | tabs | On selection: the marker slides to the new tab, the panel fades in | Marker and panel switch at once |
| `accordion-expand` | accordion | On open and close: the section height eases | Sections snap |
| `dialog-pop` | dialog | Scales in on open; fades out on close, then focus returns to the opener | Opens and closes at once |
| `edge-trace` | diagram-panel (contract 2) | Once on arrival, and again for the selected route: relationships draw in order | Every relationship drawn in place |
| `signal-relay` | diagram-panel (contract 2) | Once on arrival, and again for the selection: a pulse runs along each relationship on a temporary copy | No pulse |
| `node-activation` | diagram-panel (contract 2) | Once on arrival, and again for the selection: nodes light up one after another | Every node in place |
| `sequence-playback` | diagram-panel (contract 2) | Only when the reader presses Play or Next step: one relationship at a time in spec order, named in a status line | Next step still walks the sequence; Play is hidden |
| `edge-flow` | diagram-panel (contract 2) | While the diagram is in view, until the reader presses Pause flow: dashed relationships march and a glowing pulse travels each one, and a selection keeps the flow | Relationships keep their original lines and Pause is hidden |

Validation fails with a JSON path and the compatible recipe list for an unknown
recipe, a recipe on a block it does not target, `fade-swap` without
`visibleWhen`, and any `motion` field other than `preset`.

## Timing and precedence

Recipes time themselves from a semantic scale derived from the theme's
`motion-duration` (160ms by default):

| Step | Multiple |
| --- | --- |
| `micro` | 0.5 |
| `fast` | 0.75 |
| `normal` | 1 |
| `relaxed` | 1.5 |
| `emphasis` | 2.5 |

The scale is not a separate set of theme tokens. A theme that sets
`motion-duration: 0ms`, as the still state does, zeroes every step, so no
recipe can outlast the policy. Precedence is:

1. the reader's `prefers-reduced-motion: reduce`, which always wins;
2. the theme's `motion-policy` ([themes](./themes.md#tokens), [ADR 0002](./adr/0002-motion-policy.md));
3. the block's `motion` recipe, timed by the theme's `motion-duration` and `motion-easing`.

There is no page- or theme-level default recipe: motion is opt-in per block.

### Diagram motion governor

The five diagram recipes share one governor per page (`src/motion/diagram-motion.ts`).
It plays one diagram at a time: an ambient run starts when a diagram is at
least 35% in view, plays once, and the next visible diagram waits its turn. A
viewer selection, route, downstream view or inspected relationship plays a
focused run that pre-empts any ambient one. A run ends with its last animation
(with a timer as backstop), caps at 40 items and stagger at the twelfth, and
stops at once when the page is hidden, the theme or motion policy switches, the
reader turns on reduced motion, or the page prints. The drawing never depends
on it: every node, relationship and label is in place before and after a run.
The exception is `edge-flow`, a loop: every flow diagram in view flows until it leaves view or the reader pauses it, and a selection keeps it flowing.

## How a recipe is built

- **CSS only when used.** A page that names no recipe emits no recipe CSS and
  no recipe runtime, so its bytes are unchanged. A used recipe's rules are keyed
  on `[data-ak-motion="<id>"]`, and each keyframes name (`ak-m-*`) is emitted at
  most once.
- **Everything that moves is guarded.** Every animation and transition sits
  behind `MOTION_ALLOWED` and passes `motionDiagnostics`, so it plays under the
  `full` state only.
- **Content is never hidden waiting for motion.** Arrival recipes reuse the
  runtime's existing arrival observer: a block shows its final state until the
  observer marks it in view, so captures, print and no-JS read it in full.
- **State changes settle deterministically.** `tabs-slide`, `fade-swap` and
  `dialog-pop` use a small lifecycle runtime
  ([`src/motion/motion-runtime.ts`](../src/motion/motion-runtime.ts)), emitted
  only on pages that use one of them. It sets a transient `data-ak-entering` or
  `data-ak-leaving` attribute for the guarded CSS to animate. A generation token
  lets a rapid second change supersede the first, and a timeout derived from
  the computed animation time clears the attribute if `animationend` never
  fires. When motion is off, the change completes at once.
- **Accessibility is unchanged.** Roving focus and `aria-selected` on tabs,
  native `<details>` on the accordion, and the dialog's focus return all work
  as before. Escape, the close button and an action share one dialog exit, and
  a reopen during the exit cancels it.

Recipes are original implementations from web-platform primitives. No
third-party transition recipe is copied or repackaged.

## Live preview motion

A live preview frame ([live preview](./live-preview.md#live-reveal-motion))
adds six compiler-derived presets that no spec can name:
`skeleton-to-content`, `frame-trace`, `line-draw`, `stagger-reveal`,
`figure-roll` and `value-tween` (`LIVE_MOTION_PRESETS` in
[`src/motion/live-motion.ts`](../src/motion/live-motion.ts)). They are not a
second engine: they animate with the recipe keyframes (`ak-m-fade`,
`ak-m-fade-out`, `ak-m-rise`, `ak-m-roll`, `ak-m-draw`, each still emitted once
per page), time themselves from the same semantic scale, sit behind the same
guard and pass `motionDiagnostics` on every compile. Like the lifecycle runtime,
the orchestrator only sets transient attributes (`data-ak-live-play` and
per-item marks) and clears them at the computed end of the animations, with a
timer as backstop. They play under `full` only, never loop, and bound what one
block animates (12 staggered items, 8 figures, 24 chart marks). `value-tween`
is the one script-driven preset: when an in-place update changes a figure and
the old and new text share a format, the figure counts from the old value to the
new one in an `aria-hidden` layer for about 0.9 s, like the arrival count-up;
the real text is the new value from the start, and print, a hidden page or
reduced motion settles it at once. A page compiled
without the preview option, which is every final page, contains none of it.

## Discovery and audit

Motion recipes are separate from the page recipes that `recipes` and `recipe`
return: a page recipe is a starting spec, a motion recipe is a value for one
block's `motion` field. Every answer below is projected from `MOTION_RECIPES`,
so discovery cannot disagree with validation, and no answer contains CSS.

### Finding a recipe

```bash
ak-render motions                                # one line per recipe
ak-render motions search smooth tabs             # ranked by word overlap
ak-render motions describe tabs-slide --compact  # blocks, triggers, fallback, example
ak-render motions describe tabs-slide --json     # the full descriptor
```

MCP clients call one tool, `motions`: no arguments for the list, `query` for a
search, `id` (with `compact: true` for the short form) for one recipe. The
remote server answers it without a bearer, like `catalog`. The library exports
`motionCatalog`, `searchMotions` and `describeMotion`.

Search is deterministic word overlap over the id, aliases, target blocks,
triggers and purpose, with no fuzzy matching. An unknown id fails with
`SPEC_VALIDATION_ERROR` and lists the closest ids.

What an agent reads to pick a recipe for "make the tabs switch smoothly",
measured with `node scripts/motion-token-cost.mjs` after `pnpm build`
(tokens estimated as characters / 4):

| Workflow | Reads | Characters | ~Tokens | vs. guide |
| --- | --- | ---: | ---: | ---: |
| Before: read the motion guide | `docs/motion.md` | 4404 | 1101 | 100% |
| Before: read the recipe registry source | `src/motion/recipes.ts` | 18485 | 4622 | 420% |
| After: search, then compact describe | `motions { query: "smooth tabs" }` + `motions { id: "tabs-slide", compact: true }` | 751 | 188 | 17% |
| After: list every recipe, then compact describe | `motions {}` + `motions { id: "tabs-slide", compact: true }` | 2725 | 682 | 62% |

Search plus a compact describe reads about a sixth of the guide and a
twenty-fifth of the registry source, and it names the exact field to write.

### Auditing motion

```bash
ak-render motion audit page.yaml                 # spec audit, authoritative
ak-render motion audit page.html --json          # compiled-page audit, best effort
ak-render motion audit page.yaml --fail-on warning --baseline motion-baseline.json
```

`--qgp <mode|profile>` (MCP: `qgp`) adds a QGP receipt; the audit stays static,
so its score is advisory and never the verdict, and motion states are sampled by
`ak-render audit-ui --qgp motion-state` ([docs/qgp.md](./qgp.md)).

MCP clients call `audit-motion` with exactly one of `spec` or `html`. Remotely
it needs a bearer, like `validate`. The library exports `auditMotionSpec`,
`auditMotionHtml`, `motionAuditFails` and `compareMotionAudits`. The audit
reads its input and never rewrites it, runs no page script and fetches
nothing.

Each finding has a stable `rule`, a `severity` (`error`, `warning` or `info`),
a `message`, a JSON `path` (or `css`, `html`, `script`), the block id when
there is one, reproducible `evidence` and a `fix`. Findings are sorted, so the
same input always gives the same report. A report lists at most 25 findings per
rule, plus one that counts the rest and fingerprints them in its `evidence`, so
a `--baseline` run still sees a change among the unlisted findings. Because of
that, fixing a listed finding of a capped rule also reports the moved finding and
the new fingerprint as added; write a fresh baseline after such a fix. `counts`
and the score cover every finding. The audit takes linear time and quotes at most
a short excerpt of the input, so a hostile page cannot stall it or inflate the
report.

**Spec audit (authoritative).** It runs on the normalized spec and the theme it
resolves:

| Rule | Severity | Finds |
| --- | --- | --- |
| `motion/unknown-recipe`, `motion/incompatible-recipe`, `motion/needs-visible-when`, `motion/raw-motion-field`, `motion/invalid-value` | error | The validation errors above, with the compatible recipes |
| `spec/invalid` | error | Any other validation error; the motion rules cannot run |
| `motion/nested-arrival` | warning | An arrival recipe inside a block that already arrives with one |
| `motion/state-never-changes` | warning | A `visibleWhen` recipe whose state no control or action ever writes |
| `motion/arrival-overuse` | warning | More than six blocks that arrive with motion |
| `motion/stagger-capped` | info | `stagger` on more than eight items; the rest arrive together |
| `motion/policy-off` | info | Recipes on a page whose theme `motion-policy` is `reduced` or `none`, where no recipe plays |

**Compiled-page audit (best effort).** It reads the emitted stylesheets and
runtime. A page AK Render did not compile is still scanned, with
`html/untrusted-source` noted, because a scan cannot prove arbitrary HTML is
accessible.

| Rule | Severity | Finds |
| --- | --- | --- |
| `html/unguarded-motion`, `html/duplicate-keyframes` | error | What `motionDiagnostics` rejects at compile time, including a stylesheet nested more than 32 blocks deep, which cannot be checked |
| `html/hidden-until-script` | error | A static rule hides motion-marked content (`opacity:0` or `visibility:hidden` on `[data-ak-animate]`, `[data-ak-motion]` or `[data-ak-live-block]`) unless a runtime attribute is present, so a capture, print or a page without JavaScript sees it blank |
| `html/missing-recipe-css`, `html/missing-exit`, `html/missing-lifecycle` | error | A block names a recipe whose CSS, exit phase or runtime is missing |
| `html/missing-csp`, `html/unsafe-csp`, `html/remote-resource` | error | No CSP, a CSP that allows `unsafe-inline` or `unsafe-eval`, or a remote script, stylesheet, import or `url()` |
| `html/transition-all`, `html/layout-keyframes` | warning | `transition: all`, or keyframes that animate layout properties |
| `html/unknown-recipe` | warning | A `data-ak-motion` value the registry does not know |
| `html/unbounded-motion` | info | More than one infinite loop |
| `html/fixed-timing` | info | Guarded rules timed in fixed units instead of the motion tokens (one finding per page) |
| `html/untrusted-source` | info | The page has no AK Render generator mark |

A clean compiled page shows only the two notes the compiler's own ambient
loops and hero effects cause (`html/unbounded-motion`, `html/fixed-timing`).

**Gate and score.** `--fail-on` (default `error`; `none` never fails) sets the
exit code: 1 when a finding at that severity or above is present, 2 for a usage
error. `--baseline` takes an earlier `--json` report and gates only on new
findings, plus every current error: a baseline can forgive a known warning,
never a standing error. A finding on a block with an `id` is matched by that id,
so inserting or moving other blocks does not turn it into a new one. The score is advisory: 100 minus 25 per error, 8 per
warning and 2 per note, floored at 0. It never decides the gate.

## Motion Studio

`ak-render motion studio page.yaml` opens a local, development-only dashboard
over one Page Spec: inspect, tune, preview, then accept a reviewed diff. It
prints a URL and runs until Ctrl-C (`--port <n>` picks the port; `--json`
prints `{url, port, file}`).

```sh
ak-render motion studio page.yaml
# Motion Studio for page.yaml
#   http://127.0.0.1:52144/studio/<session>/
# Press Ctrl-C to stop.
```

- **Blocks and gallery.** The block list shows every block with its recipe.
  The recipe gallery plays each recipe's registry example, compiled by AK.
  Both lists take the arrow keys.
- **Inspector.** For the selected block it shows the recipe's phase timeline,
  the duration in milliseconds at the current `motion-duration`, the easing,
  the animated properties, the runtime, the states it plays in, the
  reduced-motion fallback and the CSS the compiled page actually emits. The
  recipe select offers only recipes that block can take.
- **Tuning.** A slider sets `motion-duration` (0–1000ms, 10ms steps) and two
  selects set `motion-easing` and `motion-policy`. Values outside those bounds
  are refused by the server, never written. The studio sets no CSS, selector
  or script of its own.
- **Preview.** The preview is the real compiled page for the proposal.
  Replay reloads it, Pause freezes its animations, Rapid toggle clicks the
  selected block's tabs, toggles and disclosures three times to check that it
  settles. **Preview as** recompiles both previews under `full`, `reduced`,
  `none` or OS reduced motion (the still state) for viewing only. Compare
  shows the original beside the proposal.
- **Diagram panels.** For a `diagram-panel` the inspector adds its layout:
  the archetype, what the spec declares (nodes, relationships in spec order,
  groups with their members), what the adapter drew and the viewer
  capabilities. The **Diagram presets** list offers every diagram motion
  recipe the panel can take, each with what it plays on this panel (for
  example "3 nodes light up in drawing order") and its reduced-motion
  fallback; picking one previews it on the real drawing. The CLI registers no
  diagram adapter, so there the panel shows its text description, the layout
  says nothing was drawn and a preset previews nothing; a host that has one
  passes it to the library call, `startMotionStudio({ file, diagramAdapter })`.
  ![Motion Studio with the edge-flow preset picked for a diagram panel: the fitted drawing in the preview beside its JSON Patch](./assets/motion-studio-diagram-light.webp)
- **JSON Patch.** Beside the unified diff the studio shows the same edit as an
  RFC 6902 JSON Patch with the spec's `baseHash`, ready for `ak-render patch`
  or the MCP `patch` tool. A block with an author `id` is addressed as
  `/blocks/@<id>/motion`, wherever it is nested; a block without one by its
  position. Each motion token is its own op under `/theme/tokens`; a missing
  `/theme` or `/theme/tokens` is added empty first and removed once emptied,
  so the patch never writes a whole theme or token map. Before a patch is
  shown, the studio checks every op's path and value: a block motion is a
  known recipe id and a token value a plain keyword or length, never markup,
  CSS or script. It also applies the patch with `patch()` and compares the
  result with the spec Accept would write. **Copy patch** puts it on the
  clipboard. On a wide screen the blocks and preview stay in view while the
  inspector scrolls down to the diff and patch.
- **Accept.** Undo steps back, Reset drops every edit, and the panel shows
  the unified diff and the motion audit of the proposal. Accept writes
  exactly the diff on screen. Only the changed lines are rewritten: comments,
  key order, each line's ending (LF or CRLF), indentation (spaces or tabs) and the
  rest of the file's formatting stay as written. A line added at the end of a block
  map is placed before the next line even when the serializer cannot reproduce the
  line above it (a mixed flow style such as `[{ id: a }]`). When an edit cannot be mapped
  onto the authored lines, the whole file is serialized again, and the diff
  shows that before you accept. A symlinked spec is written through to its
  target, which keeps its permissions. Accept is refused if the file changed
  on disk since the studio read it (checked again just before the write), if
  the proposal does not compile or if it changes nothing.
- **Limits.** The studio edits version 1 specs; a bare version 0 block list
  is refused when the studio starts. An edit is refused when a YAML alias
  copies the value, block, list or theme it would change, because the edit
  would change every copy; replacing an alias itself is allowed. A spec with YAML
  errors or more than one YAML document is refused when the studio starts. Accept
  replaces the spec with a new file, so a hard link to the old spec keeps the
  old content.

The studio never touches compiled HTML and is never part of a compiled page.
It listens on 127.0.0.1 only, behind a random session path, sends a strict
CSP with no inline script or style, refuses foreign `Host` headers, and needs
a session header on every write. It needs no network access, account or AI
service.

### Canvas project experiment

The opt-in [Canvas workspace](../experiments/canvas-motion/README.md)
uses the same local Studio server. Open the Night flight project with its
checkout command to scrub a layer along a curve, edit a shape morph, freeze
an SVG or inspect the separate 3D scene. A project uses its own JSON wrapper
around a native design. Page Specs and the regular Studio command stay unchanged.

## Adding a recipe

Add an entry to `MOTION_RECIPES` with its targets, triggers, scale step,
easing, the effective states it plays in and whether it is feedback or
decoration (`states`, `role`; every current recipe is decoration that plays
under `full` only), its `reduced` behaviour and an example. Put its animating CSS in `guarded`.
Add any new keyframes to `MOTION_KEYFRAMES` and `PAGE_KEYFRAMES_NAMES`. Then
extend [`fixtures/pages/motion-recipes.yaml`](../fixtures/pages/motion-recipes.yaml)
and the unit and browser specs (`tests/unit/motion-recipes.test.ts`,
`tests/browser/motion-recipes.spec.ts`).
