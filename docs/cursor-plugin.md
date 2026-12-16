# Cursor and Grok Bot plugin

`plugins/ak-render-cursor/` is the plugin submitted to the Cursor Marketplace,
which lists plugins for both Cursor and Grok Bot. It connects to the hosted
remote MCP server at `https://render.agentkit.best/mcp` with OAuth, so a user
installs nothing: no Node.js, no npm, no local process.

| Path | Purpose |
| --- | --- |
| `.cursor-plugin/marketplace.json` (repository root) | The marketplace file the publish flow reads from a public repository; one entry, `ak-render`, with `source: plugins/ak-render-cursor` |
| `plugins/ak-render-cursor/.cursor-plugin/plugin.json` | Manifest: name, display name, version, logo, category, `skills` and `mcpServers` paths |
| `plugins/ak-render-cursor/mcp.json` | One server, `{"type": "http", "url": "https://render.agentkit.best/mcp"}`; no headers, no static OAuth client, no variables |
| `plugins/ak-render-cursor/skills/ak-render/SKILL.md` | The remote workflow: recipe, describe, validate, render, link |
| `plugins/ak-render-cursor/assets/logo.png` | 512 px square listing logo on its own background plate (a copy of `assets/logo.png`) |
| `plugins/ak-render-cursor/README.md`, `LICENSE` | Usage, sign-in, disconnect versus revocation under agentkit.best **Account → Connected apps**, privacy, support; the repository license |

The local packages are unchanged: the root `plugin.json` and `mcp.json` stay
the Codex stdio install, `plugins/ak-render/` stays the Claude plugin, and
`packaging/chatgpt/` stays the ChatGPT ZIP. All four reach one of the two
surfaces in [`schema/mcp-capabilities.json`](../schema/mcp-capabilities.json);
this one is `cursor-plugin` in
[`packaging/client-tool-policy.json`](../packaging/client-tool-policy.json).

## Check

```bash
pnpm plugin:cursor:check
pnpm exec vitest run tests/unit/cursor-plugin-package.test.ts
```

[`scripts/check-cursor-plugin.mjs`](../scripts/check-cursor-plugin.mjs) runs in
the CI unit job. It enforces the published plugin reference and review
checklist (kebab-case name with periods allowed, semantic version, relative
paths without `..`, a committed logo referenced by relative path, a README,
skills with `name` and `description` frontmatter, every `${VAR}` declared, a
marketplace entry whose name matches the manifest and whose `source` resolves
to the plugin folder under `metadata.pluginRoot` when that is set) and this
repository's rules: the version equals `package.json`, exactly one `http`
server over HTTPS with no headers, no `auth` block, no local command and no
variables, a square PNG logo, a byte-identical `LICENSE`, and no
credential-shaped text in any file (AgentKit keys, bearer tokens, private
keys, GitHub, `sk-`, AWS, JWT and Slack token shapes). Malformed JSON or a
value of the wrong type is reported as a problem, never thrown.

Each allowed field is attributed in the script to where it comes from:

| Fields | Source |
| --- | --- |
| `plugin.json`: `name`, `description`, `version`, `author`, `homepage`, `repository`, `license`, `keywords`, `logo`, `rules`, `agents`, `skills`, `commands`, `hooks`, `mcpServers`, `variables` | Plugin reference |
| `plugin.json`: `displayName`, `category`, `tags`, `minClientVersions` | Not in the reference; observed in every hosted-service listing under `third_party/*` in `cursor/plugins` (for example `third_party/ahrefs/.cursor-plugin/plugin.json`) |
| `marketplace.json`: `name`, `owner`, `plugins`, `metadata` (`description`, `version`, `pluginRoot`) | Plugin reference |
| Marketplace entry: `name`, `source`, `description`, `version`, `author`, `homepage`, `repository`, `license`, `keywords`, `logo`, `category`, `tags`, `skills`, `rules`, `agents`, `commands`, `hooks`, `mcpServers`, `variables` | Plugin reference |
| Marketplace entry: `minClientVersions` (keys such as `cursor`, `grokbot`, `sand`) | Not in the reference; observed on entries of the `cursor/plugins` root `.cursor-plugin/marketplace.json` |

Any other field is refused as unknown. The unit test also keeps
the README's tool list equal to the hosted server's `REMOTE_TOOLS` and the
skill free of local-only tools and steps. The marketplace publishes no JSON
Schema under a licence, so the rules are written out in the script rather than
vendored.

## Sources

Read on 2026-12-15 (UTC). These pages carry no publication date unless noted;
recheck them before submitting.

