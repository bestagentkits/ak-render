# MCP App view (experimental)

> **Experimental, off by default.** The view is served only when the stdio
> server runs with `AK_RENDER_MCP_APPS=1`. No host has been verified yet
> ([#292](https://github.com/bestagentkits/ak-render/issues/292)), so the flag,
> the URI and the result fields may change. Without the flag nothing below
> applies and every client sees the tools and results it saw before.

`ak-render mcp` can serve an [MCP App](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx)
view that shows a rendered page inline in a host that supports MCP Apps,
together with its outline. The design and its trade-offs are in
[ADR 0005](./adr/0005-mcp-apps-adapter-boundary.md); this page describes what
the first slice ([#293](https://github.com/bestagentkits/ak-render/issues/293))
ships.

## Turn it on

```json
{
  "mcpServers": {
    "ak-render": {
      "command": "npx",
      "args": ["-y", "@bestagentkits/render", "mcp"],
      "env": { "AK_RENDER_MCP_APPS": "1" }
    }
  }
}
```

Only the exact value `1` turns it on. The hosted server at
`render.agentkit.best/mcp` does not serve the view yet.

## Who gets it

A client gets the view only when it declares the `io.modelcontextprotocol/ui`
extension with `mimeTypes` containing `text/html;profile=mcp-app`:

| Era | Where the declaration is read |
| --- | --- |
| `2026-07-28` | `_meta["io.modelcontextprotocol/clientCapabilities"]` on every request |
| Legacy (`initialize`) | `initialize` params, remembered for the process (stdio is one client per process) |

A client that does not declare it gets today's answers from the same server,
with two exceptions that hold for every client while the flag is on: on
`2026-07-28`, `tools/list` and `resources/list` answer `cacheScope: "private"`
(see below), and `server/discover` declares `resources: {}`. With the flag off,
every answer is exactly today's.

## What a declaring client sees

| Surface | Value |
| --- | --- |
| View template | `ui://ak-render/view/1`, `text/html;profile=mcp-app`, from `resources/list` and `resources/read` |
| `_meta.ui` on the template | `csp` with empty `connectDomains`, `resourceDomains` and `frameDomains`, and `prefersBorder: true`, on both the list entry and the read item |
| Tool link | `_meta.ui.resourceUri: "ui://ak-render/view/1"` on `render` only |
| `render` `content` | unchanged: the one-line summary |
| `render` `structuredContent` | `title`, `outline` (top-level block `id`, `type` and `heading` when it has one), `diagnostics` counts; never HTML or the spec |
| `render` `_meta["ak-render/view"]` | `{ version: 1, handle, sha256 }` |
| Handle read | `resources/read` of `ak-render-render://<sha256 hex>` returns the compiled bytes as `text/html` |
| `initialize` (legacy) | also declares `resources: {}` |
| `server/discover` | declares `resources: {}` on a server with the flag on, for every client |

`structuredContent` may be shown to the model by some hosts, so it carries only
what the model may see. The page bytes travel only when the view reads the
handle.

On `2026-07-28`, a server with the flag on answers `tools/list` and
`resources/list` with `cacheScope: "private"` for every client, because they
vary with the client's declaration. A handle read is `"private"`; the template
read stays `"public"`.

Legacy clients get `resources/list` and `resources/read` for the template and
handles only. `skill://` stays a `2026-07-28` surface: a legacy read of it gets
`-32602`.

## Handles and expiry

The stdio server keeps the last 8 rendered pages (at most 32 MiB) in memory,
keyed by their SHA-256. Nothing is written beyond the `out` file `render`
already writes, and nothing touches the network. A handle that was evicted, or
whose server restarted, answers:

```json
{ "code": -32602, "message": "the rendered page has expired; render it again",
  "data": { "code": "RENDER_EXPIRED", "uri": "ak-render-render://…" } }
```

`RENDER_EXPIRED` is listed under `views[].errorCodes` in the capability
manifest. The view then shows the outline with an expiry notice. When the host
replayed the tool input (`ui/notifications/tool-input`), it offers "Render
again", which calls `render` with those arguments; otherwise it asks the user
to render again in the chat.

## The view

The template is trusted code in this repository
(`src/mcp/apps/view/render-view.html`), embedded at build time by
`pnpm apps-view:generate` into `src/mcp/apps/render-view.generated.ts`;
`pnpm apps-view:check` (part of `pnpm verify`) fails when it is stale. Its
SHA-256 is recorded under `surfaces.stdio.views` in
`schema/mcp-capabilities.json`.

The view checks the bytes against the `sha256` in the result, then loads them
into a nested `srcdoc` iframe with
`sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads"`
and no `allow-same-origin`: the same tokens a stored page gets at its
`artifactUrl`, so the page runs in an opaque origin and cannot reach the view.
Compiled bytes are identical to the file `render` writes; the compiler never
imports the view's module.

## Not in this slice

- The hosted server (`apps/cloud`) and its legacy HTTP negotiation.
- `_meta.ui` on `compose` and `publish`.
- Real-host evidence for ChatGPT and Claude, which #292 records; #293 closes
  only after it.
