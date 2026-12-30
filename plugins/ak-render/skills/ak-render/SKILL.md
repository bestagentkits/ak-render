---
name: ak-render
description: Build a polished offline HTML report, dashboard or architecture review page with AK Render. Write a short YAML Page Spec, validate it, and compile it to one self-contained HTML file instead of hand-writing HTML, CSS or JavaScript. Use when the user asks for an HTML report, a status or incident report, a KPI dashboard, an architecture or design review page, a slide deck, or a shareable page that presents results already in the conversation. Also export an existing slide deck as video. Requires Node.js 20.11+ on the machine running Claude.
---

# AK Render

AK Render compiles a YAML or JSON **Page Spec** into one deterministic,
self-contained HTML file. The page opens from `file://` and makes no network
request. You describe what the page says; the compiler owns layout, colour,
typography, accessibility and security.

This plugin pins `@bestagentkits/render@0.9.0`. Everything below works with
that version; don't use commands that it does not list in `--help`.

## Tools

When the `ak-render` MCP tools are available (`catalog`, `search-catalog`,
`describe`, `recipes`, `recipe`, `validate`, `render`, `themes`), use them.
`spec` may be YAML or JSON text; `render` and `validate` also take `file`, a
spec file under the working directory, in place of `spec`. `render` writes the
HTML to `out` and returns only a summary.

For commands outside these tools, use the CLI with the same pinned version.
Check it before starting.

```bash
npx -y @bestagentkits/render@0.9.0 --version
```

If `npx` is missing or Node is older than 20.11, stop and tell the user to
install Node.js 20.11 or later. Don't fall back to hand-written HTML.

## The loop: brief → spec → validate → render → inspect

1. **Pick a starting point.** For a report, dashboard or architecture review,
   start from a recipe or from a bundled example and replace its content:

   | Brief | Recipe | Bundled example |
   | --- | --- | --- |
   | Report, recap, postmortem | `research-report`, `incident-report`, `release-recap` | `examples/report.yaml` |
   | KPI or service dashboard | `dashboard` | `examples/dashboard.yaml` |
   | Architecture or design review | `architecture-review`, `decision-memo` | `examples/architecture.yaml` |

   ```bash
   npx -y @bestagentkits/render@0.9.0 recipes
   npx -y @bestagentkits/render@0.9.0 recipe dashboard > page.yaml
   ```

   The examples sit in the `examples/` folder next to this file. Their numbers
   are fictional sample data, so replace every value.

2. **Find and describe only the blocks you need.**

   ```bash
   npx -y @bestagentkits/render@0.9.0 search-catalog sortable table
   npx -y @bestagentkits/render@0.9.0 describe kpi chart data-table --compact
   ```

3. **Write the spec** to a `.yaml` file. Every number, date, name and finding
   must come from the conversation, the repository or tool output. If a value
   is unknown, leave the block out or ask; never fill it with a guess.

4. **Validate and fix.** Exit code 1 means fix and retry:

   ```bash
   npx -y @bestagentkits/render@0.9.0 validate page.yaml --json
   ```

   The result is `{ ok, diagnostics[] }`. Each diagnostic has a stable `code`
   and a JSON `path` such as `$.blocks[0].titl`; for an unknown prop,
   `details.allowed` lists the valid ones. Fix each diagnostic at its path and
   validate again until `ok` is `true`.

5. **Render** to an `.html` file:

   ```bash
   npx -y @bestagentkits/render@0.9.0 page.yaml --out page.html --json
   ```

   Exit code 1 means the spec is invalid and nothing was written; exit code 2
   means a file could not be read or written. Report the message to the user.

6. **Inspect the result.** Read the JSON summary, not the HTML: confirm `out`
   is the path you asked for, `title` is right and `warnings` is empty (fix the
   spec for each warning and render again). Don't read the HTML back into
   context. Give the user the file path, and open it once with `open` (macOS),
   `xdg-open` (Linux) or `start` (Windows) only if the file did not exist
   before this render; otherwise ask them to refresh.

## Documents and design files

Use these only when the user wants a document they keep editing, or a design
file. Prefix each command with `npx -y @bestagentkits/render@0.9.0`, and run
`document --help`, `docs --help`, `docs cloud --help` or `canvas --help` for the
full arguments.

- **Edit a saved report** (`document`): `document create page.yaml`, then
  `document outline <id>` and `document read <id> --block <ids>`. Send block
  edits against the revision you read, with the edit command and `--base` that
  `document --help` lists. On `DOC_CONFLICT`, make
  the call it names and reapply only your change. Pass `--confirm` (restore,
  undo, overwrite, HTML copy) only after the user agrees. `document restore`
  takes `--block <ids>` to bring back only those blocks.
