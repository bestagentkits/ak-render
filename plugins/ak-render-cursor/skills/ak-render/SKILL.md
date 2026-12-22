---
name: ak-render
description: Build a polished HTML report, dashboard, decision memo, code review or architecture review page with the hosted AK Render MCP server. Write a short YAML Page Spec, validate it, and render it to one self-contained HTML page behind an expiring link instead of hand-writing HTML, CSS or JavaScript. Use when the user asks for an HTML report, a status or incident report, a KPI dashboard, a review page, or a shareable page that presents results already in the conversation; not for images, video, audio or slide decks.
---

# AK Render (hosted)

AK Render compiles a YAML or JSON **Page Spec** into one deterministic,
self-contained HTML page. You describe what the page says; the compiler owns
layout, colour, typography, accessibility and security.

This plugin connects to the hosted server at `https://render.agentkit.best/mcp`.
Nothing is installed on the user's machine. The first call that needs an
account asks the user to sign in to AgentKit; `validate`, `render` and the
other tools that compile a spec need an active AgentKit entitlement, while
`catalog`, `search-catalog`, `describe`, `recipes`, `recipe` and `themes`
work without one.

## The loop: brief → spec → validate → render → link

1. **Start from a recipe when one fits.** `recipes` lists them and
   `recipe <name>` returns a starter spec. Good starters:

   | Brief | Recipe |
   | --- | --- |
   | Report, recap, postmortem | `research-report`, `incident-report`, `release-recap` |
   | KPI or service dashboard | `dashboard` |
   | Decision or architecture review | `decision-memo`, `architecture-review` |

   For a one-call page from typed content, `compose` builds the whole spec;
   pass `dryRun: true` to get the spec back for edits.

2. **Find and describe only the blocks you need.** Call `search-catalog` with a
   few words, then `describe` with only the block types you plan to use
   (several at once with `types`, `compact: true` for the short form).

3. **Write the spec.** Every number, date, name and finding must come from the
   conversation, the repository or tool output. If a value is unknown, leave
   the block out or ask; never fill it with a guess.

4. **Validate and fix.** `validate` answers `{ ok, diagnostics[] }`. Each
   diagnostic has a stable `code` and a JSON `path` such as `$.blocks[0].titl`.
   Fix each one at its path and validate again until `ok` is `true`. `repair`
   applies the safe fixes for you.

5. **Render.** `render` stores the page and returns a short summary with an
   `artifactUrl` that lives for one hour. Pass `share: true` only when the user
   wants a link to hand to other people; a share link lives for 30 days. The
   HTML never comes back into the conversation, so don't ask for it.

6. **Report the result.** Check that `title` is right and `warnings` is empty
   (fix the spec and render again for each warning), then give the user the
   link and when it expires. For a later change, send `patch` operations
   (paths like `/blocks/@<id>/title`) instead of rewriting the spec.
   `artifact-export` turns an `artifactUrl` into signed download links for
   the HTML, a PNG or a PDF.

## Rules

- **No raw HTML, CSS or JS.** The spec has no field for them; keys such as
  `rawHTML`, `iframe`, `srcdoc` or `script` are rejected. If the user asks for
  a script tag or custom code, say AK Render cannot include it and offer the
  supported blocks.
- **Keep the page offline.** `policy.network` defaults to `deny`; only opt in
  when the user asks for remote images or media.
- **Choose a theme by name.** List them with `themes` and set `theme.preset`;
  don't restyle the page.
- **Links only.** AK Render does not post, email or send pages anywhere. It
  returns a link; the user decides where it goes.
- **If sign-in fails or the account has no entitlement,** tell the user what
  the tool said. Don't fall back to hand-written HTML.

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

## Slide decks

For a talk, `compose` with `intent: deck-outline` and
`content: {reportFile, durationMinutes}` (MCP: `report` as text) drafts a deck
(`kind: deck`) with timings, speaker notes and sources. Read
`describe deck-outline` and `describe deck` first, and the warning that counts
what was left out. Edit by id with `patch` or `document`
(`/slides/@<slide>/objects/@<object>`), then render with
`ak-render talk.yaml --out talk.html`.
