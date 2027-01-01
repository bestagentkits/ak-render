---
name: ak-render
description: Show a plan, report, recap, diff review, dashboard, explainer, or comparison as one polished offline HTML page, using the AK Render MCP tools. Write a short YAML Page Spec instead of hand-writing HTML, CSS, or JavaScript. Use when the user asks for an HTML report, a visual or shareable page, a status update, a code-review summary, a KPI dashboard, a timeline or a risk review, or when a long result reads better as a page than as chat text.
---

# AK Render over MCP

AK Render compiles a short YAML or JSON **Page Spec** into one deterministic,
self-contained HTML page with no network requests. You describe what the page
says. The compiler owns layout, colour, typography, motion, accessibility and
security. Use the tools of this server; you don't need a shell.

## The loop

1. **Find blocks.** `search-catalog` with a few words, or `catalog` with a
   `category`.
2. **Describe only what you use:** `describe` with `types` and
   `compact: true`.
3. **Write the spec.** Start from `recipe` when one fits
   ([recipes](references/recipes.md)). Give blocks you may edit an `id`.
4. **`validate`**, and fix every diagnostic by its JSON path
   ([common mistakes](references/errors.md)). `repair` applies the safe fixes.
5. **`render`** (or `publish`, which validates, compiles, audits and verifies
   in one call). Never ask for the HTML back.
6. **Edit with `patch`**, not by rewriting ([patch](references/patch.md)).

For an investment report or a news digest, `compose` builds the page from typed
content in one call; get its schema with `describe` and `intent`. For numbers,
read [charts](references/charts.md) before choosing a `kind`.

## Slide decks

A talk is a deck (`kind: deck`, slides instead of blocks), not a page, and only
a local server takes one. Start with `describe` and `type: deck`; `compose` with
`intent: deck-outline` drafts one from a report. Read
[decks](references/decks.md) first: deck charts and layouts differ from the page
blocks.

## Minimal spec

```yaml
version: 1
meta:
  title: Migration plan
theme:
  preset: editorial
blocks:
  - type: hero
    title: Migration plan
    description: Move the public API to the new gateway without downtime.
  - type: section
    title: Steps
    blocks:
      - type: steps
        id: steps
        items:
          - title: Mirror traffic
            text: Send a copy of production requests to the new gateway.
          - title: Switch reads
            text: Route read endpoints once error rates match.
```

## Themes

Call `themes` for each preset's mood, best use, fonts and colours, and pass
`name` for one in full. Quick choices: `editorial` (default, prose),
`executive-report`, `data-console` (dashboards), `terminal-mono` (incidents),
`blueprint` (architecture). Full table: [themes](references/themes.md).

## Rules

- Root fields are `version`, `meta`, `theme`, `policy`, `state`, `datasets`,
  `assets`, `blocks`. A block names its type with `type`.
- Set `meta.locale` (`content.locale` in `compose`) to the language of the
  text. For `vi` the server writes its own headings and labels in Vietnamese.
- Link inside a page with `#<section id>`; only a `section` (or a reference
  entry, `#ref-<id>`) can be a target. The quick audit reports a `#` link with
  no target, and a strict `publish` refuses it.
- No raw HTML, CSS or JS exists in the spec. Don't look for an escape hatch.
- Never invent a number, date, name or finding. Leave the block out or ask.
- The page stays offline. Allow remote media only when the user asks.
- Put numbers that several blocks show in `datasets` and bind with `dataRef`.
- Say the page is done only after a successful `render` or `publish` reply.

{{surface}}