- **A folder of documents** (`docs`): `docs list`, `docs create <path.yaml>`,
  `docs history <path>`, `docs export <path> --out <file.html>`, and
  `docs studio [folder]` for the user to edit in a browser.
- **Design files** (`canvas`): `canvas studio <file.akdesign>` edits in a
  browser, `canvas import` and `canvas export` move a design or write one frame
  as SVG, PNG, JPEG, PDF or offline HTML. To change a design yourself, use
  `canvas inspect`, then `canvas preview` at a revision, and `canvas apply` only
  after the user agrees; only the user runs `canvas grant`. `canvas frame embed`
  pins a design frame into a page.
- **Cloud documents** (`docs cloud`): hosted documents are experimental. Use
  this only when the user has set `AK_RENDER_CLOUD_URL` and a token for a
  server that enables them. `push` uploads the spec, so ask first.

`docs studio`, `docs cloud studio` and `canvas studio` keep a local server
running until stopped; start one only when the user asks to edit.

## Slide decks

Use this when the user asks for a talk or slides. A deck (`kind: deck`) is not a
Page Spec. Draft one from a report with
`compose <input.yaml> --spec-out deck.yaml`, where the input has
`intent: deck-outline` and `content: {reportFile, durationMinutes}`; read
`describe deck-outline` and `describe deck` first. Then, with the same pinned
prefix:

```bash
npx -y @bestagentkits/render@0.9.0 validate deck.yaml --strict --json
npx -y @bestagentkits/render@0.9.0 audit-ui deck.yaml --json
npx -y @bestagentkits/render@0.9.0 deck.yaml --out deck.html
npx -y @bestagentkits/render@0.9.0 export deck.yaml --format pptx --out deck.pptx
```

`export` also takes `--format pdf` or `png` with a local browser, and `deck.yaml
--editable --out edit.html` writes an offline editor. PowerPoint output has not
been verified in PowerPoint or Keynote; say so when you hand one over.

Use the offline editor for placement and motion. Keep editable and presenter
copies private. Share the published `deck.html` with the audience.

- **Design.** Import only an approved brand kit. Never give approval yourself.
  Try `design variants branded.yaml --out looks` for three alternatives. Use
  `design repair` on a copy and report unresolved findings after its two-pass
  limit.
- **Present.** Use `--presenter` for notes, the clock and rehearsal. Only start
  a phone remote when requested on a trusted private LAN. The `present`
  command needs a private IPv4 address, matching TLS certificate and key. The
  presenter scans a one-use QR code and confirms the digits on both screens.
- **Edit together.** Open the local Studio for a folder of decks. On a server
  that enables cloud documents, `docs cloud push deck.yaml` uploads a chosen deck and
  `docs cloud studio` opens the local editor with review and history. Ask
  before uploading. Keep the draft and ask which revision to use on conflict.
- **Video.** Use a local browser and ffmpeg for MP4 or WebM. Give each slide
  narration, a duration or a time from `--rehearsal`. Narrated slides need a
  cue for every click. Clicks on silent slides are evenly spaced. Share the
  VTT captions alongside the recording or use `--captions burned-in`.

Run only the requested commands, substituting the user's file paths.

```bash
npx -y @bestagentkits/render@0.9.0 design brand deck.yaml kit.yaml --out branded.yaml
npx -y @bestagentkits/render@0.9.0 design repair deck.yaml --out fixed.yaml --json
npx -y @bestagentkits/render@0.9.0 deck.yaml --presenter --out speaker.html
npx -y @bestagentkits/render@0.9.0 present --help
npx -y @bestagentkits/render@0.9.0 docs studio ./decks
npx -y @bestagentkits/render@0.9.0 export doctor
npx -y @bestagentkits/render@0.9.0 export deck.yaml --format mp4 --out deck.mp4
```

## Rules

- **No raw HTML, CSS or JS.** The spec has no field for them; keys such as
  `rawHTML`, `iframe`, `srcdoc` or `script` are rejected. Don't post-process
  the emitted file. Links accept `https`, `http`, `mailto` and relative paths.
- **Keep the page offline.** `policy.network` defaults to `deny`; only opt in
  when the user asks for remote media.
- **Choose a theme by name.** List them with `themes`, which says what each one
  is for (`themes <name>` gives one in full), and set `theme.preset`; don't
  restyle the page.
- **Use supplied media.** Video export records the slides and supplied audio.
  Use only assets the user can distribute.

## Minimal spec

```yaml
version: 1
meta:
  title: Migration plan
  description: How we move the API to the new gateway.
blocks:
  - type: hero
    eyebrow: Plan
    title: Migration plan
    description: Move the public API to the new gateway without downtime.
  - type: steps
    items:
      - title: Mirror traffic
        text: Send a copy of production requests to the new gateway.
      - title: Switch reads
        text: Route read endpoints once error rates match.
```
