---
name: ak-render
description: Show a plan, report, recap, diff review, dashboard, explainer, or comparison as one polished offline HTML page. Write a short YAML Page Spec and compile it with the ak-render CLI (npm package @bestagentkits/render) instead of hand-writing HTML, CSS, or JavaScript. Use when the user asks for an HTML report, a visual or shareable page, a status update, a code-review summary, a KPI dashboard, a timeline, a checklist, a risk review, or a slide deck, or when a long result reads better as a page than as terminal text.
---

# AK Render

AK Render compiles a short YAML or JSON **Page Spec** into one deterministic,
self-contained HTML file. The page opens from `file://` and makes no network
request. You describe what the page says. The compiler owns layout, colour,
typography, motion, accessibility, and security.

## Run the CLI

Use `ak-render` if it is on `PATH`. Otherwise prefix every command with
`npx -y @bestagentkits/render`. Node.js 20.11 or later is required. This guide
covers 0.9.0. Check `ak-render --version` before starting. Selective restore,
theme descriptions and the MCP `file` argument need 0.9.0. Presenter view, the
phone remote, deck design commands and video export need at least 0.8.0. Slide
decks, design frames in pages and agent edits of design files need at least
0.7.0.

Everything above [Newer than 0.9.0](#newer-than-090) works with 0.9.0, the
version the plugins pin. Use a command from that section only when
`--version` reports a newer release.

## The loop

1. **Find the blocks.** Search by intent, or list one category. The full
   catalog of block types (108 in 0.9.0) and every action is about 8 kB:

   ```bash
   npx -y @bestagentkits/render search-catalog sortable table
   npx -y @bestagentkits/render catalog --category data
   npx -y @bestagentkits/render catalog
   ```

2. **Describe only the blocks you use.** `--compact` gives one line per prop
   for up to 12 types. Use `--json` on one type for its full contract:

   ```bash
   npx -y @bestagentkits/render describe steps data-table chart --compact
   npx -y @bestagentkits/render describe steps --json
   ```

3. **Write the spec** to a `.yaml` file, or pipe it on stdin with `-`. For a
   common page, start from a recipe and replace every placeholder:

   ```bash
   npx -y @bestagentkits/render recipes
   npx -y @bestagentkits/render recipe incident-report > page.yaml
   ```

4. **Validate and fix.** Exit code 1 means fix and retry:

   ```bash
   npx -y @bestagentkits/render validate page.yaml --json
   cat page.yaml | npx -y @bestagentkits/render validate - --json
   ```

   The result is `{ ok, diagnostics[] }`. Each diagnostic has a stable `code`
   and a JSON `path` to fix, such as `$.blocks[0].titl`. For an unknown prop,
   `details.allowed` lists the valid props. Fix every diagnostic by its path,
   then validate again.

5. **Compile** to an `.html` file. The first argument is the spec path, or
   `-` for stdin. `--theme` overrides the spec's preset:

   ```bash
   npx -y @bestagentkits/render page.yaml --out page.html --json
   npx -y @bestagentkits/render - --out page.html --theme swiss-clean < page.yaml
   ```

   The JSON summary reports `out`, `bytes`, `hash`, `theme`, `features`, and
   `warnings`. Don't read the HTML back into context, because the summary is
   enough.

6. **Open it once.** Before you compile, check whether the `--out` file
   exists. If it does not, open the new page with the platform opener:
   `open page.html` on macOS, `xdg-open page.html` on Linux, or
   `start page.html` on Windows. Then tell the user the path. If it exists,
   don't open it again, because the user probably has it open already and
   every opener call adds one more tab. Tell the user to refresh the page to
   see the update.

7. **Edit the spec, not the HTML.** Change the `.yaml` file and compile
   again. Never edit the emitted page.

## Minimal spec

```yaml
version: 1
meta:
  title: Migration plan
  description: How we move the API to the new gateway.
theme:
  preset: editorial # optional; see `themes`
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

## Pick blocks by intent

Prefer semantic blocks, because they carry the design for you. Confirm each
block with `describe` before you use it.

| Page | Start with |
| --- | --- |
| Plan or roadmap | `hero`, `steps`, `timeline`, `risk-matrix`, `checklist`, `callout` |
| Recap or status | `hero`, `stats`, `timeline`, `checklist`, `list` |
| Diff or code review | `diff-summary`, `code-review`, `file-tree`, `code` |
| Dashboard | `kpi`, `chart`, `data-table`, `filter-bar`, `grid-item`, `main-aside` |
| Benchmark or evidence report | `benchmark-comparison`, `metric-breakdown`, `chart`, `references` |
| Incident or engineering status | `timeline`, `log-viewer`, `test-results`, `api-endpoint`, `kanban`, `roadmap` |
| Product page | `hero`, `pricing`, `feature-matrix`, `testimonial`, `logo-cloud`, `people` |
| Explainer | `hero`, `card-grid`, `tabs`, `accordion`, `code`, `callout` |
| Comparison or decision | `comparison`, `table`, `before-after`, `callout` |

Group blocks with `section`. Tabs, accordion sections, carousel slides, and
bento tiles can hold blocks in `items[i].blocks`. Use `grid`, `split`, and
`stack` only when the semantic blocks can't express the structure.

Put numbers that several blocks show in top-level `datasets` and bind each
block with `dataRef`. Native controls write page `state`, and `visibleWhen`
switches views from it. `percent` takes `87` for "87%".

## Themes

List the presets and set one with `theme.preset` in the spec or `--theme` on
the compile command:

```bash
npx -y @bestagentkits/render themes
npx -y @bestagentkits/render themes blueprint
```

The list gives each preset's mood, best use, fonts and light colours;
`themes <name>` (MCP: `themes` with `name`) gives one in full, with its dark
scheme. The twelve built-in presets in 0.9.0 are `blueprint`, `crimson-press`,
`data-console`, `editorial`, `executive-report`, `newspaper`, `paper-ink`,
`product-studio`, `research-notebook`, `swiss-clean`, `terminal-mono`, and
`warm-signal`, and
`themes` also lists any project or user presets it finds. Use only a name it
lists. Don't try to restyle the page.

## Reference files

Read one only when you need it:

- [themes](references/themes.md): which preset for which page.
- [recipes](references/recipes.md): which starter spec for which job.
- [common mistakes](references/errors.md): diagnostics and their fixes.
- [patch](references/patch.md): iterate without rewriting the spec.
- [charts](references/charts.md): which chart kind, and the data each takes.
- [decks](references/decks.md): slide layouts, objects and delivery.

## Rules

- **The outer shape is fixed.** Root fields are `version`, `meta`, `theme`,
  `policy`, `state`, `datasets`, `assets`, `blocks`; `meta` takes only `title`,
  `description`, `locale`, `slug`; `theme` is an object
  (`theme: { preset: editorial }`); every block names its type with
  `type`, never `name`. Dates and bylines go in blocks, not `meta`.
- **No raw HTML, CSS, or JS.** The spec has no field for them, and keys such
  as `rawHTML`, `iframe`, `srcdoc`, or `script` are rejected. Don't look for
  an escape hatch, and don't post-process the emitted file. Links accept
  `https`, `http`, `mailto`, and relative paths, and `javascript:` is rejected.
- **Backticks are the only inline markup.** In prose text (a `text`, a step
  or list item's `text`, a `description`, a `caption`), a pair of backticks
  renders as inline code, so write `` `ak-render validate` `` for a command,
  path or URL. Titles, table cells, `meta.title`, `code` blocks, and
  `terminal` lines stay literal.
- **Links and emphasis in prose.** Only a prose prop, a `text` prop whose
  `describe --json` description is not "Emitted verbatim" (a text block's
  `text`, a `caption`, a `list` item's `text`), also takes a list of spans,
  each `{text, marks?, href?}` with marks `strong`, `em`, `code`:
  `text: [{text: "Read the "}, {text: "guide", href: "#guide", marks: [strong]}]`.
  Span text is literal; a plain string renders as before. Verbatim text
  (`code`, a `checklist` item) takes only a string.
- **Declared media size.** `image` and `video` take optional `width` and
  `height` (whole pixels, 1 to 16384), set together. The page then reserves
  the box before the file loads, so nothing below it jumps. Give them only
  when the real size is known; one without the other fails validation at its
  path.
- **A deck is not a page spec.** A `kind: deck` file has slides instead of
  blocks; see [Slide decks](#slide-decks).
- **Never invent data.** Every number, date, name, path, and finding must come
  from the conversation, the repository, or tool output. If a value is
  unknown, leave the block out or ask. Don't fill it with a plausible guess.
- **Keep the page offline.** `policy.network` defaults to `deny`, so a remote
  image or video renders as a labelled fallback, and a remote video `poster`
  fails validation. Opt in only when the user asks for remote media:

  ```yaml
  policy:
    network:
      allow:
        - images
  ```

## Slide decks

For a talk, `compose` with `intent: deck-outline` and
`content: {reportFile, durationMinutes}` (MCP: `report` as text) drafts a deck
(`kind: deck`) with timings, speaker notes and sources. Read
`describe deck-outline` and `describe deck` first, and the warning that counts
what was left out. Edit by id with `patch` or `document`
(`/slides/@<slide>/objects/@<object>`).

To deliver it, `ak-render validate talk.yaml --strict` also fails on text
likely to be cut, `ak-render talk.yaml --out talk.html` compiles the player and
`ak-render export talk.yaml --format pptx --out talk.pptx` writes PowerPoint.
Content that would be cut off is refused unless `--allow-overflow`. `audit-ui`
gives a static review. MCP `validate`, `audit-ui` and `render` take a deck;
`--strict` and PowerPoint export are command line only.

`ak-render export talk.yaml --format pdf --out talk.pdf` (or `png`) writes one
page or picture per visible slide with a local browser. `ak-render talk.yaml
--editable --out edit.html` writes an offline editor for a person to change the
deck in a browser, including object placement and motion. Keep this copy
private. PowerPoint and Keynote desktop playback remain unverified.

Use `ak-render talk.yaml --presenter --out speaker.html` for private notes and
rehearsal. Share only the audience copy. For a phone remote on a private LAN,
read `ak-render present --help` and the
[HTTPS setup](https://github.com/bestagentkits/ak-render/blob/main/docs/deck-phone.md).
Only start it on request. Pair by QR code and confirm both screens match.

For video, check the local browser and ffmpeg with `ak-render export doctor`.
Run `ak-render export talk.yaml --format mp4 --out talk.mp4` or use `webm`.
Give every slide narration, a `duration` or a time from `--rehearsal`.
Cue each narrated click. On silent slides clicks are evenly spaced. Include
the companion WebVTT file when sharing captions, or use `--captions burned-in`.

Use `ak-render docs studio [folder]` for local decks. Cloud documents are
experimental and need a server that enables them. Upload a deck only with
permission using `ak-render docs cloud push talk.yaml`. Open `ak-render docs cloud studio`
locally for review and revisions. If the remote revision changed, keep the
draft and ask the user which version to use.

For a brand, `ak-render design brand talk.yaml kit.yaml --out branded.yaml`
imports a kit its owner approved; never set `approved` yourself. `design variants`
writes three looks of the same facts and `design repair` makes at most two passes;
report what it leaves unresolved.

## Design files

To change an `.akdesign` file, read it in pieces with `ak-render canvas inspect`
and `canvas query`, `canvas preview` the change at a revision, and `canvas apply`
it only after the person agrees. A person limits what you may change with
`canvas grant`; don't grant it to yourself. To show a design frame in a page or
deck, pin it with `ak-render canvas frame embed`. See
[design files for agents](https://github.com/bestagentkits/ak-render/blob/main/docs/canvas-agent.md)
and [frames in pages](https://github.com/bestagentkits/ak-render/blob/main/docs/canvas-bridge.md).

## MCP alternative

`npx -y @bestagentkits/render mcp` serves the same loop over stdio as the tools
`catalog` (optional `category`), `search-catalog` (`query`), `describe`
(`type`, or `types` with optional `compact`), `recipes`, `recipe` (`name`),
`validate` (`spec`), `render` (`spec`, `out`, optional `theme`), and `themes`.
`spec` may be YAML or JSON text, or the parsed object. `render` and `validate`
also take `file`, a spec file under the working directory, in place of `spec`,
so after a `patch` you don't send the spec again. `render` writes the file to
`out` and returns only the summary. When these tools are available, use them
instead of the shell commands.

```json
{
  "mcpServers": {
    "ak-render": { "command": "npx", "args": ["-y", "@bestagentkits/render", "mcp"] }
  }
}
```

## More tools

These go beyond the core loop above. Reach for one when it saves a round trip.

- **Compose a known page kind in one call.** List the intents with
  `compose intents --json` (`investment-report`, or `news-digest` for a
  newspaper-style digest), write only the
  typed content, and keep the emitted spec for later edits. See
  [compose](https://github.com/bestagentkits/ak-render/blob/main/docs/compose.md).

  ```bash
  npx -y @bestagentkits/render compose input.yaml --out page.html --spec-out page.yaml
  ```

- **Suggested fixes.** `validate --suggest` adds `fixes` (JSON Patches marked
  `safe` or `ambiguous`), and `repair page.yaml --out page.yaml` applies only
  the safe ones; pick ambiguous ones yourself.
- **Patch instead of rewrite.** Send RFC 6902 ops; `/blocks/@<id>` addresses
  the block with that `id` at any depth, so give blocks you will edit an `id`.
  The file keeps its comments, the reply is a hash and the changes, never the
  spec, and a patch that raises the error count is not written (check
  `written`; exit 1 still means errors remain). Pass the previous reply's
  `hash` as `--base-hash` so a stale edit is refused, then compile again:

  ```bash
  npx -y @bestagentkits/render patch page.yaml '[{"op":"replace","path":"/blocks/@revenue/title","value":"Revenue, FY26"}]' --json
  ```

- **Plan review blocks.** For a plan the user must approve, put each open
  question in a `decision` and mark the option you would pick `recommended`.
  End the page with one `feedback` block: the user comments on any text,
  answers the decisions, and copies it all back to you as one prompt. Act on
  that prompt before you build.
- **Derived numbers.** Derive ratios, deltas, percent changes and totals with
  `transform.derive` and `transform.rollup` (data-table footer only) instead of
  computing them by hand, and give a `kpi` item a `cite` (omit `value`) so its
  number comes from the same dataset.
- **Bold and spans in titles.** `**key phrase**` renders as bold in prose; use
  it sparingly. Block titles, table cells and comparison items render backtick
  and bold spans.
- **More presets.** `crimson-press` and `newspaper` join the built-in themes.
- **Named motion.** A block may opt into one recipe, such as
  `motion: reveal-soft` on a card, `stagger` on steps, or `tabs-slide` on tabs;
  `describe --compact` lists a type's recipes under `motion:`,
  `motions search <intent>` ranks them, and `fade-swap` fits any block with
  `visibleWhen`. `motion audit page.yaml` flags nested, excessive or
  never-playing motion, and `motion studio page.yaml` lets a person tune it
  locally and accept a diff. Leave `motion` out unless motion helps the reader.
- **Visual audit.** Before handing a page to someone, run
  `audit-ui page.yaml --json` (add `--preset publication` when a browser is
  available, and `--rubric editorial` for a news or report page) and fix each
  finding at its `path` with the `fix` it gives.
- **Publish in one call.** `publish input.yaml --out page.html --json`
  composes or validates, applies only safe repairs, compiles, runs the quick
  audit, writes and reads back, and prints a receipt (`status`, `phase`,
  hashes, typed `failure`). Trust the receipt, not a valid spec, before you say
  the page is done.
- **More MCP tools.** `search-icons` (`query`), `describe-icon`, `icon-packs`,
  `motions` (optional `query`, or `id` with `compact`), `repair` (`spec`),
  `patch` (`ops` with `file` or `spec`, optional `baseHash`, and `stableIds: true` for any insert, move, copy or delete), `audit-motion`
  (`spec` or `html`), `audit-ui` (`spec` or `html`, optional `preset`),
  `compose` (`intent`, `content`, optional `theme`, `out`, `dryRun`,
  `returnSpec`; get the content schema first with `describe` and `intent`),
  and `suggest` on `validate`.

- **Live preview (MCP).** When the user wants to watch the page while you
  build it, start the server with `mcp --live`. It adds one `live` tool: call
  it with `action: "start"` and give the user the `previewUrl` at once, then
  send each block as `action: "update"` (`ops`, the `baseRevision` from the
  last reply, a fresh `idempotencyKey`; give blocks ids), and end with
  `action: "finish"` and `out`. `live: false` or `motion: false` opts out.
  Without `--live` nothing changes and nothing listens. See
  [live preview](https://github.com/bestagentkits/ak-render/blob/main/docs/live-preview.md).
- **Saved documents.** For a report a person also edits, use
  `ak-render document` (`outline`, `read --block <ids>`, `patch --base <revision>`)
  instead of rewriting the spec. To bring back only some blocks of an older
  revision and keep every other edit, use `document restore <id> --revision <n>
  --base <head> --block <ids> --confirm` (MCP: `restore` with `blocks`). On `DOC_CONFLICT`, make the call it names and
  reapply only your change. Pass `--confirm` (restore, undo, overwrite, HTML
  copy) only after the person agrees; a refusal's `next` never carries it. On
  `DOC_FILE_INVALID` or `DOC_FILE_MISSING`, the file was edited or removed
  outside: tell the person, restore only with their yes, and export an older
  revision only if they choose it. The MCP `document` tool needs
  `AK_RENDER_DOCUMENTS_DIR`.

## Newer than 0.9.0

- **More MCP `file`, and `export`.** On a local server `repair` (fixes the file
  in place, keeping comments and layout; a file it cannot edit in place is
  left unwritten with a warning), `audit-ui`, `audit-motion` and `publish` take `file` too. `export`
  writes a spec or deck to PNG, PDF or (deck) PPTX with a local browser, and
  `show: true` returns the PNG so you can look at the page.
- **Fixes for common guesses.** `validate` with `suggest` and `repair` rename
  names such as `time` to `when` or `description` to `text` when only one fits,
  quote a number where text is wanted and read a lone string as `{text}`.
- **Page language.** Set `meta.locale` to the language of the text. For `vi` the
  compiler also writes its own labels in Vietnamese, and `compose` takes
  `content.locale` (`news-digest`, `investment-report`) to set both. `validate`,
  `repair` and `compose` warn when the text reads as Vietnamese and the language
  says otherwise: fix the language rather than ignoring the warning.
- **Links inside a page.** `#<section id>` reaches the section with that `id`.
  `audit-ui` reports `ui/broken-anchor` for a link with no target, which a strict
  `publish` refuses. Only a section (and a reference entry, as `#ref-<id>`) can be
  a target: wrap the block in a `section` with that `id`, or drop the link.