| Topic | Source |
| --- | --- |
| Submission form (Grok Bot and Cursor targets, logo, testing attestation, publisher terms) | <https://grok.com/marketplace/submit-a-plugin> (the issue's `x.ai/bot/marketplace/submit-a-plugin` redirects here) |
| Plugin manifest, `mcp.json`, components, `marketplace.json`, review checklist | <https://docs.grok.com/build/agents-window/reference/plugins> (`cursor.com/docs/reference/plugins` redirects here) |
| Remote MCP config, OAuth (PKCE, RFC 9728, DCR, static client), redirect URIs | <https://docs.grok.com/build/agents-window/mcp> |
| Grok Bot MCP support (Streamable HTTP, OAuth 2.1 with DCR or CIMD, tools, no prompts) | <https://docs.grok.com/grok-bot/mcp> |
| Publisher terms | <https://cursor.com/marketplace-publisher-terms>, last updated 2026-05-06 |
| Real listings for hosted MCP services (`type: "http"`, `displayName`, `category: "integrations"`, `tags`, `minClientVersions`) and marketplace entries with `minClientVersions` keys `cursor`, `grokbot`, `sand` | `third_party/*` and `.cursor-plugin/marketplace.json` in <https://github.com/cursor/plugins> |
| Revoking an AgentKit grant (**Account → Connected apps**), grant lifetime | [apps/cloud/README.md](../apps/cloud/README.md), "Client configuration" |
| Grok Build marketplace (terminal agent, a separate catalog) | <https://grok.com/news/grok-plugin-marketplace>, 2026-06-11; <https://github.com/xai-org/plugin-marketplace> |

Not publicly documented, as of that date: a pixel size for the logo (the form
asks only for "a square SVG or PNG on a background plate"); the list of
allowed `category` values; review criteria beyond the checklist, and review
time; which branch of a submitted repository the marketplace tracks; the
meaning of `minClientVersions` for third-party plugins; whether Cursor's own
plugin host accepts CIMD (the Grok Bot page says it does; the Cursor MCP page
names only DCR and static clients).

## Decisions

- **One package for both hosts.** The submission form lists Grok Bot and
  Cursor as targets of one submission, and entries in the `cursor/plugins`
  marketplace file set `minClientVersions` per host with `cursor` and
  `grokbot` keys, so one listing serves both. A second package would only
  duplicate this one.
- **The `.cursor-plugin/plugin.json` format, not a root Agent Plugins
  `plugin.json`.** The reference lists `logo` for it, Cursor's own listings
  add `displayName` there, and the repository root `plugin.json` is already
  the Codex stdio package.
- **A separate folder, not a second manifest in `plugins/ak-render/`.** The
  Claude plugin pins an npm version and its skill drives the local CLI; the
  remote skill returns links instead of files. Mixing them would make both
  skills wrong for one host.
- **`type: "http"`**, as every hosted-service listing in Cursor's own
  marketplace uses, rather than the Agent Plugins `streamable-http`, which
  the plugin reference does not show for this format.
- **No headers, no `auth` block, no variables.** The server's RFC 9728
  metadata names `https://agentkit.best` as its authorization server, whose
  metadata (read 2026-12-15) offers a `registration_endpoint` (DCR),
  `client_id_metadata_document_supported: true`, PKCE `S256` and public
  clients. The host registers itself, so the package carries no client id,
  secret or token, and nothing a user must paste.
- **`minClientVersions` left out.** Cursor's own connectors set
  `cursor: 3.13.0`, but no page says what that version guarantees or which
  Grok Bot version matches. Add it only once the owner's host test shows a
  version that fails.
- **`category: "integrations"`**, the value Cursor's own hosted-service
  listings use; the allowed values are not published.
- **Grok Build (the terminal agent) is out of scope.** Its catalog is a pull
  request to `xai-org/plugin-marketplace`, it reads Claude Code marketplaces
  without configuration, and so it can already install `plugins/ak-render/`.

## Owner decision before submitting: paid backend access

Publisher terms §3.1 (2026-05-06): the publisher "will not charge Users any
fees, whether directly or indirectly" for using the plugin through the
marketplace. AK Render's `validate`, `render` and the other compiling tools
need an AgentKit account with an Engineer or Marketing kit; only the discovery
tools (`catalog`, `search-catalog`, `describe`, `recipes`, `recipe`, `themes`
and the icon and motion lookups) are free. Many listed connectors front paid
services, but the terms do not say how they read that clause. Options:

