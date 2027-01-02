# @bestagentkits/render

A declarative page compiler for coding agents. An agent writes a short YAML or
JSON **Page Spec**; `ak-render` compiles it into one deterministic,
self-contained, interactive **HTML file**.

[![The AK Render landing page, itself compiled from a Page Spec](./docs/assets/landing.webp)](https://render.agentkit.best)

**[render.agentkit.best](https://render.agentkit.best)** · [Gallery](https://render.agentkit.best/gallery/) · [Agent guide](./docs/agent-guide.md) · [npm](https://www.npmjs.com/package/@bestagentkits/render)

Agents describe meaning and composition. The compiler owns HTML, CSS,
interaction, accessibility, responsive layout, theming, fonts, security policy
and byte-for-byte determinism. The agent spends tokens on the content instead
of on markup, and the result looks designed every time.

- **Offline by default.** The file opens from disk (`file://`) and makes zero
  network requests. Fonts are embedded; nothing loads from a CDN.
- **Deterministic.** The same spec and compiler version produce the same bytes.
- **No escape hatch.** A spec cannot carry raw HTML, CSS or JavaScript, so a
  page cannot drift off the design system or smuggle in a script.
- **Local is canonical.** No account, no server, no API key.

## Quick start

Requires Node.js >= 20.11.

1. Write a spec, `plan.yaml`:

   ```yaml
   version: 1
   meta:
     title: Migration plan
     description: How we move the API to the new gateway.
   theme:
     preset: editorial
   blocks:
     - type: hero
       eyebrow: Plan
       title: Migration plan
       description: Move the public API to the new gateway without downtime.
     - type: section
       title: Steps
       blocks:
         - type: steps
           items:
             - title: Mirror traffic
               text: Send a copy of production requests to the new gateway.
             - title: Switch reads
               text: Route read endpoints once error rates match.
     - type: callout
       tone: info
       title: Rollback
       text: Point DNS back to the old gateway; no data migrates.
   ```

2. Validate it, then compile it:

   ```bash
   npx -y @bestagentkits/render validate plan.yaml
   npx -y @bestagentkits/render plan.yaml --out plan.html
   ```

3. Open `plan.html` in any browser. It is one file you can attach, email or
   commit.

## Usage guide

### Find the blocks you need

There are 108 block types in eight categories (layout, content, data,
interaction, media, showcase, engineering, product), from primitives (`section`,
`grid`, `split`, `text`) to semantic blocks that carry the design for you
(`hero`, `steps`, `timeline`, `kpi`, `data-table`, `chart`, `kanban`,
`pricing`, `social-post`, `social-feed`, `cta`). Find the ones you need, then
read only their contracts:

```bash
ak-render catalog                        # every block by category, and every action
ak-render catalog --category data        # one category
ak-render search-catalog sortable table  # rank block types by intent words
ak-render describe kpi chart --compact   # one line per prop, for several types
ak-render describe timeline --json       # one full contract: defaults, bounds, a11y notes
```

### Icons

Blocks take an `icon` by meaning, never as markup. `icon: gauge` names a
concept and the theme's icon profile decides which pack draws it; `icon:
phosphor:rocket` pins an exact glyph; `icon: { name: gauge, size: lg, label:
Speed }` sets a size (`xs`–`xl`) and an accessible name. Five packs are bundled
as a curated, license-tracked subset (Lucide, Phosphor, Tabler, Pixelarticons,
Codicons); a page embeds only the glyphs it uses, once each, as same-document
SVG symbols, so the output stays offline and deterministic. See
[docs/icons.md](./docs/icons.md).

```bash
ak-render icons search gauge          # English or Vietnamese, up to 8 hits
ak-render icons describe gauge        # packs, variants, license; never SVG
ak-render icons packs                 # bundled packs and their licenses
```

Containers (`section`, `grid`, `split`, `stack` and the page layouts
`sidebar-layout`, `main-aside`, `rail-layout`) take their children under
`blocks:`. Tabs, accordion sections, carousel slides and bento tiles hold
blocks too, under `items[i].blocks`.

Text is plain text, with one exception: in prose props such as `text`, a step's
or list item's `text`, a `description` or a `caption`, a pair of backticks
renders as inline code, so `` `ak-render catalog` `` reads as a command, and a
pair of double asterisks renders as bold, so `**required**` stands out. Block
titles, step, timeline and card titles, table cells, comparison items and
key-value values render the same spans. Nothing else is parsed as markup, an
unpaired marker stays literal, and the document title, code blocks and
terminal lines are never changed. `describe` marks each prose prop.

When a prose value needs emphasis or a link, write it as a list of typed spans
instead of a string. A span is `{ text, marks?, href? }`; `marks` takes
`strong`, `em` and `code`, and `href` follows the same link rules as every
other URL (relative paths, `#anchors`, `https`, `http`, `mailto`). Span text is
always literal, so there is no raw HTML and no Markdown to escape:

```yaml
- type: text
  text:
    - text: "Read the "
    - text: release notes
      href: docs/release-notes.html
      marks: [strong]
    - text: " before upgrading."
```

A string keeps rendering exactly as before. Verbatim text (code, terminal and
log lines, social posts, 3D and chart summaries) takes only strings.

### Compose a page from an intent

For a common page kind, skip the spec: `compose` takes a typed intent and its
content slots and expands them, deterministically and without a model call,
into an ordinary Page Spec built from existing blocks, then compiles it. The
intents are `investment-report` (thesis, key facts, metrics, scenario
projections over one shared dataset, risks, milestones and sources) and
`news-digest` (an issue's masthead, ordered stories with lead, top, standard
or brief prominence, topic sections, insights, datasets, per-platform
engagement and numbered sources). The
expanded spec is yours to keep editing with the full block vocabulary; see
[docs/compose.md](./docs/compose.md).

```bash
ak-render compose intents                                   # intents and their slot schemas (--json)
ak-render compose report.yaml --out report.html --spec-out report.spec.yaml
ak-render compose report.yaml --dry-run                     # print the expanded spec only
```

### Publish in one call

`publish` is the bounded workflow around those steps: compose (or validate and
apply only safe repairs), compile exactly as `render` does, run the quick
audit, store the page and read it back. It returns a receipt, never the HTML,
and reports success only when the stored bytes' SHA-256 matched:

```bash
ak-render publish report.yaml --out report.html --json
```

```json
{ "ok": true, "status": "saved-private", "phase": "verify", "out": "/work/report.html",
  "specHash": "s-…", "artifactHash": "sha256:…", "auditSummary": { "preset": "quick", "counts": { "error": 0, "warning": 0, "info": 0 } } }
```

A failure is a `failed` receipt with the `phase` and a typed `failure` (`code`,
`retryable`, `remediation`). Locally the page is a private file; share links,
URLs and expiries come from the remote server. Options, idempotency and the
failure codes are in the [agent guide](./docs/agent-guide.md#publish-one-call-to-a-verified-page).

For a report that must outlive preview links, publish into a destination:
`--destination <dir> --path ai/2026-10-19 [--visibility public]` keeps
immutable versions behind a stable URL with rollback and revoke, locally or
on the hosted server. Locally, `--destination` is the folder you serve and
holds only public pages; aliases and every version live in a private store
outside it, by default in your per-user state folder
(`$XDG_STATE_HOME/ak-render/destinations/<hash>`, else
`~/.local/state/…` on Linux, `~/Library/Application Support/…` on macOS,
`%LOCALAPPDATA%\…` on Windows), or wherever `--store <dir>` says. Back the
store up, never sync it to a host; a store inside the served folder, even
through a symlink, is refused. The store records every file it copies into the
served folder with its hash and never writes, overwrites or deletes any other,
so a publish that meets another store's pages (another user or environment) or
a hand-written page fails with `STORE_MISMATCH` instead of deleting published
version permalinks. See [docs/publish-destinations.md](./docs/publish-destinations.md).

**Local documents.** `ak-render docs studio <folder>` edits a folder of Page
Specs with history, offline; see [docs/docs-studio.md](./docs/docs-studio.md).
`ak-render docs cloud` does the same for documents in AK Cloud; see
[docs/cloud-docs-editing.md](./docs/cloud-docs-editing.md).

### Start from a page recipe

A recipe is a complete, valid starter spec for a common page: a dashboard, a
benchmark report, an architecture review, an incident report, a product
showcase, a case study, a release recap, an implementation plan, a research
report or a decision memo. Replace its placeholder text and data, then validate.

```bash
ak-render recipes                          # names, summaries and the blocks each uses
ak-render recipe dashboard > page.yaml     # the starter spec as YAML
```

### Datasets and state

Declare a table once under `datasets` and bind charts, tables and widgets to it
with `dataRef`, reshaped by a bounded `transform` that can also derive ratios,
deltas, percent changes, shares, running totals and a table total row. A `kpi` card
can `cite` the dataset it reports, so the compiler fills the value or warns when
the written value disagrees. Native controls write page
`state`, `visibleWhen` switches views from it, and `filter-bar` filters a table,
board or log. All of it is data, and every page still reads completely with
scripts off. See [docs/data-and-state.md](./docs/data-and-state.md).

### Validate and fix

```bash
ak-render validate plan.yaml --json
```

The result is `{ ok, diagnostics[] }`. Each diagnostic has a stable `code` and
the JSON `path` to fix, such as `$.blocks[1].blocks[0].items[2].title`. Exit
code `1` means "fix and retry"; `2` means the input could not be read or the
output could not be written.

### Compile

```bash
ak-render plan.yaml --out plan.html            # compile is the default command
ak-render plan.yaml --out plan.html --json     # print bytes, hash, features, warnings
ak-render - --out plan.html < plan.yaml        # read the spec from stdin
ak-render plan.yaml --theme blueprint          # override the spec's theme
```

When the page goes to standard output (no `--out`, or `--out /dev/stdout`),
`--json` and the summary go to stderr, so nothing follows the page.

### Themes

Twelve built-in presets, each with a light and a dark scheme and an embedded
display face: `blueprint`, `crimson-press`, `data-console`, `editorial`,
`executive-report`, `newspaper`, `paper-ink`, `product-studio`, `research-notebook`,
`swiss-clean`, `terminal-mono` and `warm-signal`. Presets also choose
component recipes, such as ledger tables or outlined cards, from closed lists.
Pick one under `theme.preset`, or extend one with validated tokens:

```yaml
theme:
  preset: team-theme
  extends: editorial
  tokens:
    color-accent: "#b8860b"
    motion-policy: reduced  # state feedback only; `none` is a still page
```

`ak-render themes` lists the presets it can see, including project and user
presets. See [docs/themes.md](./docs/themes.md).

### Interaction

Tabs, accordions, carousels, native form controls, filter bars, sortable
tables, dialogs, copy buttons and the theme toggle come from a small trusted
runtime. A spec wires them with a closed
set of declarative actions (`ak-render catalog` lists them); there is no
JavaScript field. Every page reads completely with scripts off, with motion
reduced, in print and in a screenshot.

A block can also opt into one named motion recipe, such as
`motion: reveal-soft` or `motion: tabs-slide`. The compiler owns the CSS, the
timing and the reduced-motion fallback; see [docs/motion.md](./docs/motion.md).
`ak-render motions search <intent>` finds a recipe, and `ak-render motion audit
<spec|page.html>` reports motion problems with a rule id, a path and a fix.
`ak-render motion studio page.yaml` opens a local dashboard to inspect, tune,
preview and accept motion changes as a reviewed diff to the spec, and shows
the same edit as a JSON Patch for `ak-render patch`. For a diagram panel it also
inspects the layout and offers the diagram motion presets.

`ak-render audit-ui page.yaml` checks the compiled page itself: the `quick`
preset reads the theme and markup, and `--preset publication` opens it in a
headless Chromium at 375, 768 and 1440 px in light and dark, then no-JS,
reduced motion and print, with every network request blocked. Each finding
names the rule, the block's spec path, the viewport, the evidence and a fix.
`--rubric editorial` adds the versioned editorial rubric (headline hierarchy,
lead prominence, measure, attribution in print), whose design findings are
advisory and never fail the default gate; see [docs/audit-ui.md](./docs/audit-ui.md).
`--qgp <profile>` adds an opt-in Quality Gate Protocol receipt with a single
verdict and state coverage (`--qgp motion-state` samples tabs, disclosures,
dialogs and motion instants); see [docs/qgp.md](./docs/qgp.md).

### Review a plan in the page

End a plan with a `feedback` block and put each open question in a `decision`
block. The reader selects any text, or uses a section's Comment button, to
leave a comment, picks an answer for each decision, and presses **Copy
feedback**. That copies one plain-text prompt with every answer and comment,
each pointing at its section, block or code lines, to paste back to the agent.
Comments survive a reload and reset when the page is recompiled with new
content. Nothing leaves the browser.

```yaml
- type: decision
  question: How do we roll back a failed switch?
  options:
    - label: Flip the routing flag
      recommended: true
    - label: Point DNS back to the old gateway
- type: feedback
```

### Images, video and the network

Local paths (`assets/shot.png`) resolve beside the spec; `validate` and
`compile` warn at the path of one whose file is missing. A remote URL renders as a labelled
fallback with a link unless the spec opts in. A remote video `poster` is the
exception: it has no fallback, so `validate` rejects it at its own path until
the page allows remote `images`:

```yaml
policy:
  network:
    allow: [images, media]
```

An `image` or `video` with a known size can declare `width` and `height`
(whole pixels, set together). The page then reserves the box before the file
loads, so the content below it does not shift:

```yaml
- type: image
  src: assets/shot.png
  alt: The release dashboard
  width: 1600
  height: 900
```

The page's Content Security Policy is derived from that policy. See
[docs/media-policy.md](./docs/media-policy.md).

## Use it from an agent

For a page kind `compose` knows, one `compose` call is the whole task, and one
`publish` call also stores it and returns a verified receipt. Otherwise
agents follow one loop: find blocks with `catalog` or `search-catalog`, start
from a `recipe` when one fits, `describe --compact` the blocks they use,
`validate` and fix diagnostics by JSON path, then compile. Later edits are
small `patch` calls that address blocks by `id`, not a rewritten spec. The
[agent guide](./docs/agent-guide.md) has the details and [llms.txt](./llms.txt)
is the LLM-facing index.

### Install the agent skill

The `ak-render` skill ([skills/ak-render/SKILL.md](./skills/ak-render/SKILL.md))
teaches an agent that loop.

**From the MCP server**: a client that speaks MCP 2026-07-28 and the Skills
extension reads the same skill from `ak-render mcp` or the remote server as
`skill://ak-render/SKILL.md`, with nothing else to install. See
[docs/mcp-skills.md](./docs/mcp-skills.md).

**Any agent**, with the [skills CLI](https://github.com/vercel-labs/skills):

```bash
npx skills add bestagentkits/ak-render
```

**Claude Code**, as a plugin that also registers the MCP server:

```bash
claude plugin marketplace add bestagentkits/ak-render
claude plugin install ak-render@ak-render
```

The Claude plugin is the self-contained folder
[`plugins/ak-render/`](./plugins/ak-render/README.md). It needs Node.js 20.11+
on the machine running Claude, so it works in Claude Code and in Cowork
sessions on your computer, not in claude.ai chat; use the remote MCP server
below there. See [docs/claude-plugin.md](./docs/claude-plugin.md).

**Codex and ChatGPT**, as a plugin:

```bash
codex plugin marketplace add bestagentkits/ak-render
codex plugin add ak-render@ak-render
```

### Three ways to run it

All three serve the same tools with the same contracts, backed by the same
compiler, so a spec renders to the same bytes whichever an agent picks.

| Mode | Needs | `render` returns | Network |
| --- | --- | --- | --- |
| Local CLI | Node 20.11+ | writes `--out`, prints a summary with `--json` | none |
| Local MCP (stdio) | Node 20.11+ | writes `out`, returns a summary | none |
| Remote MCP (Streamable HTTP) | an AgentKit token | stores the page, returns a summary and `artifactUrl` | yes |

Local is canonical and needs no account. The remote server exists for agents
that cannot install Node or need a URL to hand someone.

**Local CLI.** The loop above, with `ak-render` on the path or through `npx`.

**Local MCP over stdio.** `ak-render mcp` serves `catalog`, `search-catalog`,
`describe`, `search-icons`, `describe-icon`, `icon-packs`, `motions`, `recipes`, `recipe`, `validate`, `repair`, `patch`, `audit-motion`, `audit-ui`, `compose`, `publish`, `render`, `export` and `themes` as MCP
tools. `render`, `compose` and `publish` write the HTML to disk
and returns only a summary, so the page never enters the agent's context.
`export` writes PNG, PDF or (deck) PPTX with a local browser, and `show: true`
returns the picture, so the agent can look at its page. A picture or a sheet
cannot be scrolled, so the export measures a page's tables, boards and flows and
lays out differently only the ones that do not fit.

```json
{
  "mcpServers": {
    "ak-render": { "command": "npx", "args": ["-y", "@bestagentkits/render", "mcp"] }
  }
}
```

**MCP App view (experimental, off by default).** Started with
`AK_RENDER_MCP_APPS=1`, `ak-render mcp` also serves an MCP App view,
`ui://ak-render/view/1`, to a client that declares the
`io.modelcontextprotocol/ui` extension: `render` then shows the compiled page
inline with its outline, while the agent still reads only the summary. Other
clients, and every client without the flag, see the same tools and results as
before. The view has no real-host evidence yet, so the flag may change or go
away. See [docs/mcp-apps.md](./docs/mcp-apps.md).

**Live preview (opt-in workflow, opt-out inside it).** `ak-render mcp --live`
adds one `live` tool: `live start` returns a preview URL at once, before any
block exists; each `live update` commits JSON Patch ops atomically and the open
preview shows the new revision without reloading; `live finish` writes the same
page `render` would. The preview listener starts only on the first `live start`
and binds `127.0.0.1`. `live: false` or `motion: false` opts out. Without
`--live` the tool list is unchanged and nothing listens. See
[docs/live-preview.md](./docs/live-preview.md).

**Remote MCP over Streamable HTTP.** `https://render.agentkit.best/mcp` serves
`catalog`, `search-catalog`, `describe`, `search-icons`, `describe-icon`, `icon-packs`, `motions`, `recipes`, `recipe`, `validate`,
`repair`, `patch`, `audit-motion`, `audit-ui` (the publication preset on a deployment with Browser Run), `compose`, `publish`, `render` and `themes` with the same contracts. A remote server cannot write into your filesystem, so
`render`, `compose` and `publish` take no `out`: it stores the page and returns the same summary plus an
`artifactUrl` that lives for one hour, or a share link that lives for 30 days
with `share: true`. The HTML still never enters the agent's context.
Pass `retainSpec: true` to keep the spec beside the page, and call the
remote-only `artifact-export` with the `artifactUrl` for signed, expiring
download URLs of the HTML, a PNG, a PDF or the retained spec, so the page can be
saved and edited locally without its bytes passing through the agent.
Use `document` to manage [Cloud pages and decks](docs/documents.md).
Use `publish` with destination `reports` and a path for a [versioned report](docs/publish-destinations.md).
The `destination` tool lists versions and supports rollback and revocation.
Any AgentKit account can render over OAuth. The free tier allows ten calls
per minute. Sharing requires a kit and the share grant. API keys require a kit.

```json
{
  "mcpServers": {
    "ak-render": { "type": "http", "url": "https://render.agentkit.best/mcp" }
  }
}
```

The client signs in to agentkit.best through OAuth the first time it connects
and refreshes on its own; a grant in regular use lasts indefinitely, and one
left idle expires after 365 days. For CI or a client without OAuth, send a
personal AgentKit API key (`ck_live_…`) instead, which lasts until revoked:
add `"headers": { "Authorization": "Bearer ${AGENTKIT_TOKEN}" }`.

**ChatGPT.** The ChatGPT plugin package in
[`packaging/chatgpt/`](./packaging/chatgpt/) points at this same endpoint with
OAuth, so a ChatGPT user signs in to AgentKit and needs neither Node nor npm.
`pnpm plugin:chatgpt` checks it against the Agent Plugins schemas and the
directory limits, then writes the upload ZIP to `.tmp/chatgpt-plugin/`. The
root `mcp.json` and `plugin.json` stay the local stdio install for Codex and
desktop clients.

**Cursor and Grok Bot.** The plugin folder
[`plugins/ak-render-cursor/`](./plugins/ak-render-cursor/README.md), listed by
the root `.cursor-plugin/marketplace.json`, points at the same endpoint with
OAuth and ships a skill for the remote workflow. `pnpm plugin:cursor:check`
checks it against the marketplace's plugin reference and review checklist. See
[docs/cursor-plugin.md](./docs/cursor-plugin.md) for the sources, decisions and
the owner's submission steps.

Details, limits and the REST routes are in
[apps/cloud/README.md](./apps/cloud/README.md).

## Token cost

The compiled page goes to disk, never through the model. What the agent pays
is guidance it reads, the spec it writes, and a one-line summary it reads back.
That agent cost is what AK Render optimizes. The size of the emitted HTML is
not a goal: the file inlines its stylesheet, fonts, icons, diagrams, highlighting
and runtime so it looks designed and works offline without the agent writing any of it.

| Part of a page task | Hand-written HTML | AK Render |
| --- | ---: | ---: |
| Presentation guidance read | 25.0k (baseline mean) | 10.8k (shared contract, skill, catalog, `describe --json`) |
| Written by the agent | 13.9k (median legacy page) | 7.0k (projected spec) |
| Returned into context | the written page is already there | 0.1k (render summary) |
| **Total, estimated** | **38.9k** | **17.9k (−54%)** |

With the compact workflow the agent guide recommends,
`describe <types...> --compact`, the guidance read is 6.1k and the total
13.3k (−66%). The spec written and the summary returned are the same.

- **Benchmarked:** presentation context drops 64–68%, from 23.7k–26.6k tokens
  of AgentKit's legacy HTML guidance to 7.9k–8.5k on the `ak-render` skill
  route: the shared AgentKit contract, the skill, `catalog`, and the
  `describe --json` output of the blocks a task uses
  ([render benchmark](./docs/artifacts/benchmark-render.md)). The `ak:preview`
  diff task (68%) follows AgentKit's reference-loading table directly; the
  explain, brainstorm and plan rows use the `ak-preview` reference set as a
  proxy for their hand-written HTML route.
- **Measured on 12 HTML pages agents wrote in real projects:** a median of 26%
  of each page is visible text; the rest is markup, CSS and script. The
  projected median output saving is 54%. A page that is mostly prose saves
  little or nothing: one of the twelve grew by 32%.
- **Measured with a live model:** the
  [agent A/B baseline](./docs/artifacts/agent-ab-baseline.md) runs the same
  tasks on the existing flow and on the flow with the new tools, and records
  provider-reported tokens, tool calls, repairs, wall time and a 375 px
  overflow check per task, with confidence intervals. With `repair` shipped
  and `compose` not yet, the model never called `repair` and the after arm
  shows no token or wall-time saving; no saving is claimed.
- **Compiler time is not the bottleneck:** the
  [stage profile](./docs/artifacts/stage-profile-diagnosis.md) puts the whole
  local pipeline at 16–40 ms warm for ordinary pages (179 ms for a 68-block
  stress page), against 17–18 s of median task wall time in the A/B baseline.
  `--profile` shows the per-stage split for any page
  ([docs/stage-profiling.md](./docs/stage-profiling.md)).
- **Not measured yet:** human-rated output quality.

Characters are measured; tokens are estimated at 4 characters per token. Method
and per-page data: [agent token cost](./docs/artifacts/agent-token-cost.md),
produced by `benchmarks/agent-token-cost.mjs`.

## Design in one screen

```text
Page Spec (JSON/YAML, authored by a model)
   |  parse -> validate -> normalize
   v
internal IR (flat nodes, stable content-derived IDs)
   |  resolve registry -> resolve theme -> render
   v
single self-contained HTML document
   |  collect used assets/runtime features -> assemble -> verify
   v
deterministic artifact (opens from file://, zero network by default)
```

Six decisions define the boundary, argued in
[ADR 0001](./docs/adr/0001-page-spec-compiler-boundary.md):

1. **Page Spec is authoring; the IR is compiler-internal.** The nested,
   model-friendly spec normalizes into a flat node graph with stable IDs for
   rendering, future diff/patch/editor tooling, and MCP surfaces.
2. **Catalog and registry are separate.** `catalog()` is compact and cheap;
   `describe(type)` carries the full contract, and `--compact` one line per
   prop. Discovery stays out of the token
   budget until a block is actually selected.
3. **The interaction runtime is trusted and declarative.** A closed action
   vocabulary, one small event-delegation script, native HTML controls first,
   and only the feature modules a page uses.
4. **Themes are typed data, never CSS.** Built-in presets plus user presets that
   `extends` them. No CSS escape hatch, no CDN fonts.
5. **Local is canonical; cloud is opt-in.** The hosted renderer and the remote
   MCP server reuse the same compiler and tool contracts and are never the
   source of truth.
6. **Optional capabilities arrive as adapters.** Diagrams can delegate to an
   installed diagram compiler; without one, a structured fallback renders.

## Install as a dependency

```bash
pnpm add @bestagentkits/render
```

## Library API

```ts
import {
  render,
  validate,
  normalize,
  catalog,
  describe,
  loadTheme,
} from '@bestagentkits/render';
```

| Export | Purpose | Status |
| --- | --- | --- |
| `VERSION` | Package version, matching `package.json` | Available |
| `RenderError`, `isRenderError` | Stable error codes with JSON path and node ID | Available |
| `render(spec, options)` | Compile a spec to a standalone HTML artifact | Available |
| `validate(spec)` | Report spec diagnostics without rendering | Available |
| `compose(input, options)`, `composeSpec(input)` | Expand a typed intent into a Page Spec, then compile it (or not, with `dryRun`) | Available |
| `composeIntents()`, `composeInputJsonSchema()` | Compose intents with their content schemas | Available |
| `publish(input, { store, quality, visibility, idempotencyKey, retainSpec })`, `createFileStore({ out })` | Bounded compose/validate → safe repair → compile → quick audit → store → readback, returning a receipt | Available |
| `validate(spec, { suggest: true })` | Diagnostics with suggested JSON Patch `fixes` | Available |
| `repair(spec, { mode: 'safe' })` | Apply only semantics-preserving fixes, revalidate, log changes | Available |
| `patch(spec, ops, { baseHash, stableIds })`, `patchSpecText(text, ops)`, `specHash(spec)` | JSON Patch a spec, blocks addressed as `/blocks/@<id>`, with a content hash for optimistic concurrency; `stableIds` keeps block ids through structural edits | Available |
| `createMemoryDocumentStore()`, `projectSpec(spec)`, `applyProjection(base, blocks)` | Documents with stable ids and revisions behind one `DocumentStore` contract, and the editor projection that keeps unknown blocks locked ([document model](docs/document-model.md)) | Available |
| `compileEditable(spec)`, `ak-render spec.yaml --editable` (`compile(spec, { editable: true })` without Save) | One offline page with a Tiptap block editor: Read, Edit and Review modes, a registry-driven insert menu, an inspector for KPIs, charts and media, local images, audio, video and files embedded in the spec, undo, browser drafts with recovery, named snapshots with a block diff and safe restore, Save and Save As to a file, and separate editable and published exports compiled offline in the page; ordinary pages carry none of it ([editable pages](docs/document-model.md#editable-pages), [user guide and support matrix](docs/editable-html.md)) | Available |
| `normalize(spec)` | Produce the flat internal IR | Available |
| `catalog(options)` | Compact list of blocks and actions, optionally one `category` | Available |
| `searchCatalog(query)` | Block types ranked by intent words | Available |
| `describe(type)` | Full machine-readable contract for one entry | Available |
| `describeMany(types, options)` | Up to 12 contracts, full or `compact` | Available |
| `recipes()`, `recipe(name)` | Page recipe list, and one recipe's starter spec | Available |
| `motionCatalog()`, `searchMotions(query)`, `describeMotion(id, options)` | Motion recipe list, search and descriptor | Available |
| `auditMotionSpec(spec)`, `auditMotionHtml(html)` | Deterministic motion findings for a spec or a compiled page | Available |
| `loadTheme(input)` | Validate and resolve a theme preset | Available |
| `exportDeckPptx(deck, options)` | A deck as a native `.pptx` with a per-object compatibility report ([PowerPoint export](docs/slides-pptx.md); not verified in PowerPoint or Keynote) | Available |
| `buildThemeCatalog(options)` | Discover built-in, user, project, and explicit presets | Available |
| `@bestagentkits/render/canvas-editable` | [Make a private editable Canvas HTML file](docs/canvas-export.md#editable-html) that can save a copy and publish an individual frame offline. | Available |
| `@bestagentkits/render/canvas-sdk` | [Embed a local Canvas](docs/canvas-sdk.md) with its own selection, history and host permissions. | Available |
| `parseDesign`, `resolveLayout`, `resolveScene`, `sceneToSvg` and related canvas exports | Read, lay out and draw `.akdesign` design files ([design files](docs/design-files.md), [Canvas Studio](docs/canvas-studio.md), [import and export](docs/canvas-export.md), [libraries](docs/canvas-libraries.md), [frames in pages](docs/canvas-bridge.md), [agent edits](docs/canvas-agent.md)) | Available |

## Web decks and PowerPoint

A slide deck is a YAML or JSON file with `kind: deck` ([format](docs/deck.md);
`ak-render describe deck` prints the contract):

```bash
ak-render validate deck.yaml
ak-render deck.yaml --out deck.html                        # one offline web deck
ak-render export deck.yaml --format pptx --out deck.pptx   # native PowerPoint
ak-render export deck.yaml --format pdf --out deck.pdf     # one page per visible slide
ak-render export deck.yaml --format png --out deck.png     # deck-001.png, deck-002.png, …
```

For a [phone remote](docs/deck-phone.md), `ak-render present` starts a
private presenter and an HTTPS listener on a LAN address you choose. Ordinary
deck and presenter files still play offline without a listener.

`ak-render compose` with the `deck-outline` intent drafts a deck from a long
report, and `patch` or `document` edit it by slide and object id
([agent workflows](docs/deck-agent.md)).

[docs/slides.md](docs/slides.md) covers the web deck and its PDF and PNG export,
and [docs/slides-pptx.md](docs/slides-pptx.md) the PowerPoint export (not
verified in PowerPoint or Keynote).

## CLI reference

```bash
ak-render page.yaml --out page.html
ak-render deck.yaml --out deck.html       # web deck (docs/slides.md)
ak-render deck.yaml --editable --out edit.html  # offline deck editor
ak-render - --out page.html < page.yaml   # read the spec from stdin
ak-render validate page.json [--suggest]
ak-render compose <input|-> [--out <file.html>] [--spec-out <spec.yaml>] [--dry-run]
ak-render compose intents
ak-render publish <input|spec|-> --out <file.html> [--quality <draft|standard|strict>] [--idempotency-key <key>] [--spec-out <spec.yaml>]
ak-render repair page.yaml --out page.yaml   # apply safe fixes only
ak-render patch page.yaml '[{"op":"replace","path":"/blocks/@intro/text","value":"..."}]' [--base-hash <hash>] [--dry-run]
ak-render document <outline|read|patch|diff|history|...>  # revision-checked edits (docs/document-editing.md)
ak-render catalog [--category <c>]
ak-render search-catalog <terms...>
ak-render icons <search <terms...>|describe <icon>|packs>
ak-render describe <type...> [--compact]
ak-render motions [search <terms...>|describe <id...> [--compact]]
ak-render motion audit <spec|page.html|-> [--fail-on <severity>] [--baseline <report.json>] [--qgp <mode|profile>]
ak-render motion studio <spec> [--port <n>]  # local motion dashboard
ak-render audit-ui <spec|page.html|-> [--preset <quick|publication>] [--rubric editorial] [--fail-on <severity>] [--qgp <mode|profile>]
ak-render export <spec|-> --format <png|pdf> --out <file>  # local browser, 3D captured live
ak-render export <deck|-> --format pptx --out <file>       # native PowerPoint from a deck (docs/slides-pptx.md)
ak-render export <deck|-> --format <png|pdf> --out <file>  # one page or PNG per slide, local browser (docs/slides.md)
ak-render recipes
ak-render recipe <name>                   # YAML by default
ak-render resolve-post <post-url>         # authoring time: post URL -> social-post block
ak-render themes
ak-render mcp [--live]                    # MCP server over stdio; --live adds the live-preview tool
ak-render canvas studio <file.akdesign|folder> [--port <n>]  # local design editor
ak-render canvas export <file.akdesign> [--format <package|yaml|json>] [--out <file>]  # portable copy
ak-render canvas export <file.akdesign> --format editable-html [--out <file.html>]  # private offline editor
ak-render canvas export <file.akdesign> --format <svg|png|jpeg|pdf|html> [--frame <id|name>] [--out <file>]  # one frame
ak-render canvas import <package.zip|design.yaml|design.json> [--out <file.akdesign>]
ak-render canvas grant <file.akdesign> --ids <layer,...>              # let an agent edit these layers
ak-render canvas inspect|preview|apply|audit <file.akdesign>         # scoped edits (docs/canvas-agent.md)

ak-render <command> --help
ak-render --version
```

Every command accepts `--json` and never prompts.

For the production Cloud service, see [Cloud documents and decks](docs/cloud-docs-editing.md),
[shared Canvas designs](docs/canvas-cloud.md), [live previews](docs/live-preview.md)
and [versioned reports](docs/publish-destinations.md). Use the source build
for `canvas cloud` and [interactive prototypes](docs/canvas-prototype.md).

## Fixtures and snapshots

`fixtures/pages/` holds the representative corpus the compiler is built
against: plan, explain, recap, diff, dashboard, media, interactive and theme
showcase pages, one page per widget family, layout, data and theme feature,
and six composition pages (a dashboard, a benchmark report, a research report,
a product case study, a data explorer and an incident report). `fixtures/snapshots/` holds one committed artifact per built-in
preset. See [fixtures/README.md](./fixtures/README.md) and
[docs/themes.md](./docs/themes.md). Fixtures are the specification: a new
capability is not done until a fixture exercises it.

Slide decks have their own release matrix: see
[deck support](./docs/deck-support.md) for what is checked and what still needs a
person.

## Repository layout

| Path | Contents |
| --- | --- |
| `src/` | Library and CLI source |
| `tests/unit/` | Vitest unit and contract tests |
| `tests/browser/` | Playwright browser tests, including the zero-network audit |
| `fixtures/` | Representative Page Spec corpus and committed cross-preset snapshots |
| `benchmarks/` | Reproducible measurement harnesses |
| `docs/adr/` | Architecture decision records |
| `docs/artifacts/` | Captured measurements and evidence |
| `skills/`, `.claude-plugin/`, `.agents/plugins/`, `plugin.json`, `mcp.json` | Agent skill, marketplace and Codex plugin manifests |
| `plugins/ak-render/` | Self-contained Claude plugin folder (see [docs/claude-plugin.md](./docs/claude-plugin.md)) |
| `plugins/ak-render-cursor/`, `.cursor-plugin/` | Remote Cursor and Grok Bot plugin and its marketplace file (see [docs/cursor-plugin.md](./docs/cursor-plugin.md)) |
| `assets/` | Embedded font licences and the plugin icon (`icon.svg` is the source of `logo.png` and `composer-icon.png`) |
| `site/` | Landing page spec, build script output and Cloudflare config |
| `src/mcp/` | MCP protocol, shared tool contracts, stdio and Streamable HTTP transports |
| `apps/cloud/` | Opt-in Cloudflare renderer: REST routes and the remote MCP endpoint |

## Development

```bash
pnpm install
pnpm verify          # lint, typecheck, font and recipe checks, unit tests, build
pnpm test:browser    # Playwright, after: pnpm exec playwright install chromium
pnpm test:package    # pack, install into a temp project, exercise API and bin
pnpm bench:baseline  # re-run the legacy presentation-context measurement
pnpm bench:spec      # spec compression for the composition fixtures
pnpm bench:agent --model <id> --visual  # live-model A/B; skips without a model API key
pnpm build && pnpm bench:render --agentkit ../agentkit --repeat 9  # committed render artifact
pnpm site:build      # compile the landing page and gallery into site/dist
pnpm site:deploy     # build, then deploy site/dist with wrangler (CI does this on every push to main: .github/workflows/site-deploy.yml)
node scripts/generate-site-images.mjs  # after pnpm build: redraw site icons and social card
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the determinism, trust, and testing
rules that changes are reviewed against, and
[docs/release-policy.md](./docs/release-policy.md) for versioning.

## Security

Spec input is untrusted. Report vulnerabilities privately through GitHub's
security advisory flow; see [SECURITY.md](./SECURITY.md) for the threat model and
the invariants the compiler must hold.

## License

MIT — see [LICENSE](./LICENSE).
