# ADR 0005 — MCP Apps adapter boundary, view template/data split and host capability negotiation

- **Status:** Accepted (owner approved 2026-12-16; first #293 slice implemented behind a flag)
- **Date:** 2026-12-16
- **Scope:** `src/mcp/` (stdio and the shared protocol), `apps/cloud/src/`
  (the hosted `/mcp`), a future `ui://` view template. Issue
  [#291](https://github.com/bestagentkits/ak-render/issues/291), epic
  [#131](https://github.com/bestagentkits/ak-render/issues/131). Consumers:
  #292 (host matrix), #293 (App view), #294 (workflows), #301 (generation).
- **Number:** taken as the next free number on `dev` on the date above. ADRs
  drafted in parallel may be renumbered at merge.

## Context

Epic #131 makes AK Render an MCP App on ChatGPT and Claude first (P1), and a
generator of Apps for other servers later (P3). This record fixes the
boundary P1 builds on. It decides nothing about persistent documents
(the persistent-documents ADR, #296).

### What the specification says (checked 2026-12-16)

Source: `ext-apps/specification/2026-01-26/apps.mdx`, **SEP-1865, Status:
Stable (2026-01-26)**, extension id `io.modelcontextprotocol/ui`
([spec](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx)).

| Topic | Stable 2026-01-26 |
| --- | --- |
| View resource | `ui://` URI, `mimeType` MUST be `text/html;profile=mcp-app`, read with `resources/read`; `_meta.ui.csp` (`connectDomains`, `resourceDomains`, `frameDomains`, `baseUriDomains`), `permissions`, `domain`, `prefersBorder` |
| Tool link | `_meta.ui.resourceUri` on the tool; flat `_meta["ui/resourceUri"]` is deprecated and "will be removed before GA" |
| Visibility | `_meta.ui.visibility`, default `["model","app"]`; hosts MUST hide tools without `"model"` from the agent and MUST reject app calls to tools without `"app"` |
| Result fields | `content` for model context and text-only hosts; `structuredContent` "optimized for UI rendering (not added to model context)"; `_meta` "not intended for model context" |
| Negotiation | client `capabilities.extensions["io.modelcontextprotocol/ui"].mimeTypes` (REQUIRED field), shown on `initialize`; servers SHOULD check it and MUST return meaningful `content` either way |
| Sandbox | different origin, `allow-scripts allow-same-origin`; CSP from `ui.csp`; `frame-src 'none'` unless `frameDomains`; `object-src 'none'`; restrictive defaults without metadata |
| View messages | `ui/initialize` → `ui/notifications/initialized`, `ui/notifications/tool-input`, `ui/notifications/tool-result`, `ui/message`, `ui/update-model-context` (host MAY defer it to the next user message), plus `tools/call` and `resources/read` proxied by the host, which MAY block or ask the user |

The spec's illustrative host CSP is `font-src 'self'` and
`img-src 'self' data:` plus `resourceDomains`, with `script-src`/`style-src`
`'self' 'unsafe-inline'`. It is an example, not a mandated policy, but it
means a host that copies it blocks `data:` fonts.

The **draft** (`specification/draft/apps.mdx`, same date) adds that
`_meta.ui` may sit on the `resources/list` entry as well as the
`resources/read` content item (content item wins, hosts MUST check both),
spells out `object-src 'none'`, and relaxes the double-iframe proxy into
generic framing rules. This record targets Stable and keeps the draft-compatible
placement (put `_meta.ui` on both).

Host divergence already visible in documentation: OpenAI's Apps SDK page
([build an MCP server](https://developers.openai.com/apps-sdk/build/mcp-server),
read 2026-12-16) calls `structuredContent` "concise data the model can inspect"
and `_meta` "client-specific data hidden from the model". So on ChatGPT
`structuredContent` is model-visible, unlike the Stable spec's best practice.
No host behaviour is claimed here beyond what its documentation says; #292
records real host evidence.

### What the code does today (`dev` at `8239028`)

- `src/mcp/mcp-json-rpc-dispatch.ts` is dual-era: legacy `initialize`
  (`2024-11-05` … `2025-11-25`, `src/mcp/mcp-protocol.ts`) and modern
  `2026-07-28`, where every request carries
  `_meta["io.modelcontextprotocol/clientCapabilities"]` and `server/discover`
  replaces `initialize`. `initialize` answers `capabilities: { tools }` only.
- `resources/list` and `resources/read` exist only for skills and only in the
  modern era (`src/mcp/skills/skill-methods.ts`, `docs/mcp-skills.md`); a
  legacy request for them gets `-32601`.
- `ToolResult` (`src/mcp/mcp-protocol.ts`) is `{ content: text[], isError? }`:
  no `structuredContent`, no result `_meta`. `tools/list` emits `name`,
  `description`, `inputSchema`, `annotations` and nothing else.
- The HTTP transport is stateless: it "issues no `Mcp-Session-Id`"
  (`src/mcp/mcp-http-transport.ts`). A legacy `initialize` on `/mcp` is
  therefore not remembered by the next request. Stdio is one process per
  client, so it can remember.
- Remote `render` stores the page as a private one-hour artifact
  (`ARTIFACT_TTL_SECONDS`, `apps/cloud/src/config.ts`) and returns its
  `artifactUrl`, never HTML (`apps/cloud/src/remote-mcp-endpoint.ts`). Stored
  pages are served with `STORED_PAGE_CSP` = `sandbox allow-scripts allow-popups
  allow-popups-to-escape-sandbox allow-downloads; frame-ancestors 'none'`
  (`apps/cloud/src/index.ts`), so no host can frame them today.
- The emitted page's own meta CSP (`src/render/document.ts`) starts at
  `default-src 'none'`, uses per-page `script-src`/`style-src` nonces,
  `frame-src 'none'`, `connect-src 'none'` unless `policy.network` opts in, and
  `font-src data:` when it embeds fonts.

### Implementation inventory: source vs. deployed (2026-12-16)

| Item | `dev` source | Deployed (`GET /v1/version`) |
| --- | --- | --- |
| Build | `8239028`, package `0.4.0` | `0.4.0`, build `683f600` (= `main`); `main` and `dev` differ only in `.github/workflows/release.yml` and `docs/artifacts/release-publish.md` |
| Protocol revisions | `2026-07-28` + four legacy | same five |
| Tools | 20 remote tools | same 20 names; `toolManifestHash` `sha256:4b7fdf60…2c23`, manifest version 2 |
| Skills extension | served (`skill://ak-render/SKILL.md`) | listed in `GET /v1/capabilities` with an `entryHash` |
| MCP Apps (`ui://`, `_meta.ui`, `structuredContent`) | **none** | **none** |
| Live preview routes (`/v1/live`) | present, off unless bindings are set | not verified here; a public probe proves nothing about the bound state |
| `/mcp` without a bearer | 401 with OAuth metadata where `OAUTH_RESOURCE` is set | 401 `a bearer token is required` |

No host has been observed rendering anything from this server. All host
claims wait for #292.

## Options

### A. Where the boundary sits

| Option | Summary | Verdict |
| --- | --- | --- |
| A1 | The `ui://` resource is the compiled page itself, with a bridge injected per render | Rejected: the view becomes per-render and untemplated, the bridge enters compiler output (breaks byte identity with `file://`), and host resource review/hashing (spec "Predeclared Resource Review") never sees a stable template |
| A2 | A second renderer in the view: send Page Spec or IR as data and render it in the browser | Rejected: a second Page Spec compiler, which #131 and [ADR 0001](./0001-page-spec-compiler-boundary.md) forbid |
| **A3** | **One static, versioned view template per release. It frames the unchanged compiled page and draws its own chrome** | **Chosen** |

### B. How the compiled page reaches the view

| Option | Mechanism | CSP the view needs | Trade-offs |
| --- | --- | --- | --- |
| B1 | Full HTML in the tool result `_meta`; view puts it in a nested `srcdoc` frame | Expected none: a `srcdoc` frame is not fetched from an origin, so no `frameDomains` (to confirm in #292) | One round trip and no store. But up to 2 MiB (`MAX_OUTPUT_BYTES`) travels in every result, hosts may persist or log results, and `_meta` being hidden from the model is a host promise, not a guarantee. A host that mishandles `_meta` puts HTML in model context, which #131 forbids |
| **B2** | **Result carries a compact handle; the view fetches the bytes with `resources/read` on a per-render resource (or an app-only tool), then uses a nested `srcdoc` frame** | **Same as B1** | **Bytes move only when a view displays them, through an authorized server read. Costs one extra view round trip and needs a short-lived store on stdio too. Depends on the host proxying the view's `resources/read` or `tools/call`; #292 must prove it on both hosts** |
| B3 | Result carries `artifactUrl`; view frames it from `render.agentkit.best` via `frameDomains` | `frameDomains: ["https://render.agentkit.best"]`; `STORED_PAGE_CSP` must drop `frame-ancestors 'none'` for host sandbox origins | No bytes through the host. But remote only (stdio has no URL), the URL is a bearer capability visible to the view, hosts may refuse or warn on `frameDomains`, and opening `frame-ancestors` to unknown, changing sandbox origins weakens a header that protects every stored page |

For B1 and B2, a `srcdoc` document inherits the embedding document's CSP and
also applies its own meta CSP; both must allow a resource. The compiled page's
nonced scripts and styles pass a host policy with `'unsafe-inline'`, but its
`data:` fonts fail a host policy shaped like the spec example. The view
therefore declares nothing extra and the page falls back to system fonts on
such a host; #292 records whether that happens.

### C. Capability negotiation on a stateless HTTP server

| Era / transport | Where the client's UI support is known | Option chosen |
| --- | --- | --- |
| Modern `2026-07-28`, both transports | `_meta["io.modelcontextprotocol/clientCapabilities"].extensions["io.modelcontextprotocol/ui"].mimeTypes` on **every** request | Gate per request: attach `_meta.ui` in `tools/list`, offer the `ui://` resource and add view data to results only when `mimeTypes` includes `text/html;profile=mcp-app` |
| Legacy, stdio | `initialize` params, once per process | Gate per session: remember the declaration from `initialize` |
| Legacy, HTTP `/mcp` | `initialize` only, and the server keeps no session | Two options for the owner (Q2): **C1** gate on a declaration repeated in the request, else attach `_meta.ui` to `tools/list` unconditionally (inert metadata for a host that does not know it; `content` unchanged); **C2** add `Mcp-Session-Id` only for this, which ends the stateless design |

## Decision

1. **Compiler/adapter boundary (A3).** The compiler stays the only Page Spec
   compiler, and its output for a spec, version and options stays
   byte-identical whether it is written to disk, stored as an artifact or shown
   in a view. A new adapter module (for example `src/mcp/apps/`) owns the view
   template, the resource, the result shaping and the negotiation. It imports
   the compiler; the compiler never imports it.
2. **The view template.** One resource per release,
   `ui://ak-render/view/<major>` (the exact URI is fixed in #293),
   `text/html;profile=mcp-app`, generated at build time and embedded like the
   skills module, with a SHA-256 in the capability manifest so
   `GET /v1/version` shows drift. It is trusted code in this repository, never
   built from spec input, and contains no spec-supplied HTML, CSS or JS. Its
   `_meta.ui` sits on both the `resources/list` entry and the
   `resources/read` item, declares no `connectDomains`, `resourceDomains` or
   `frameDomains`, and sets `prefersBorder`.
3. **Template/data split (B2).**
   - `content`: today's one-line summary, unchanged, so text-only hosts and the
     model see exactly what they see now.
   - `structuredContent`: only what the model may also see, because ChatGPT
     shows it to the model: `artifactUrl`/`expiresAt` where present, title,
     block outline (ids, types, headings), diagnostics counts. No HTML, no
     spec body, no signed download URL.
   - `_meta` (view only): `{ "ak-render/view": { version, handle, sha256 } }`,
     where `handle` names a per-render resource (for example
     `ak-render-render://<id>`) that only the caller who rendered it can read.
   - The view reads the handle with `resources/read`, checks the SHA-256, and
     loads the bytes into a nested `srcdoc` frame with
     `sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads"`
     and **no** `allow-same-origin`, so the page runs in an opaque origin and
     cannot reach the view's bridge. Remote reads come from the existing
     owner-checked one-hour artifact; stdio keeps the last few compiled pages
     in process memory, keyed by hash, and never touches the network.
   - **Nested-frame tokens.** The list is exactly the set `STORED_PAGE_CSP`
     grants a stored page today, so a page behaves the same in
     a view as at its `artifactUrl`: `allow-scripts` for the runtime,
     `allow-popups` and `allow-popups-to-escape-sandbox` for the `open-url`
     action (`window.open` in `src/render/runtime.ts`, so the opened site is not
     itself sandboxed), and `allow-downloads` for the `download` action (a blob
     link). `allow-same-origin`, `allow-forms`, `allow-modals` and
     `allow-top-navigation*` stay out. Sandbox flags only narrow down the frame
     tree, so a host whose view sandbox lacks popups or downloads still blocks
     those actions; the view then shows the link or the text instead of
     failing silently. `localStorage` (the theme preference in
     `src/render/runtime.ts`) does not persist in the opaque origin; the
     runtime already catches the error, so only the preference is lost. #292
     records per host whether `open-url`, `download` and the theme toggle work
     in the view.
   - **Expired handle.** The handle lives as long as its bytes: one hour on the
     remote server (`ARTIFACT_TTL_SECONDS`), and on stdio until the process
     restarts or evicts the entry. A conversation reopened later therefore
     finds nothing to read. `resources/read` of an expired or evicted handle
     fails with JSON-RPC `-32602` and `data.code: "RENDER_EXPIRED"` (a fixed
     code that #293 adds to the result contracts), never with stale or partial
     bytes. The view then draws the outline from `structuredContent` (title and
     block outline, which the host keeps with the tool result) with a notice
     that the page expired, and a "Render again" action that calls the
     app-only render tool with the arguments the view received in
     `ui/notifications/tool-input`. When the host did not replay the tool
     input, the action is absent and the notice asks the user to render again
     in chat. Re-rendering creates a new handle; the old one is never revived.
   - B1 is the fallback only if #292 shows a host that will not proxy a view's
     `resources/read` or `tools/call`, and only after measuring that host's
     handling of `_meta`. B3 is not used in P1.
4. **Negotiation (C).** Per request on `2026-07-28`, per process on legacy
   stdio, and C1 on legacy HTTP unless the owner picks C2. Only
   `_meta.ui.resourceUri` is emitted. The deprecated flat
   `_meta["ui/resourceUri"]` is added only for a host that #292 shows needs it,
   with a test naming that host, and removed when the spec reaches GA.
   `resources` is declared in `initialize` (legacy) and `server/discover`
   (modern) only on a surface that serves the view.
   - **Legacy `resources/read` for the view.** Under C1 (and on legacy
     stdio), a legacy client that sees `_meta.ui.resourceUri` must be able to
     read it, so legacy `resources/list` and `resources/read` are served for
     the `ui://` view template and the per-render handles only. Today's
     `modern && servesSkills` gate stays for skills: `skill://` URIs are
     neither listed nor readable on a legacy request (an unknown-resource
     `-32602`), and the Skills extension stays a `2026-07-28`-only surface.
     #293 adds protocol tests for both halves: a legacy read of `ui://` and of a
     live handle succeeds, and a legacy list or read of `skill://` does not.
   - **Caching.** Revision 2026-07-28 defines exactly two values for
     `cacheScope` on a cacheable result, `"public"` and `"private"`
     (`CacheableResult` in the
     [2026-07-28 schema](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/schema/2026-07-28/schema.ts),
     read 2026-12-16). On a surface that serves the view, a `tools/list` that
     varies by the client's declared `mimeTypes` answers `cacheScope:
     "private"` in both variants, never `"public"`, so no shared cache serves
     one client's variant to another authorization context. `"private"` is
     keyed by authorization context, not by declared capabilities, so a
     single token shared by clients that differ can still see the other
     variant for up to `ttlMs`; that is accepted because `_meta.ui` is inert
     to a client without UI support and `content` is the same in both.
     `resources/read` of a per-render handle is `"private"`; the `ui://`
     template read and surfaces that do not serve the view keep `"public"`.
5. **App-only tools.** Tools that only the view calls (for example "fetch the
   compiled bytes" if B2 uses a tool, and #294's revision-safe review
   actions) carry `_meta.ui.visibility: ["app"]`. Visibility is a host UI hint,
   not authorization: every such call is authenticated and authorized by the
   server exactly like a model call, and side effects keep #131's confirmation
   tiers.
6. **Offline/online separation.** The `file://` output stays byte-identical
   and bridge-free. No compile option, block or action adds `postMessage`,
   `ui/*` messages or view hooks to compiled pages. Review UI for #294 lives in
   the view's chrome and addresses blocks by the stable ids the outline
   already carries. The compiled page never talks to the view; local
   interactions (filters, tabs, charts) run inside it exactly as offline.
7. **P3 reuse.** Generation for third-party servers (#301) packages the same
   template and compiled bytes with an integration contract; transport and
   host bindings stay in the adapter. No code is generated from spec input.

## Go/no-go criteria per phase

| Phase | Go when | No-go (stop and return to the owner) |
| --- | --- | --- |
| P0 (#291, #292) | This ADR accepted; #292 has dated evidence per host for: declared `mimeTypes`, revision sent, `resources/read` of `ui://`, proxying of view `resources/read`/`tools/call`, applied CSP (fonts, `srcdoc`), the nested-frame sandbox tokens (whether `open-url` popups, `download` and the theme toggle work in the view), `structuredContent` model visibility, `visibility: ["app"]` handling, whether the host replays `ui/notifications/tool-input` when a conversation is reopened | Either host cannot render a `ui://` resource, or neither B2 nor B1 works on it |
| P1 view (#293) | Protocol tests for both eras (gated `_meta.ui`, `resources/read`, legacy fallback unchanged); a legacy `resources/read` of `ui://` and of a live handle succeeds while a legacy `resources/list`/`read` of `skill://` is refused; `cacheScope: "private"` on a varying `tools/list` and on handle reads; an expired or evicted handle returns `RENDER_EXPIRED` and the view shows the outline with "Render again" (or the chat notice when no tool input was replayed); sandboxed-iframe harness test of `ui/initialize` and `ui/notifications/tool-result`; `file://` snapshot and gallery checks unchanged; capability manifest and plugin checks green; smoke evidence on both hosts | Any change to compiled bytes for an existing spec; HTML bytes found in `content` or `structuredContent`; a host shows the page only by loosening `STORED_PAGE_CSP`; a reopened conversation shows a blank or broken view instead of the expired state |
| P1 workflows (#294) | Both workflows on both hosts with the same fixtures; stale `baseRevision` refused; Undo appends a revision; measured token and round-trip numbers from the A/B harness | The review flow only works by assuming `ui/update-model-context` or `ui/message` starts a turn |
| P3 (#301) | One third-party server works on both hosts with the same compiler | Generation needs a second renderer or code built from spec input |

## Consequences

- One template version per release is reviewable and hashable by hosts and
  visible in `GET /v1/version`; per-render data never changes it.
- HTML never enters model context on either host by design, and the default
  remote `render` result stays as compact as today for non-App hosts.
- B2 costs one extra round trip per displayed render and an in-memory store on
  stdio. Its viability depends on host proxying, which is unproven until #292.
- A view outlives its bytes: after an hour (remote) or a restart (stdio) it
  shows the outline and an expiry notice, not the page, until the user
  renders again.
- Legacy clients gain `resources/list|read`, limited to the view and render
  handles; skills stay modern-only.
- `ToolResult` grows optional `structuredContent` and `_meta`; result
  contracts and `pnpm capabilities:generate` bump where shapes change.
- Legacy HTTP clients either get inert `_meta.ui` on `tools/list` (C1) or the
  server gains session state (C2).
- Pages that rely on embedded fonts may show system fonts in hosts with a
  narrow `font-src`; the compiler does not change to compensate.

## Owner decisions (2026-12-16)

The owner approved this ADR as recommended on 2026-12-16. Where the ADR gave a
recommendation it is now the decision; where it did not, the question moves to
the issue that produces the evidence.

1. **B2 is the primary path**, B1 a measured fallback, B3 excluded from P1.
2. **Legacy HTTP negotiation (C1 or C2)** is decided in #293 from the #292
   host matrix: C1 unless a host there mishandles an inert `_meta.ui`.
3. **Whether stdio serves the view in P1** is decided in #293 from #292.
4. **Hosts beyond ChatGPT and Claude** join #292 when a host account exists;
   none blocks P1.
5. **The deprecated `_meta["ui/resourceUri"]` stays out** unless #292 proves a
   need.

## Provisional decisions in #293 (2026-12-20)

The first #293 slice had to choose before #292 has host evidence. The choices
below are **provisional** and are revisited when #292 lands:

1. **Legacy HTTP negotiation: C1.** No `Mcp-Session-Id` is added. The slice
   does not wire the hosted `/mcp` at all, so C1 is not exercised yet; when it
   is, a legacy HTTP client gets the view only through a declaration the
   request repeats, else inert `_meta.ui`, per the table above.
2. **Stdio serves the view**, behind the default-off flag
   `AK_RENDER_MCP_APPS=1`, because every merge to `dev` publishes an npm beta
   and the view has no real-host evidence yet. The flag is a kill switch and
   comes off once #292 shows the view working on both hosts.
3. **"Render again" calls the model-visible `render` tool**, not an app-only
   one (a deviation from Decision 3). It replays the arguments from
   `ui/notifications/tool-input` unchanged, so it also rewrites the `out` file
   that call named, exactly as the model's call did. No app-only tool
   (`_meta.ui.visibility: ["app"]`, Decision 5) is added until #292 records
   how each host handles `visibility`; the call is authorized like any model
   call either way.

The slice also fixes the exact URI `ui://ak-render/view/1` (Decision 2) and
the handle scheme `ak-render-render://<sha256 hex>` (Decision 3); see
[docs/mcp-apps.md](../mcp-apps.md).

## Acceptance criteria (#291)

- [x] ADR under `docs/adr/` with the options above, the chosen one and the
  trade-offs. Owner approved 2026-12-16.
- [x] Implementation inventory of current `dev` vs. the deployed build
  (`GET /v1/version`), separating source support from production
  availability (section above).