1. Ask the marketplace (the address in the terms) whether a plugin for a
   service that needs a paid account is acceptable, and submit only on a yes.
2. Offer a free AgentKit tier that can render, so the plugin itself costs
   nothing, and submit.
3. Do not list the plugin; keep the remote endpoint for manual MCP setup.

**Decision (2026-12-16): option 2.** Any AgentKit account can render through
the plugin for free: the issuer admits every account for this resource and
lists its kits in `ak_kits`; the Worker gives an empty list `render` only, at
10 calls a minute, with one-hour links (see [apps/cloud/README.md](../apps/cloud/README.md)).
Share links and higher limits stay with the kits, which users buy outside the
plugin.

## Owner test before submitting

The marketplace asks the publisher to attest "I've tested it locally and in
the app". Use a fresh test account, never production credentials in a shared
place, and record the evidence (no tokens) on the tracking issue:

1. Merge the package to `main` and run `pnpm plugin:cursor:check` there.
2. Cursor: copy `plugins/ak-render-cursor/` to `~/.cursor/plugins/local/ak-render`
   and restart Cursor. Grok Bot: add the same server URL as a custom connector
   if local plugins are not offered there.
3. Sign in when asked. Check the AgentKit consent screen names the
   `ak-render:render` and `ak-render:share` scopes, and that the redirect
   (`https://www.cursor.com/agents/mcp/oauth/callback` on the web,
   `http://localhost:8787/callback` on desktop) is accepted.
4. Run `catalog → describe → validate → render` with the README's three
   prompts; open each `artifactUrl` and confirm a complete page.
5. Failure cases: an invalid spec (diagnostic with a path, no page), an account
   without a kit (the grant is refused or the tool answers
   `ENTITLEMENT_INACTIVE`), a second account cannot reach or revoke the first
   account's pages beyond the links it was given (the artifact rules are in
   [apps/cloud/README.md](../apps/cloud/README.md)), an expired link (410).
6. Disconnect the plugin in the host. Expect: the next tool call that needs
   an account asks to sign in again. The AgentKit grant still exists and is
   still listed under **Account → Connected apps** on agentkit.best.
7. Sign in again, then revoke the app under **Account → Connected apps** on
   agentkit.best. Expect: the host's next refresh is refused
   (`invalid_grant`), so once the last access token expires (within an hour)
   every account tool asks to sign in again. A grant refreshes for up to 365
   days, so disconnecting alone is not revocation
   ([apps/cloud/README.md](../apps/cloud/README.md), "Client configuration").
8. Take screenshots of a rendered decision memo, dashboard and code review for
   the listing.

## Submit

Submission is an owner action. Use the long-term owner account and
organization; never describe the plugin as listed before the marketplace says
so.

1. Open <https://grok.com/marketplace/submit-a-plugin> (also reached from
   `cursor.com/marketplace/publish`) while signed in.
2. **Organization:** first and last name, work email, organization
   `bestagentkits`, organization handle `bestagentkits`.
3. **Plugin:** submit the public repository
   `https://github.com/bestagentkits/ak-render` (the marketplace reads
   `.cursor-plugin/marketplace.json` at its root). Logo URL:
   `https://raw.githubusercontent.com/bestagentkits/ak-render/main/plugins/ak-render-cursor/assets/logo.png`.
   Website: `https://render.agentkit.best`. Listed in: **Grok Bot** and
   **Cursor**.
4. **What it does:** "AK Render turns reports, dashboards, decision memos and
   reviews into one polished, self-contained HTML page. The agent writes a
   short YAML Page Spec; AK Render validates it and compiles it on a hosted
   server, then returns a link that lives one hour, or 30 days as a share link.
   No raw HTML, CSS or JavaScript can enter a page. Sign-in is OAuth with a
   free AgentKit account."
5. **How to test it:** "Install, sign in with the reviewer AgentKit account
   when prompted, then ask: 'Turn these quarterly metrics into a dashboard
   page: revenue $1.2M (up 8%), churn 2.1%, NPS 54, new customers 310.' The
   agent calls validate and render and replies with a link; open it to see the
   page." Give the reviewer account's credentials only through the channel the
   marketplace provides, never in this repository or an issue.
6. Tick the testing attestation only after the owner test above passed, agree
   to the publisher terms, and click **Submit plugin**.
7. Record the submission date and status on the tracking issue. After a
   release, bump the manifest version (see
   [release-policy.md](./release-policy.md)); whether the marketplace re-reads
   the repository or needs a new submission is not documented, so check the
   listing after the first release.
