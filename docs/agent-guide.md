# Writing a Page Spec as an agent

AK Render turns a short YAML or JSON **Page Spec** into one self-contained HTML
file. You describe what the page says; the compiler owns layout, colour,
typography, motion, accessibility and security. Do not write HTML or CSS, and
do not try to position or style blocks: there is no field for it.

## The loop

**Shortcut for known page kinds.** When the page is one `compose` knows (see
`ak-render compose intents`), fill its typed content slots and run
`ak-render compose input.yaml --out page.html --spec-out page.yaml`. One call
replaces the whole loop; diagnostics point into your input
(`content.scenarios.items[1].values`), and `page.yaml` is an ordinary spec you
can keep editing with the loop below. See [compose](./compose.md).

**Publish in one call.** When the page should end up stored rather than
printed, `publish` runs the whole loop as one bounded call and returns a
receipt instead of HTML:

```sh
ak-render publish report.input.yaml --out report.html --spec-out report.spec.yaml --json
```

The input is a compose input (`intent`, `content`) or an existing spec. It
composes or validates, applies only safe repairs, compiles exactly as `render`
would, runs the quick audit, writes the file and reads it back. The receipt
says `status` (`saved-private`, `published` for a remote share, or `failed`),
the `phase` reached, `specHash`, `artifactHash` (SHA-256 of the bytes it read
back), the `out` file or remote `artifactUrl` and `expiresAt`, an
`auditSummary`, `repairs` and capped `diagnostics`. It never reports success
unless the readback matched. See [publish](#publish-one-call-to-a-verified-page)
for the options and the failure codes.

1. **Find the blocks.** `ak-render search-catalog <intent words>` ranks block
   types for what the page needs, for example `search-catalog sortable table`
   or `search-catalog pricing`. Vietnamese works too, with or without
   diacritics (`search-catalog biểu đồ`, `search-catalog bang gia`).
   `ak-render catalog --category <c>` lists one
   category; `ak-render catalog` lists every block and action (about 8 kB).
   A chart kind (`funnel`, `donut`, `heatmap`) finds `chart`, and words such as
   `slides` point to `describe deck`.
2. **Describe only what you use.** `ak-render describe <type...> --compact`
   returns one line per prop for up to 12 types at once. Use
   `ak-render describe <type> --json` for a block whose full contract you need:
   defaults, bounds, descriptions and accessibility notes.
3. **Start from a recipe when one fits.** `ak-render recipes` lists starter
   specs for common pages (dashboard, benchmark report, incident report,
   decision memo and more), and `ak-render recipe <name>` prints one as YAML.
   Replace every placeholder with real content; keep only blocks you can fill.
4. **Validate.** `ak-render validate page.yaml --json` returns
   `{ ok, diagnostics[] }`. Each diagnostic has a stable `code` and the JSON
   `path` to fix (for example `$.blocks[0].titl`); an unknown prop lists the
   allowed ones in `details.allowed`, and an unknown block type names up to
   three near types in `details.closest` (`catalog` and `search-catalog` list
   the rest). A wrong outer shape (`meta` or `theme` as a string, `name`
   instead of `type`, an unknown root field) is named with the shape to write;
   see [shape mistakes](#shape-mistakes-the-diagnostics-name). Exit code 1
   means "fix and retry".
   Add `--suggest` to get `fixes` on each diagnostic it can fix: RFC 6902
   patches whose first operation is a `test` of the current value, with a
   `rule` id and a `classification`. `safe` fixes keep the author's meaning
   (a single item or block where a list is required, an enum value that
   differs only in letter case); `ambiguous` ones are guesses (a near block,
   action or property name, or wrapping text such as `a, b` that may mean
   several items) for you to choose. Apply one fix per diagnostic, then
   validate again. `ak-render repair page.yaml --out page.yaml` applies only
   the safe fixes, revalidates and logs each change; it keeps YAML comments
   when it can replay the edit in place (otherwise it re-emits the spec; the
   MCP `repair` with `file` leaves the file unwritten instead, as does any
   repair that would round a very large integer), and it never deletes a
   field, changes data or picks between guesses.
   Common wrong names are safe renames when exactly one target fits (`time` or
   `date` to `when`, `description` or `body` to `text`, `checked` to `done`,
   `children` to `blocks`), a number where text is wanted is quoted as written,
   and a lone string in an object list becomes `{ text: … }`.
   Icons are named by meaning (`icon: gauge`); find names with
   `ak-render icons search <words>` and see [icons.md](./icons.md).
5. **Compile.** `ak-render page.yaml --out page.html --json` writes the file and
   prints a summary (bytes, hash, features, warnings).
6. **Check the page (optional).** `ak-render audit-ui page.yaml --json` lists
   visual problems in the compiled page, each with the block's `path` and a
   `fix`; add `--preset publication` when a Chromium is available for the
   real-browser pass. See [audit-ui.md](./audit-ui.md). To gate on one
   verdict instead of reading findings, add `--qgp publication` (or
   `--qgp motion-state` to also open tabs, dialogs and motion states) and read
   `qgp.decision.verdict`: `inconclusive` means a check or state did not run,
   never a pass. See [qgp.md](./qgp.md).

Pass `-` instead of a path to read the spec from standard input, so no temporary
file is needed:

```bash
ak-render - --out page.html < spec.yaml
cat spec.yaml | ak-render validate - --json
```

Every command accepts `--json` and never prompts.

## Edit an existing page

Change a page with a small patch instead of rewriting or resending its spec.
`ak-render patch` applies an [RFC 6902](https://www.rfc-editor.org/rfc/rfc6902)
JSON Patch to the spec file in place and prints a hash and the applied changes,
never the spec:

```bash
ak-render patch page.yaml '[{"op":"replace","path":"/blocks/@revenue/title","value":"Revenue, FY26"}]' --json
ak-render patch page.yaml ops.json --base-hash s-0h3k2...   # ops from a file, or - for stdin
```

Windows PowerShell 5.1 (and PowerShell before 7.3) drops the double quotes
inside inline JSON on its way to a program. There, put the operations in a file
and pass its name.

- **Address blocks by id.** A path that starts `/blocks/@<id>` resolves to the
  block whose `id` field is `<id>`, at any depth (sections, columns, tab
  panels), so a nested edit needs no array indexes. Give a block an `id` to
  make it addressable; compiler-derived ids are not, because they change when
  the page changes. An unknown id is refused and lists the ids that exist
  (`details.known`); a duplicate id lists the blocks that share it
  (`details.matches`). Plain pointers such as `/meta/title` and
  `/blocks/2` work as RFC 6902 specifies.
- **Optimistic concurrency.** Every reply carries `hash`, the spec's content
  hash (formatting and comments do not change it). Pass it back as
  `--base-hash` (MCP `baseHash`): if the spec changed since, nothing is applied
  and the diagnostic `SPEC_PATCH_CONFLICT` carries the current hash. `patch
  page.yaml '[]'` reads the hash without changing anything.
- **All or nothing.** Operations run in order on a copy. One failing
  operation (missing target, failed `test`, unknown id) applies none and
  reports `SPEC_PATCH_ERROR` at `ops[i].path`, `ops[i].from` or `ops[i].value`.
  A patch may not grow the spec past 4 MiB of JSON.
- **Canonical file kept.** YAML comments, key order and untouched blocks stay as
  written; JSON keeps its indentation, and CRLF line endings stay CRLF. The
  file is replaced atomically and the patch is refused if the file changed
  during the write. Only a file that reads as a Page Spec (`version` and a
  `blocks` list) is edited. A patch that raises the error count is not written
  (`written: false`); one that lowers it on an already broken spec is. The exit
  code is 0 only when the patched spec has no errors, so a written partial fix
  still exits 1: read `written`. `--dry-run` reports without writing.

The patched spec is validated like any other, so the reply's `diagnostics`
list what to fix next. Over MCP, `patch` takes `ops`, optional `baseHash` and `stableIds`, and
either `file` (local server: a spec file under its working directory, edited
in place, no spec in the reply) or `spec`
(the reply carries the patched spec, as text when you sent text). The
library exports `patch(spec, ops, { baseHash })`, `patchSpecText(text, ops)`
and `specHash(spec)`. A fix from `validate --suggest` is itself a patch, so an
ambiguous fix you choose applies with `ak-render patch page.yaml '<its patch>'`.

An editor that inserts, moves, copies or deletes blocks uses three library
helpers beside `patch` so blocks keep their identity:

- `materializeIds(spec, pointers?, { baseHash })` writes each addressed block's
  compiler-derived id into the spec as its `id` (every block when `pointers` is
  omitted). The compiled page does not change, and the block keeps that id
  when blocks before it are inserted or deleted, or when it moves to another
  slot. It refuses a stale `baseHash` with `SPEC_PATCH_CONFLICT`, like `patch`.
- `copyWithFreshIds(spec, block)` returns a copy of a block whose explicit ids
  are renamed (`<id>-copy`, `<id>-copy-2`, ...) and whose action `target`s that
  pointed inside the copy follow it, ready for an `add` operation. When the
  block comes from `spec`, a block of the copy that a target inside the copy
  names by its derived id also gets a fresh id, so the copy drives the copy.
- `brokenReferences(spec)` lists every action `target` that names no block,
  at the target's path, after a delete or a rename.

The CLI and MCP `patch` run all three with `--stable-ids` (MCP and library
`stableIds: true`): the patch first adds each block's derived id as leading
`add` operations (YAML comments stay), a `copy` of a block gives the copy fresh
ids, and a target the patch leaves naming no block is an error. Use it for any
insert, move, copy or delete, so `/blocks/@<derived-id>` keeps naming the same
block afterwards.

Documents (`src/document/`) build on these: a document is a spec with a stable
id and a revision history behind a `DocumentStore` (`load`, `save` at a
`baseRevision`, `revisions`); see [document model](document-model.md).

## Minimal spec

```yaml
version: 1
meta:
  title: Migration plan
  description: How we move the API to the new gateway.
theme:
  preset: editorial # optional; see `ak-render themes`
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

Check every block's real props with `describe` before relying on this shape.

### Minimal editorial report

A news digest or daily report: one masthead, one lead story, a short rail.
It validates with no warnings and renders the same with `share: true` on the
hosted server.

```yaml
version: 1
meta:
  title: AI Social Radar
  description: The morning digest of what AI builders shipped and said.
theme:
  preset: crimson-press
blocks:
  - type: publication-header
    name: AI Social Radar
    date: '2026-12-04'
    issue: Morning edition
  - type: editorial-layout
    lead:
      - type: story
        prominence: lead
        category: Models
        title: Open weights close the gap on reasoning benchmarks
        summary: Two releases this week match last quarter's closed leaders.
    aside:
      - type: digest-list
        title: Also today
        items:
          - { title: Agent SDK 2.0 ships, text: Typed tools and resumable runs. }
```

### Shape mistakes the diagnostics name

| You wrote | Diagnostic | Write instead |
| --- | --- | --- |
| `meta: { date: …, author: … }` | `$.meta.date: unknown meta field "date" (meta fields: title, description, locale, slug; …)` | keep `meta` to those four; put dates and bylines in a block (`publication-header`, `story`) |
| `meta: "AI Social Radar"` | `$.meta: expected a meta object: meta: { title: "AI Social Radar" }` | `meta: { title: … }` (a safe fix up to the 200-character title limit; a longer string gets a cut-to-limit fix that `repair` leaves to you) |
| `title:` at the root, no `meta` | `$.meta: "meta" is required: …; move "title" into it` | `meta: { title: … }` |
| `theme: crimson-press` | `$.theme: expected a theme object: theme: { preset: "crimson-press" }` | `theme: { preset: crimson-press }` (a safe fix) |
| `- name: hero` | `$.blocks[0].name: use "type", not "name": type: "hero"` | `- type: hero` (a safe fix when the value is a block type; otherwise the closest types are listed) |
| any other root key | a warning: `unknown root field "x"; closest: … (root fields: version, meta, theme, policy, state, datasets, assets, blocks); ignored` | move or drop it |

Every shape mistake is reported in one pass: a wrong `meta` does not hide a
wrong `theme` or a `name: hero`, so one `repair` applies all three safe fixes.
A spec without `version` keeps its `meta`, `theme` and other root keys, so a
root `title` there is warned about too; the `meta` fields it does not set,
`title` included, keep their defaults. Messages quote at most 40 characters of
what you wrote.

`publication-header` is the one block whose masthead text is called `name`;
everywhere else `name` is never the block's type.

## Publish: one call to a verified page

`publish` connects the existing steps and adds no new compiler behaviour:
`render(spec)` is unchanged and the stored bytes are exactly what it emits.

| Option | Values | Meaning |
| --- | --- | --- |
| `quality` | `draft`, `standard` (default), `strict` | `draft` skips the audit; `standard` refuses on a quick-audit error; `strict` never repairs and also refuses on an audit warning. |
| `visibility` | `private` (default), `share`, `public` | `share` is a public link that lives for 30 days, so it exists only on the remote server. Locally it fails with `SHARE_UNAVAILABLE`; it is never downgraded to a private page. `public` exists only with a destination whose policy allows it (see below). |
| `destination` + `path` (`--destination <dir> --path <path>`) | a configured destination name (remote) or a folder (CLI), and a path such as `ai/2026-10-19` | A durable, versioned report instead of a preview: see [Durable reports](#durable-reports-destinations). |
| `idempotencyKey` | up to 128 printable ASCII characters | The same key and request replays the first receipt (`replayed: true`) without storing again; the same key with different content or options fails with `IDEMPOTENCY_CONFLICT`. A retry after a failed store rewrites the same page, and concurrent first calls under one key store one page. A different request is refused even when the first one's record was never confirmed; if it races the first call, it gets a page and URL of its own, so a receipt's URL always serves the bytes its `artifactHash` names. Locally the key is recorded in `<name>.publish.json` beside the page with the same replay and conflict rules; the record keeps the last key published to that file. A file there that is not such a record fails with `BAD_REQUEST` and nothing is written: choose another `out` or move the file. |
| `retainSpec` (`--spec-out`) | boolean | Keep the final spec (after compose or repair) beside the page: a file locally, `artifact-export` format `spec` remotely. Locally it goes to `<name>.spec.yaml`, which is never written over a different file (the call fails with `BAD_REQUEST` and writes nothing); name the file with `specOut` (`--spec-out`, `.yaml`/`.yml` written as YAML, `.json` as JSON) to replace an older spec on purpose. `specOut` never replaces a file that is not a Page Spec, the page or its `<name>.publish.json` record. |

Bounds: each phase has a time ceiling (compile 15 s, audit 5 s, one store
attempt 10 s, one readback 5 s, the whole call 45 s), storage is tried at most
three times (two by default), and nothing calls a model. Safe repair only
applies fixes `repair` marks safe, and it is refused when it would change
`policy`, so a publish never changes facts, deletes fields, invents citations
or widens what a page may load.

A failed receipt carries `failure` in the same shape as the hosted failure
envelope: `code`, `failure`, `phase`, `retryable`, `remediation` (remotely
also `requestId` and `buildSha`). Codes: `BAD_REQUEST` (wrong input shape or
option), `SPEC_INVALID` and `CONTRACT_MISMATCH` (fix the spec at the reported
paths; ambiguous fixes stay in `diagnostics[].fixes`), `OUTPUT_TOO_LARGE`
(remote budget), `AUDIT_FAILED` (fix the findings or lower the quality),
`STORAGE_UNAVAILABLE`, `VERIFY_FAILED` and `TIMEOUT` (retry once with the same
`idempotencyKey`), `IDEMPOTENCY_CONFLICT` (use a new key), `SHARE_UNAVAILABLE`
(local share request). Remotely, `UNAUTHENTICATED`, `FORBIDDEN`,
`SHARE_SCOPE_MISSING` and the rate-limit classes arrive as a failed receipt at
phase `auth`. With a destination: `DESTINATION_UNAVAILABLE` (unknown
destination, or `public` without one), `DESTINATION_FORBIDDEN` (the policy
refuses `public`, or the path belongs to someone else), `PROMOTION_FAILED`
(the version is stored but the URL still serves the earlier one; retry with
the same key), the local-only `MIRROR_FAILED` (the alias moved, but the served
folder could not be updated; fix the problem in `message`, then run the same
command again), the local-only `STORE_MISMATCH` (the served folder holds files
at the path this store did not write: another store's pages, for example the
default store of another user or environment, or a hand-written page; nothing
was changed: rerun with `--store <dir>` naming the store that wrote them, move
the files named in `message`, or choose another `--destination`/`--path`; with
`details.aliasMoved: true` another store won a race after the alias moved, so
run `destination revoke` for the path with the same `--store` instead of
rerunning) and `NOT_FOUND`
from the `destination` tool. Before sharing a remote link, check that the receipt says
`shared: true`.

### Durable reports: destinations

A preview expires; a report people link to should not. Publish into a
destination instead:

```bash
ak-render publish report.yaml --destination ./reports --path ai/2026-10-19 --visibility public --json
```

Remotely: `publish` with `destination` and `path` (`destination` with
`action: list` names them). Each distinct page becomes an immutable `version`
(the first 16 hex digits of its SHA-256); the same content returns the same
version, new content moves the path's stable `canonicalUrl` atomically. The
receipt adds `canonicalUrl`, `versionUrl`, `version`, `path`, `store`,
`verifiedAt`, `retentionPolicy` and `previousVersion`. Visibility defaults to
`private` on every publish (a private report is stored, never served: its
`canonicalUrl` and `versionUrl` are where it will be served once made public,
and do not open until then; the text receipt says `(not served until made
public)`, so do not hand that URL to a person as a working link); pass
`visibility: public` each time a path should stay public. Manage a path with
`ak-render destination versions|rollback|visibility|revoke` or the remote
`destination` tool. Locally, `--destination` is the served folder and holds
only public pages; aliases and every version live in a private store outside
it (`--store <dir>`, default the per-user state folder,
`$XDG_STATE_HOME/ak-render/destinations/<hash>` or the platform equivalent such
as `~/.local/state/ak-render/destinations/<hash>`), so a private report never
reaches a static host. Pass the same `--store` to every command, back the store
up and never sync it; a store inside the served folder, even through a symlink,
is refused. The mirror only writes, overwrites or deletes served files the
store recorded writing with the same hash; a publish that meets any other page
at the path fails with `STORE_MISMATCH` and changes nothing. Details: [docs/publish-destinations.md](./publish-destinations.md).

Migration: the earlier sequence (`compose` or `validate` → `repair` →
`render` → `audit-ui` → `render` with `share`) keeps working unchanged; switch
to `publish` when you want one call and a receipt you can trust.

## MCP server

`ak-render mcp` serves the same loop as MCP tools over stdio: `catalog`
(optional `category`; plain text, or `format: "json"`), `search-catalog` (`query`), `describe` (`type`, or
`types` with optional `compact`, or `intent` for a compose intent's content schema), `search-icons` (`query`, optional `pack`, `limit`),
`describe-icon` (`icon`), `icon-packs`, `motions` (optional `query`, or `id`
with `compact`), `recipes`, `recipe` (`name`), `validate` (optional `suggest`), `repair`, `patch` (`ops` with `file`
or `spec`, optional `baseHash`), `audit-motion`
(`spec` or `html`, optional `qgp`), `audit-ui` (`spec` or `html`, optional `preset`, `rubric: editorial`, `qgp`), `compose` (`intent`, `content`, optional `theme`, `out`,
`dryRun`, `returnSpec`), `publish` (`intent` and `content`, or `spec`; `out`;
optional `quality`, `idempotencyKey`, `retainSpec`, `specOut`), `render`, `export`
and `themes` (optional `name`). `validate`, `repair`, `audit-ui`, `audit-motion`,
`publish`, `render` and `export` take `file`, a spec file under the server's
directory, instead of `spec`; `repair` with `file` writes the safe fixes to that
file and returns no spec.

`export` writes a spec or a deck to `out` as `png`, `pdf` or (deck) `pptx`
(`format`), like `ak-render export`; PNG and PDF need a local Chrome, Edge or
Chromium. A page PNG holds the whole page: a summary rail that scrolls on screen
stands at its full height, and charts and tables in its editorial columns are
fitted to them instead of scrolling. Optional: `theme`, `scheme`, `width` (page viewport), `scale`, and for
a deck `allowOverflow` and `allowFallback` (pptx). With `show: true` the PNG
also comes back as image content, so the agent can look at what it made: at most
8 images and 4 MiB per reply, and `slides` picks which deck slides to attach.
`render`, `compose` and `publish` write the HTML to the
`out` path and returns only the summary, so the page never enters your context.
`out` must end in `.html` or `.htm`. A relative path resolves against the
directory the server was started in; an absolute or `..` path is written where
it points, so review it like any file write. `spec` may be YAML/JSON text or the parsed object.

```json
{
  "mcpServers": {
    "ak-render": { "command": "npx", "args": ["-y", "@bestagentkits/render", "mcp"] }
  }
}
```

### Live preview

`ak-render mcp --live` adds a `live` tool for showing the user a page while you
build it. Call `live` with `action: "start"` (optional `title`, `theme`,
`idempotencyKey`) and hand the returned `previewUrl` to the user right away.
Then send each block as `action: "update"` with `ops` (for example
`[{"op":"add","path":"/blocks/-","value":{…}}]`), the `baseRevision` the last
reply returned and a fresh `idempotencyKey`; give blocks ids. A
`LIVE_CONFLICT` reply carries the current `revision` to rebase on; a
`LIVE_REJECTED` reply carries diagnostics and committed nothing. Finish with
`action: "finish"` and `out: "page.html"`. `live: false` (no session) and
`motion: false` (no preview motion) are the opt-outs. Full contract:
[live-preview.md](./live-preview.md).

### Remote MCP server

Without Node, use the hosted server at `https://render.agentkit.best/mcp` (MCP
Streamable HTTP). It serves `catalog`, `search-catalog`, `describe`,
`search-icons`, `describe-icon`, `icon-packs`, `motions`, `recipes`, `recipe`, `validate`, `repair`, `patch`, `audit-motion`, `audit-ui` (the publication preset on a deployment with Browser Run), `compose`, `publish`, `render` and `themes` with the same names and
contracts, and the
loop is the same. Two things differ:

- `render` has no `out`, because a remote server cannot write into your
  filesystem. It stores the page and returns the same summary plus
  `artifactUrl` and `expiresAt`. The artifact lives for one hour; pass
  `share: true` for a share link that lives for 30 days. The HTML is never in
  the reply. Add `retainSpec: true` to keep the spec with the page's owner
  and expiry.
- `publish` has no `out` either: it stores the page in the same place
  `render` does and returns the receipt with `artifactUrl` and `expiresAt`,
  confirmed by reading the stored page back. It takes `visibility: share` for
  a share link (the share grant is required), and `idempotencyKey` replays
  across calls for the page's lifetime.
- `artifact-export` exists only here. Given the `artifactUrl` (or its id) and
  `formats` (`html`, `png`, `pdf`, `spec`; default `html`), it returns signed
  download URLs that last an hour and never outlive the page. Download the
  spec to keep editing locally, where the file stays canonical; a `theme`
  argument is not part of the spec, so the reply names it as `themeOverride`.
- Every request needs an AgentKit bearer: an OAuth access token the client
  obtains by signing in, or a personal API key (`ck_live_…`). `themes` lists
  the built-in presets only, since the server has no project presets to
  discover.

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

A refused call comes back as a tool error whose text is JSON with a `code`
and a stable `failure` class, plus `retryable`, `remediation` and a
`requestId` to quote when reporting it: `FORBIDDEN` or `SHARE_SCOPE_MISSING`
(the account or credential lacks the grant), `RATE_LIMITED` (wait
`retryAfterMs`, then retry once), `RATE_LIMITER_UNAVAILABLE` or
`STORAGE_UNAVAILABLE` (a server fault, not your quota or spec), or
`SPEC_INVALID` with a compiler code such as `SPEC_UNKNOWN_BLOCK` and the JSON
path to fix. The full table is in `apps/cloud/README.md` under Failures. A token
that is missing or rejected fails the whole request with HTTP 401 instead: an
OAuth client signs in again, and an API key must be replaced in the client
configuration. Under protocol revision 2025-06-18 or later
send one message per request: batches are refused. The remote server also
speaks the stateless 2026-07-28 revision, and `GET /v1/version` lists the tools
it currently serves. Under 2026-07-28 both servers also serve this guide's
skill over the MCP Skills extension as `skill://ak-render/SKILL.md`
(`skills/list`, `skills/get`, `resources/read`); see
[mcp-skills.md](./mcp-skills.md). Local
rendering never needs the token or the network.

## Rules that save retries

- The output is offline. A remote image or video stays a labelled fallback
  unless the spec opts in under `policy.network`; see
  [media-policy.md](./media-policy.md). A remote video `poster` is rejected at
  its path unless the page allows remote `images`. To ship a small file inside
  the page instead, put it in the root `assets` map as base64 and point the
  block at `asset:<id>`; see
  [embedded files](./media-policy.md#embedded-files).
- Write commands, paths, URLs and identifiers in prose between backticks:
  `` `ak-render catalog` `` renders as inline code. Wrap a key phrase in double
  asterisks for bold: `**AgentKit customers**`. Those two are the only markup
  text props understand. Block titles, table cells and comparison items render
  them too; `meta.title`, `code` and `terminal` text stay literal.
- For a link or italics inside prose, give the prop a list of spans instead of
  a string: `text: [{text: "See "}, {text: "the guide", href: "#guide", marks: [em]}]`.
  Marks are `strong`, `em` and `code`; an unknown mark or key is refused at
  its own path.
- URLs accept `https`, `http`, `mailto` and relative paths; `javascript:` and
  similar schemes are rejected, and so is a raw control character (U+0000–U+001F,
  U+007F–U+009F) anywhere in a URL or span `href`; percent-encode one a target
  really needs.
- Use semantic blocks (`hero`, `steps`, `timeline`, `comparison`, `kpi`,
  `data-table`, `cta`) before primitives; they carry the design for you.
- For a plan the user has to approve, put each open question in a `decision`
  (mark the option you would pick `recommended`) and end the page with one
  `feedback` block. The user copies their answers and comments back to you as
  one prompt. A `decision` without a `feedback` block fails validation.
- For a news digest or briefing, prefer `compose` with the `news-digest`
  intent: an `issue`, ordered `stories` with a `prominence`, and optional
  `sections`, `insights`, `datasets` and numbered `sources` become the whole
  front page. Hand-write the spec only when you need a layout the intent does
  not make: use `preset: newspaper` with `publication-header` and
  `editorial-layout` (`lead`, `secondary`, `aside` slots holding `story` and
  `digest-list`). Say what each story is (`prominence`, `category`, `byline`,
  `summary`, `body`, `cites` for the `references` ids it draws on); the
  compiler picks the columns, rules and drop cap. Start from
  `ak-render recipe newspaper`.
- When an item needs more than its text, state it: `why` (why it matters),
  `caveat` (a limit or doubt) and `status` (`new`, `updated`, `beta`,
  `deprecated`, `unconfirmed` and so on) on a `story`, a `card` or a
  `card-grid` item, and `kind` (`official`, `press`, `community`, `research`)
  on a `references` item. Only state what the source supports; the compiler
  never infers a label from wording. `compose` takes the same fields (see
  [compose](compose.md#why-caveat-status-and-source-kind)). A link to `#<id>`
  of a story or titled card reaches its headline.
- Put a story's evidence inside it. A `story` holds up to four `blocks`
  (`chart`, `stats`, `kpi`, `data-table`, `benchmark-comparison`, `quote`,
  `image`, `callout`, `text`) and up to four `signals`
  (`{source, value, unit?, basis}`). Set `highlight` on a `chart` to the series
  or category the headline is about; a name that matches neither is a warning.
  In `compose` write `figures`, `compare`, `quote` and `signals` instead.
- To open a page with its points, give `editorial-layout` a `rail`: up to four
  blocks in a column read before the lead, with the `secondary` blocks under
  the lead. Put a `digest-list` with `variant: highlights` there, each item's
  `href` a `#<id>` on the page, and `stats` whose items take `href`. A
  `variant: ranked` list orders items by `value` and draws bars that compare
  that list only, so keep one measure per list; `variant: briefs` sets short
  items in a strip. In `compose` write `highlights` and `issue.note`.
- For community buzz or reactions, quote posts in a `social-feed` (or one
  `social-post`) instead of retyping them into cards. Supply what the post
  says; the compiler draws a static card with no frame or platform script and
  keeps your order:

  ```yaml
  - type: social-feed
    title: Community buzz
    posts:
      - platform: bluesky
        url: https://bsky.app/profile/dana.example/post/3kq
        author: { name: Dana Kim, handle: dana.example }
        text: The offline build is the feature.
        date: 2026-11-13
        metrics: { likes: 1200, reposts: 87 }
  ```

  With only a link, `ak-render resolve-post <url>` prints the block for an X,
  YouTube, Bluesky, Reddit or Hacker News post (counts stamped with
  `metrics.asOf`); paste it under `blocks` or, without `type`, into `posts`.
  Threads and LinkedIn stay manual.
  `platform: twitter` and other common names have a safe `repair` fix. Media
  items take `image` (with `alt`) or `video`. Remote avatars and media follow
  the page's `policy.network`; with `providers`, list every platform you quote.
  See [media-policy.md](./media-policy.md#social-posts).
- Put shared numbers in `datasets` once and bind blocks with `dataRef`, instead
  of repeating rows in a chart and a table. A field a block names that the rows
  lack comes back with `details.allowed`. `percent` takes `87` for "87%".
  Compute ratios, deltas and totals with `transform.derive` and
  `transform.rollup`, and let a `kpi` item `cite` its dataset instead of
  copying the number. See
  [data-and-state.md](./data-and-state.md).
- State keys are lowercase kebab case (`state.show-details`), and every key a
  control binds must be declared under `state`.
- Themes are presets, not CSS. Custom presets extend a built-in; see
  [themes.md](./themes.md).
- Motion is opt-in per block and named, never authored: `motion: reveal-soft`
  on a card, `stagger` on steps, `tabs-slide` on tabs. `describe --compact`
  lists a type's recipes under `motion:`, and `fade-swap` fits any block with
  `visibleWhen`. `ak-render motions search <intent>` ranks recipes and
  `ak-render motion audit <spec> --json` checks the result. A person can tune
  the same spec by eye with `ak-render motion studio <spec>`. See
  [motion.md](./motion.md).
- The same spec, theme presets and compiler version always produce the same
  bytes, so a changed hash means one of those three changed. Project or user
  presets found on disk and `--theme` count as theme input.

## Install the skill

The repository ships one agent skill, `ak-render`
([skills/ak-render/SKILL.md](../skills/ak-render/SKILL.md)), that teaches this
loop. The Claude Code and Codex plugins also register the MCP server above.

**Claude Code** (plugin marketplace):

```bash
claude plugin marketplace add bestagentkits/ak-render
claude plugin install ak-render@ak-render
```

Inside a session, run `/plugin marketplace add bestagentkits/ak-render`, then
`/plugin install ak-render@ak-render`. The skill runs as `/ak-render:ak-render`.

**Codex** (repo marketplace at `.agents/plugins/marketplace.json`):

```bash
codex plugin marketplace add bestagentkits/ak-render
codex plugin add ak-render@ak-render
```

In the ChatGPT desktop app, open the Plugins Directory, choose the `AK Render`
marketplace, and install `ak-render`.

**Any agent** ([skills CLI](https://github.com/vercel-labs/skills)):

```bash
npx skills add bestagentkits/ak-render
```

Add `-g` to install for every project, or `-a <agent>` to target one agent.
The skills CLI installs the skill only; add the MCP server yourself with the
config above if you want the tools.
