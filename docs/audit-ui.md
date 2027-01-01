# Visual audit

`ak-render audit-ui` checks how a compiled page looks and behaves: whether it
scrolls sideways on a phone, cuts off chart labels, draws text a reader cannot
read, or depends on JavaScript to show content. It complements the compiler's
own checks rather than replacing them:

- `validate` checks the spec. It never opens a browser.
- `verifyDocument` (run on every compile) and `motion audit` stay the fast,
  structural compiler checks.
- `audit-ui` looks at the artifact a reader actually receives.

```bash
ak-render audit-ui page.yaml                         # quick: structural, no browser
ak-render audit-ui page.yaml --preset publication    # real browser
ak-render audit-ui page.html --preset publication --evidence-dir audit/ --json
ak-render audit-ui news.yaml --preset publication --rubric editorial   # editorial hierarchy too
```

## Presets

| Preset | Runs | Cost |
| --- | --- | --- |
| `quick` (default) | Reads the resolved theme and the compiled markup. | Milliseconds, synchronous, no browser. Safe to run after every render, and on the remote MCP server. |
| `publication` | Every quick check, plus a headless Chromium at 375×812, 768×1024 and 1440×900 in light and dark, then no-JS, reduced motion and print (A4). | About 1–3 s per page. Local CLI or MCP, or the remote MCP server where it has Browser Run. |

`publication` needs Playwright (`playwright-core`, `playwright` or
`@playwright/test`) and a Chromium build. It drives the browser export drives:
`--chromium <path>`, else `AK_RENDER_CHROMIUM`, else an installed Chrome or
Edge, else a Chromium Playwright manages
(`npx playwright install chromium`). When no browser starts, the report says `audit/browser-unavailable`
and is marked incomplete; the quick findings still come with it.

## Budget and isolation

- **Time.** `--timeout <ms>` (default 60 000, at most 300 000) bounds the whole
  browser run, browser start included. A run that hits it stops, reports `audit/budget-exceeded` with
  the number of checks that finished, and is marked incomplete.
- **Network.** Every request the page makes is blocked. Relative assets
  (images, video, audio, captions) are served from the directory beside the
  spec or page and never from outside it, symlinks included. Each blocked URL
  is a finding. The bundled launcher also starts Chromium with no name
  resolution and a dead proxy, so hints the page gives the browser itself
  (preconnect, DNS prefetch) cannot reach the network either.
- **Concurrency.** One process runs at most two browsers at once; further
  publication audits (for example concurrent MCP calls) wait their turn.
- **Scripts.** Given a spec, the audit compiles it itself, so the only script
  that runs is the runtime this compiler emitted. Given HTML, the page did not
  come from this audit, so it runs with JavaScript off and the report says
  `scripts: disabled`; interaction and no-JS comparisons are skipped.

## Findings

Every finding carries a `rule`, a `severity`, a `message`, the block's spec
`path` (or `html` / `$` when no spec path applies) and `nodeId`, the
`viewport`, `scheme` and `mode` it was measured in, the measured `evidence`
(selector and numbers, enough to reproduce it), an `evidenceRef` to the
check's screenshot when `--evidence-dir` is given, and a deterministic `fix`.
Screenshots are taken at rest, from a second page with reduced motion, as PNG
export is: no entrance or counting figure is caught half way. That second page
is also marked as a still, as for export, so a summary rail that scrolls when
read is whole in the evidence. Measurements still come from the page as it is
read, with motion.
A report lists at most 20 findings per rule plus one that counts the rest;
`counts` always covers every finding. Findings are sorted, so the same input,
compiler and browser build give the same report.

| Rule | Preset | Severity | What it catches |
| --- | --- | --- | --- |
| `ui/theme-contrast` | quick | error | A theme text colour below WCAG 2.2 AA (4.5:1) on a surface it is drawn on. |
| `ui/wide-table` | both | warning | A table much wider than a phone screen (7 or more columns), read by scrolling sideways. |
| `ui/long-chart-label` | quick | info | A chart category label longer than 16 characters. |
| `ui/horizontal-overflow` | publication | error | The page scrolls sideways at a viewport, as rendered or with its disclosures open. |
| `ui/clipped-chart-label` | publication | warning | A chart label drawn outside its chart and cut off. |
| `ui/text-contrast` | publication | error | Rendered text below WCAG 2.2 AA against the background it is drawn on. |
| `ui/small-text` | publication | warning | Readable text set below 10px on a phone. |
| `ui/touch-target` | publication | warning | A control (or its label) under 24px in its shorter dimension on a phone (WCAG 2.5.8). |
| `ui/broken-image` | publication | error | An image that failed to load. |
| `ui/script-error` | publication | error | The compiled runtime threw or logged an error. |
| `ui/interaction-failed` | publication | error | A tab, disclosure or theme toggle that did not change state when activated. |
| `ui/no-js-hidden` | publication | warning | A block visible with JavaScript and hidden without it. |
| `ui/reduced-motion` | publication | error | An element that still animates with reduced motion requested. |
| `ui/state-overflow` | publication + states | error | The page scrolls sideways in a sampled state (an open tab, disclosure, dialog or motion instant); a warning at a motion's start or middle. |
| `ui/state-hidden` | publication + states | error | Content a sampled state should show (a tab panel, a dialog, a block at the end of its motion) is not visible. |
| `ui/state-clipped` | publication + states | error | A dialog drawn outside the viewport. |
| `vision/suspect` | publication + vision | warning | A host vision evaluator flagged a region; advisory, library only. |
| `audit/network-request` | publication | error | A request the page attempted; the audit blocked it. |
| `audit/scripts-disabled` | publication | info | HTML audited with JavaScript off. |
| `audit/budget-exceeded` | publication | error | The run stopped at its time budget. |
| `audit/aborted` | publication | error | The browser stopped the run (a crash or a closed page). |
| `audit/browser-unavailable` | publication | error | No browser could be launched. |

