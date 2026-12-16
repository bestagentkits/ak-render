# AK Render for Cursor and Grok Bot

AK Render turns reports, dashboards, decision memos, code reviews and
architecture reviews into one polished, self-contained HTML page. The agent
writes a short YAML Page Spec that describes what the page says; AK Render
validates it, points at any mistake by its exact path, and compiles it into a
page whose layout, colour, typography, charts and accessibility come from the
compiler and a typed theme. The agent never hand-writes HTML, CSS or
JavaScript, and the spec has no field that could inject them.

This plugin uses the hosted AK Render server, so nothing needs to be installed:
no Node.js, no npm, no local process.

## What the plugin contains

| Component | What it does |
| --- | --- |
| Remote MCP server `ak-render` | Streamable HTTP at `https://render.agentkit.best/mcp`. Serves `catalog`, `search-catalog`, `describe`, `search-icons`, `describe-icon`, `icon-packs`, `motions`, `recipes`, `recipe`, `validate`, `repair`, `patch`, `audit-motion`, `audit-ui`, `compose`, `publish`, `render`, `themes`, `artifact-export` and `destination`. |
| Skill `ak-render` | Teaches the agent the loop: brief, Page Spec, validate, render, link. |

There are no rules, hooks, commands, agents, variables or local servers.

## Sign in and access

The first tool call that needs an account opens the AgentKit sign-in
(OAuth 2.1 with PKCE). The plugin holds no API key, client secret or header:
the client registers itself with the AgentKit authorization server, which the
server names in its protected-resource metadata
(`https://render.agentkit.best/.well-known/oauth-protected-resource/mcp`).

- `catalog`, `search-catalog`, `describe`, `search-icons`, `describe-icon`,
  `icon-packs`, `motions`, `recipes`, `recipe` and `themes` work without an
  account.
- `validate`, `render` and every other tool that compiles a page work with a
  free AgentKit account, up to 10 calls a minute, and return one-hour links.
- Share links (30 days) and the higher limits need an AgentKit Engineer or
  Marketing kit. The plugin itself is free.
- An access token lasts one hour and is refreshed on its own. The AgentKit
  grant behind it slides: each refresh extends it, up to 365 days.

### Disconnect and revoke

These are two separate steps:

1. **Disconnect in the host.** Removing or disconnecting the plugin in Cursor
   or Grok Bot deletes the tokens the host keeps on your device. It does not
   end the grant at AgentKit.
2. **Revoke at AgentKit.** Sign in at <https://agentkit.best> and open
   **Account → Connected apps**, then revoke the app. The refresh token stops
   working at once, and the last access token the host already holds expires
   within an hour.

## Try it

1. "Turn these quarterly metrics into a dashboard page: revenue $1.2M (up 8%),
   churn 2.1%, NPS 54, new customers 310."
2. "Write a decision memo page for moving our API to the new gateway: the
   options, the trade-offs and the decision."
3. "Make a code review page for this diff: summary, findings by severity and
   the follow-up checklist."

The agent validates the spec, fixes every diagnostic, renders the page and
replies with its link.

## What is sent, what is stored, and privacy

- **What is sent:** the Page Spec the agent writes, to
  `https://render.agentkit.best/mcp`. The spec contains only what the
  conversation put in it.
- **What is stored:** the rendered page, behind a link that lives for one hour,
  or for 30 days when you ask for a share link. Pages are stored per account;
  a link that was never issued, was revoked or has expired answers 404 or 410.
- **What the page does:** it contains no scripts, styles or frames from the
  conversation, and it makes no network request once opened unless its spec
  explicitly allows remote images or media.
- **What it never does:** send, post or email pages anywhere, or edit files on
  your computer.
- Privacy policy: <https://agentkit.best/privacy>
- Terms of service: <https://agentkit.best/terms>

## Output guarantees

- **Deterministic:** the same spec and compiler version produce identical bytes.
- **Safe input:** spec input is treated as untrusted. Raw HTML, CSS, JavaScript,
  iframes and `javascript:` links are rejected at validation.
- **Readable everywhere:** pages read fully without JavaScript, with reduced
  motion and in print.

## Prefer local?

The open-source compiler [`@bestagentkits/render`](https://www.npmjs.com/package/@bestagentkits/render)
runs the same tools on your machine with no account: add
`{"command": "npx", "args": ["-y", "@bestagentkits/render", "mcp"]}` as an MCP
server instead of installing this plugin.

## Support

- Documentation and source: <https://github.com/bestagentkits/ak-render>
- Issues: <https://github.com/bestagentkits/ak-render/issues>
- Security reports: use private vulnerability reporting, as described in
  <https://github.com/bestagentkits/ak-render/blob/main/SECURITY.md>
- Website: <https://render.agentkit.best>

## License

MIT. See [LICENSE](LICENSE).
