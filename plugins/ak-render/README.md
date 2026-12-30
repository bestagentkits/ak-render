# AK Render for Claude

AK Render turns a report, dashboard or architecture review into one polished,
self-contained HTML page. Claude writes a short YAML Page Spec that describes
what the page says, validates it, and compiles it with the open-source
[`@bestagentkits/render`](https://www.npmjs.com/package/@bestagentkits/render)
compiler. By default, the page opens offline from your disk without a network
request. The same spec and compiler version give the same bytes. Claude never
hand-writes HTML, CSS or JavaScript, and the spec has no field that could
inject them.

![A sample reliability report rendered by AK Render](assets/report.webp)

## Install

In Claude Code, add this repository as a marketplace and install the plugin:

```bash
claude plugin marketplace add bestagentkits/ak-render
claude plugin install ak-render@ak-render
```

Inside a session, `/plugin` opens the same marketplace and install flow.

## What the plugin contains

| Component | What it does |
| --- | --- |
| Skill `ak-render` | Teaches Claude the loop: brief, Page Spec, validate, render, inspect. Includes three example specs (report, dashboard, architecture review) and instructions for slide decks, presenter view and video export. |
| Local MCP server `ak-render` | Runs `npx -y @bestagentkits/render@0.9.0 mcp` on your machine and exposes its tools, among them `catalog`, `search-catalog`, `describe`, `recipes`, `recipe`, `validate`, `render` and `themes`, which the skill uses. |

There are no hooks, commands, agents or remote servers.

## Supported surfaces

| Surface | Status | Why |
| --- | --- | --- |
| Claude Code (terminal, IDE, desktop Code tab) | Supported | Loads the skill and starts the local MCP server. The skill can also call the CLI through `npx`. |
| Cowork, session on your computer | Expected to work, not yet verified by the maintainers | Cowork loads skills and local MCP servers when the session runs on your computer, and Node.js 20.11+ must be installed there. |
| Cowork, session not on your computer | Not supported | Local MCP servers don't start, so nothing can render. |
| claude.ai chat (web, desktop chat, mobile) | Not supported | Chat ignores local MCP servers. The skill may load, but it needs a local Node.js runtime to render, so it tells you rather than writing HTML by hand. |

This plugin does not ship or imply a remote renderer. The separately hosted
AK Render service needs an AgentKit account and is not part of this plugin.

## Requirements

- Node.js 20.11 or later, with `npx` on `PATH`.
- Network access to the npm registry the first time `npx` fetches
  `@bestagentkits/render@0.9.0`. After that, compiling is fully offline.

If Node is missing or too old, the MCP server fails to start and the skill
tells you to install Node.js; it does not fall back to hand-written HTML.

## Try it

Copy one of these prompts into Claude Code after installing the plugin:

1. "Turn the results of this conversation into an HTML report with AK Render:
   a headline finding, three key numbers, a timeline of what changed and the
   open risks."
2. "Make an AK Render dashboard page from `metrics.csv`: KPIs for the latest
   week, a weekly trend chart and a service table I can filter by status."
3. "Write an architecture review page with AK Render for the service in this
   repository: components, request flow, trade-offs and a risk matrix."
4. "Render this incident postmortem as an offline HTML page with AK Render and
   tell me where the file is."

Claude validates the spec, fixes every diagnostic, writes the `.html` file and
reports its path and title.

![A sample service health dashboard in dark mode](assets/dashboard.webp)

![A sample architecture review page](assets/architecture.webp)

The screenshots show the bundled example specs, which use fictional sample
data.

## What runs, what is sent, and privacy

- **Local compilation.** `npx` downloads the pinned package
  `@bestagentkits/render@0.9.0` and its runtime dependencies from npm. The
  compiler reads specs and writes HTML locally without an account or uploads.
  The plugin collects no telemetry. A page can load remote media only when
  its spec opts in through `policy.network`.
- **Phone remote.** Running `present` starts an HTTPS listener on the private
  LAN address you select. Pair one phone with a single-use QR code and confirm
  the matching digits on the laptop. The phone receives slide position and
  timing. Sharing current speaker notes is optional and off by default.
  Standalone decks and `--presenter` files start no listener.
- **Docs Studio.** Studio runs locally and can retain unsaved drafts in your
  browser. On a shared device, discard drafts before leaving.
- **Cloud Docs.** On a server that enables them, use `docs cloud push` only
  with permission to upload the selected source, including any notes, hidden
  slides and embedded media. Cloud Studio reads from that service and sends
  saved revisions and posted comments to it. Share the published copy if the
  audience should see only the presentation.

## Output guarantees

- **Offline by default.** A page opens from `file://` without network requests.
- **Deterministic:** the same spec and compiler version produce identical bytes.
- **Safe input:** spec input is treated as untrusted. Raw HTML, CSS, JavaScript,
  iframes and `javascript:` links are rejected at validation.
- **Readable everywhere:** pages read fully without JavaScript, with reduced
  motion and in print.

## Support

- Documentation and source: <https://github.com/bestagentkits/ak-render>
- Issues: <https://github.com/bestagentkits/ak-render/issues>
- Security reports: use private vulnerability reporting, as described in
  <https://github.com/bestagentkits/ak-render/blob/main/SECURITY.md>
- Website: <https://render.agentkit.best>

## License

MIT. See [LICENSE](LICENSE).