The registry lives in [`src/audit/ui-audit-rules.ts`](../src/audit/ui-audit-rules.ts)
and the library exports it as `UI_RULES`. Add a rule there, with its fix,
rather than a second checker.

## Editorial rubric

`--rubric editorial` (MCP `rubric: "editorial"`, library `rubric: 'editorial'`)
adds a versioned, theme-independent publication rubric for news briefs,
digests and editorial reports: it judges hierarchy, rhythm and attribution,
not only whether the page breaks. It is opt-in and adds to either preset: its
structural rules run with `quick` (on the remote server too), and its measured
rules only with `publication`, inside the same browser checks and time budget
(it adds no check). The report names the rubric and its version,
`rubric: { id: "editorial", version: 1 }`; the version changes whenever a
rule, threshold or severity of the rubric changes.

The rubric never scores a page. Each rule is either **objective** (a reader
loses content or cannot read it), which may be an error, or **advisory** (a
design judgement), which is marked `advisory: true`, is never above `warning`
and so never fails the default `--fail-on error` gate. Gate advisory findings
only by choice, with `--fail-on warning`.

| Rule | Runs with | Kind | Severity | What it catches |
| --- | --- | --- | --- | --- |
| `editorial/duplicate-h1` | quick | objective | error / warning | No h1 or more than one (error); the h1 repeats a story headline word for word (warning). |
| `editorial/lead-prominence` | quick | advisory | warning | Two or more stories and no lead, more than one lead, or a lead that is not the first story in reading order. |
| `editorial/secondary-density` | quick | advisory | warning | An `editorial-layout` whose secondary stories hold more than 1.5 times the lead's words (from 120 words). |
| `editorial/hidden-primary` | quick | advisory | warning | The lead story, or half the story text, inside a later accordion section, tab or carousel slide. |
| `editorial/long-headline` | quick | advisory | info | A headline over 110 (lead), 90 (feature) or 72 (brief) characters, or a page h1 over 60. |
| `editorial/uniform-weight` | quick | advisory | warning | Four or more stories in a row with the same prominence and the same photo treatment. |
| `editorial/reference-visibility` | quick | advisory | info / warning | A story attributed only by its headline link (info); a references list inside a later accordion section or tab (warning). |
| `editorial/weak-h1` | publication | advisory | warning | Another heading renders at least as large as the h1, at 375, 768 or 1440 px. |
| `editorial/measure` | publication | advisory | warning | A body paragraph (3+ lines) averaging over 90 characters a line, or under 25 at 768 px and up. |
| `editorial/tight-line-break` | publication | advisory | info | Wrapped headings with line-height under 0.9, prose under 1.3, or a headline whose last line is under a fifth of its widest. |
| `editorial/hidden-citation` | publication | objective | error | A source, byline, credit, digest entry or reference visible on the phone screen is missing in print or without JavaScript. |
| `editorial/print-legibility` | publication | objective | warning / error | In print, text below 7pt (warning) or below WCAG AA contrast (error). |

Structural rules read the stories, headlines and h1 from the compiled markup,
so compiled HTML is judged too; where a story sits (its `editorial-layout`
region, or behind a control) comes from the IR and is judged only for a spec.
The thresholds are exported beside the rules
([`ui-audit-editorial.ts`](../src/audit/ui-audit-editorial.ts),
[`ui-audit-editorial-measured.ts`](../src/audit/ui-audit-editorial-measured.ts)).

The structural scan reads the page once, front to back: a story ends at its
`</article>` or where the next `<article` opens, at most 2,000 stories and 64 KiB
of each story are read (`MAX_STORIES`, `MAX_STORY_BODY`), and unclosed markup
costs no more than closed markup, so a page at the 8 MB input limit is judged in
well under a second.

