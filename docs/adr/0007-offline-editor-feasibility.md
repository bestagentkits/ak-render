# ADR 0007 — Offline editor feasibility and library choice

- **Status:** Proposed — owner decides the library
- **Date:** 2026-12-16
- **Scope:** opt-in editable HTML (epic
  [#216](https://github.com/bestagentkits/ak-render/issues/216), P0 gate
  [#217](https://github.com/bestagentkits/ak-render/issues/217)). The spike
  lives in `experiments/docs-editor/`, which the npm package does not ship.
  Compiler output does not change.

## Context

#216 lets a person edit a compiled page and save it without breaking what
an agent wrote: block IDs, widget props, nested slots, bindings and every
field the editor never touched must survive. The editor must stay within the
[AGENTS.md](../../AGENTS.md) boundaries: offline from `file://`,
deterministic, no escape hatch, and every page readable without JavaScript.
The epic asked us to try BlockNote Core, evaluate Tiptap if needed, and pick
no library before this gate.

## What the spike does

One seam keeps the library replaceable. Each part has one job:

| Part | File | Role |
| --- | --- | --- |
| Projection | `src/adapter.ts` | Turns a Page Spec into a flat list of entries. Prose fields (hero, section and callout titles, `heading`, `text`, `rich-text` paragraphs, `quote`) become editable. Every other block becomes one opaque widget entry that points at its whole subtree. Writing back copies the original spec and replaces only the string leaves whose text changed. Inside a multi-paragraph `rich-text` field, the paragraphs that did not change and every separator and the whitespace around each paragraph keep their original bytes (`"A\n\n\nB"` stays `"A\n\n\n…"` when only B changes). `parseInline` and `serializeInline` read and write the inline markup exactly as `escapeInlineText` (`src/render/escape.ts`) renders it. A removed, moved, duplicated or unmapped block, or a mark the spec cannot store, is refused, and the original spec comes back unchanged. |
| Shell | `src/editor-shell.mjs` | Reads the spec from the page, mounts a binding, and produces both exports. The shell calls the compiler (`src/render/render.ts`, bundled for the browser) to regenerate the static page offline. |
| Bindings | `src/blocknote-entry.mjs`, `src/tiptap-entry.mjs` | About 110 lines each. Each binding has a schema limited to paragraph, heading, quote, an atom widget node and the two marks a spec stores: `code` (backtick spans) and `bold` (`**strong**`). Both libraries' stock code mark excludes every other mark, so each binding defines its own code mark that can sit inside bold. The hero title renders as plain text (`escapeText`), so the bindings show its markers literally and refuse any mark on it. |
| Editable copy | `src/editable-export.ts` | Starts from the compiler's untouched static page. Appends the spec as inert JSON, the editor stylesheet and the editor script before `</body>`, and adds their two nonces to the page's own CSP. No other directive changes: `connect-src 'none'` stays, with no `unsafe-inline` and no `unsafe-eval`. |

The fixtures are a real Vietnamese report (`fixtures/small.yaml`) with
prose (one `rich-text` paragraph holds `**strong**`, a code span and a code
span inside `**strong**`), a KPI row, a chart, a checklist, a callout, a quote and a `tabs` block.
The tabs block carries a `select` binding to `state.view` and a nested `stats`
slot, and the editor does not understand it. The large fixture
(`src/large-fixture.mjs`) has 195 blocks with 192 prose paragraphs. The
compiler refuses a document over 200 blocks, so this is close to the largest
page a person can edit today.

Run it with:

```sh
pnpm build
cd experiments/docs-editor
pnpm install --ignore-workspace
node build.mjs
node measure.mjs --runs 5
node licenses.mjs
```

`tests/unit/docs-editor-spike.test.ts` runs the projection and the export in
the normal unit suite and needs no browser.

## Measurements

The environment was a Linux 6.18 container on an Intel Xeon @ 2.30 GHz (4
cores shared with other jobs) with 16 GB of memory. The browser was headless
Chromium 158.0.8127.88 with software rendering, driven by playwright-core
1.63.0, on Node v22.23.5. Each page opened from `file://`, with 5 runs per
cell and medians reported. The raw values for every run are in
[`experiments/docs-editor/results/measurements.json`](../../experiments/docs-editor/results/measurements.json).

| Cell | Ready (nav → editor ready) | Editor mount | JS heap after GC | Heap after typing | DOM nodes | Keystroke → next frame, median / p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Static page, small | 29 ms (load) | — | 0.6 MB | — | — | — |
| BlockNote, small | 331 ms | 32 ms | 7.7 MB | 8.6 MB | 472 | 2.8 / 15.4 ms |
| Tiptap, small | 287 ms | 15 ms | 7.0 MB | 7.7 MB | 411 | 2.3 / 16.6 ms |
| Static page, large | 78 ms (load) | — | 0.6 MB | — | — | — |
| BlockNote, large | 369 ms | 71 ms | 9.1 MB | 9.8 MB | 8,682 | 8.2 / 16.4 ms |
| Tiptap, large | 299 ms | 34 ms | 7.6 MB | 8.2 MB | 7,260 | 8.4 / 16.7 ms |

How each value was taken:

- **Ready** is `performance.now()` when the editor finished mounting, so it
  includes parsing the whole inline bundle. **Mount** is only the
  editor-creation call.
- **Keystroke** is the time from `keydown` (capture phase) to the first
  animation frame after the editor's change event. Each cell typed 45
  keystrokes per run, 225 in total. A p95 near 16.7 ms means one frame at
  60 Hz: no keystroke missed a frame.
- **Heap** is CDP `JSHeapUsedSize` after a forced garbage collection.

| Bundle (minified, inline) | Script | Stylesheet | Compiler's share of the script |
| --- | ---: | ---: | ---: |
| BlockNote | 4,229,327 B | 35,338 B | 3,485,069 B |
| Tiptap | 3,987,385 B | 464 B | 3,483,989 B |

The editor itself is about 0.74 MB with BlockNote (BlockNote core 282 kB plus
ProseMirror and Tiptap) and about 0.50 MB with Tiptap. Most of every bundle,
and most of the ready time, is the compiler with its fonts, icons and
runtimes, which an offline editable copy has to carry to regenerate the
static page. AGENTS.md does not treat bytes as a product KPI. Parse time is
user-facing, though, and both editors stay well under half a second.

## Round trip, offline and policy

The spike verified each of these in both editors, by script, in
`results/measurements.json` under `checks`:

- **Edit one sentence, save, recompile, reopen.** The spike selected one
  sentence of the lead paragraph and typed a replacement. The new spec
  differs from the original only at `/blocks/1/blocks/0/text`. IR node IDs
  are identical before and after, and only the IR node `ket-luan` changed.
  The tabs subtree is deep-equal, with its binding, item IDs and nested slot.
  The spike reopened the saved editable copy and saved it again with no edit,
  which gave zero changes and an identical spec.
- **Inline marks survive.** Both editors show `**12%**` and
  `` **`edge` mới** `` as bold and both code spans as code. Saving with no edit gives zero
  changes. Typing at the end of the plain sentence in that paragraph changes
  only `/blocks/1/blocks/1/text`, and the new value is the original with the
  typed words inserted, byte for byte: every `**` and backtick stays where it
  was. The recompiled page renders `<strong><code>edge</code> mới</strong>`.
- **Regenerating trusted static content offline.** The page compiled
  in the browser is byte-identical to `compile()` of the same spec in Node.
  The published export contains no editor marker (`ak-edit`, `ProseMirror`,
  `blocknote`, `tiptap`, `bn-`). The default `compile()` output is unchanged.
- **No network.** No request left `file:`, `data:` or `blob:` while editing,
  saving or reopening. The CSP keeps `connect-src 'none'`.
- **No JavaScript.** The saved editable copy opened with JavaScript off shows
  the page, including the edited sentence, with no editor host and no spec
  JSON on screen.
- **Vietnamese input.** The spike tested two Telex styles through CDP: a
  preedit composition session (`Input.imeSetComposition`, the way the macOS
  and IBus engines work) for "Việt Nam", and a backspace-and-replace session
  (the way Unikey and EVKey work) for "đường". Both editors produced the
  expected NFC text with no duplicated or lost characters.
- **Changes the spike cannot store are refused, never lost.** Pressing Enter
  inside a paragraph creates a block the spec has no place for, so both
  editors refuse the save with `UNMAPPED_BLOCK`. The unit tests cover
  removed, moved, unmapped and unsupported-mark refusals, and marks that
  would not read back the same (bold that starts with a space, a backtick
  inside code, `**` typed as plain text) are refused too.
- **The policy is not weakened.** BlockNote injects one empty, un-nonced
  `<style>` element, even with Tiptap's `injectCSS` turned off. The CSP blocks
  that element, so the policy holds, and nothing visible changed in the spike.
  With BlockNote, though, every copy logs one CSP violation, so a release
  check would have to allow that violation. Tiptap with `injectCSS: false`
  causes none.

Nothing triggered a stop condition: no silent loss, no licence the product
cannot distribute, and no weakened policy.

## Dependencies and licence obligations

Each editable copy redistributes the editor inside the HTML file, so the
obligations apply to every exported copy as well as to the repository.
`results/licenses.json` lists every bundled package:

| Library | Bundled packages | Licences | Obligation in each editable copy |
| --- | ---: | --- | --- |
| BlockNote Core 0.58.0 | 28 | `@blocknote/core` **MPL-2.0**, 26 MIT, `yaml` ISC | MPL-2.0 is file-level copyleft. Each copy must carry the MPL notice and tell recipients where to get the source of the MPL files. Our own files may stay MIT, as a Larger Work. The `@blocknote/xl-*` packages (GPL-3.0 or commercial) must never enter the bundle. |
| Tiptap 3.35.2 | 34 | 33 MIT (`@tiptap/*`, ProseMirror, linkifyjs), `yaml` ISC | Keep the MIT and ISC copyright notices. `legalComments: 'eof'` keeps them in the bundle, and `THIRD_PARTY_NOTICES.md` would list them. |

Both libraries are compatible with the MIT distribution. BlockNote adds a
source-offer duty to every file a person exports and shares.

## Fallback comparison

| Option | Offline, CSP | Round trip | IME | Cost of the product | Licence |
| --- | --- | --- | --- | --- | --- |
| BlockNote Core (vanilla, no React) | Passes, with one blocked `<style>` | Passes | Passes (simulated) | BlockNote's block model duplicates the Page Spec registry. Its UI (side menu, slash menu, drag handles) ships in `@blocknote/react` and Mantine, which the spike does not use, so we would rebuild that UI anyway. Mount takes 2× Tiptap's time on the large page. | MPL-2.0 notice and source offer in every copy |
| **Tiptap** (headless ProseMirror) | Passes cleanly | Passes | Passes (simulated) | We build the toolbar and the block chrome. The schema is ours, so the editor model maps 1:1 to the spec. | MIT |
| Plain `contenteditable` per text field | Passes | Possible, because the adapter is the same | Native, but caret, undo, paste cleaning and selection across blocks are ours to build | Smallest bundle, most code to own | — |
| No in-page editor (form fields per block) | Passes | Passes | Native | Not the visual authoring #216 asks for | — |

## Decision

This ADR records evidence only. The owner chooses the library. **The
recommendation is Tiptap behind the adapter seam.** Both libraries passed the
gate, but Tiptap is MIT, has no CSP violation, mounts in half the time on the
largest page, and gives us a schema we fully own. BlockNote's main advantage
is its ready-made React UI, which an offline, CSP-strict, framework-free
editable copy cannot use as is. Choosing BlockNote is still viable if the
owner accepts the MPL notice and source offer per copy and the blocked
`<style>`.

These constraints hold for #218 to #222 whichever library is chosen:

1. **The Page Spec stays canonical.** Save writes the spec, never the
   editor's JSON. Unknown blocks remain opaque widgets that point at the
   original subtree.
2. **IDs derive from path when the author gave none.** A text edit keeps
   every ID. Insert, move or delete would renumber the blocks that follow, so
   #218 must give each block it touches an explicit `id` before any
   structural edit.
3. **Typed rich text is limited to what the spec stores.** That is code spans
   (backticks) and `**strong**` today, exactly as `escapeInlineText` renders
   them in prose fields; the hero title stores no marks. A mark the spec
   cannot store is refused, never dropped. Adding italic, links or anything
   beyond those two is a spec change for #218.
4. **Regeneration bundles the compiler.** The editable copy carries the
   compiler, about 3.5 MB of script, so the static and published pages are
   regenerated offline, byte-identical to Node.

## Gaps and follow-up

- **No real OS input method was available.** Vietnamese input was simulated
  with CDP composition and insert events in headless Chromium. #226 must
  check by hand with macOS Telex, Windows Unikey and EVKey, and a phone
  keyboard, including macOS NFD input.
- **Only Chromium was measured.** Firefox and WebKit, on a quiet machine and
  on a mid-range phone, are open for #226.
- **The spike supports text edits only.** Structural edits, media, undo
  across saves, autosave and Save As belong to #218 to #222. The spike only
  proves that they cannot cause silent loss: they are refused.