The golden gallery in
[`fixtures/editorial-rubric/`](../fixtures/editorial-rubric/) holds good and bad
editorial pages, English and Vietnamese, specs and one hand-made HTML page,
with the findings each must produce in
[`expected.json`](../fixtures/editorial-rubric/expected.json). The good pages
pass the publication preset with no finding at all;
`tests/unit/editorial-rubric.test.ts` checks the structural findings and
`tests/browser/editorial-rubric.spec.ts` the browser ones. Change the
expectations only together with the rubric version.

The report corpus in
[`fixtures/editorial-rubric/corpus/`](../fixtures/editorial-rubric/corpus/)
holds 12 realistic reports, pinned in its own
[`expected.json`](../fixtures/editorial-rubric/corpus/expected.json) to no
finding at warning or above. The browser test runs each under the publication
preset with the rubric and keeps the screenshots of every check (375, 768 and
1440 px in light and dark, no-JS and print) in the test's output folder. It
covers these axes:

| Spec | Theme | Length | Language | Stories | Photos | Table / chart |
| --- | --- | --- | --- | --- | --- | --- |
| `en-front-page-15-stories` | newspaper | long | EN | 15 | 5 | no |
| `vi-front-page-15-stories` | crimson-press | long | VI | 15 | 0 | no |
| `en-single-story-short` | editorial | short | EN | 1 | 0 | no |
| `vi-single-story-long` | newspaper | long | VI | 1 | 1 | no |
| `en-report-table-chart` | editorial | medium | EN | 4 | 0 | table, bar chart |
| `vi-report-table-chart` | crimson-press | medium | VI | 4 | 0 | table, line chart |
| `en-photo-essay` | crimson-press | medium | EN | 5 | 4 | no |
| `vi-briefs-digest` | editorial | short | VI | 4 | 0 | no |
| `en-long-feature-references` | newspaper | long | EN | 4 | 1 | no |
| `en-executive-briefing` | executive-report | medium | EN | 3 | 0 | table |
| `vi-research-notebook` | research-notebook | medium | VI | 1 | 0 | line chart |
| `en-swiss-digest` | swiss-clean | medium | EN | 4 | 3 | no |

Every spec also passes under each of the editorial, newspaper and
crimson-press themes (`--theme`) with no finding at all.

The rubric does not judge taste, and no model runs inside it. Aesthetic
preference (blind pairwise review of old and new layouts by people) is a
separate, offline evaluation and never part of compilation or this audit.

## Gates

`--fail-on <error|warning|info|none>` (default `error`) sets the exit code: 1
when a finding at or above that severity exists, 0 otherwise, 2 for a usage
error. An incomplete report fails every gate except `none`: a check that did
not run is not a pass. HTML input always carries the info notice
`audit/scripts-disabled`, so `--fail-on info` cannot pass for HTML; gate HTML
at `warning` or above. `--json` prints the report with `gate: { failOn,
failed }`.

## Quality gate receipts

With `--qgp <mode|profile>` (MCP and library: `qgp`), the report also carries a
QGP receipt and decision: a verdict of `pass`, `fail`, `inconclusive` or
`skipped`, the coverage behind it, and the states a page hides on load
(`--qgp motion-state`). The `ui/state-*` rules above run only there. Without it
the report is unchanged. See [docs/qgp.md](./qgp.md).

## MCP and library

The local MCP server (`ak-render mcp`) exposes `audit-ui` with `spec` or
`html`, an optional `preset`, `rubric`, `theme`, `timeoutMs` and `qgp`. The remote
server takes the same arguments. It runs `quick` under the `validate` limit, and
`publication` in a Browser Run session under its own `audit` limit, with the same
checks, budget, editorial rubric and findings as the CLI but no `evidenceRef` and
no relative assets (the page is the only source); see
[Publication audit on Browser Run](../apps/cloud/README.md#publication-audit-on-browser-run).
A deployment without Browser Run answers `AUDIT_UNAVAILABLE`, which points at
the local CLI.

```ts
import { auditUi, auditUiQuick, uiAuditFails } from '@bestagentkits/render';

const quick = auditUiQuick(spec);                       // synchronous, no browser
const full = await auditUi(spec, { preset: 'publication', timeoutMs: 30_000 });
const news = await auditUi(spec, { preset: 'publication', rubric: 'editorial' });
if (uiAuditFails(full, 'error')) process.exitCode = 1;
```

`auditUi` takes `launch` to supply your own Playwright-compatible browser and
`executablePath` to pick a Chromium binary; it closes the browser it is given.
A browser from `launch` is yours to start offline (see `OFFLINE_CHROMIUM_ARGS`
in [`src/audit/ui-audit-browser.ts`](../src/audit/ui-audit-browser.ts)); request
interception still blocks every request it makes.
