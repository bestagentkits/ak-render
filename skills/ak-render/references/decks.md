# Slide decks

A deck is a separate document, not a page: `kind: deck`, `version: 1`, and
`slides` in place of `blocks`. Each slide names a `layout`, and each of its
`objects` names a `type` and the `slot` it fills. The CLI and a local server
take decks; the hosted server doesn't.

```yaml
kind: deck
version: 1
meta: { title: Q3 review, lang: en }
theme: executive-report
slides:
  - id: open
    layout: cover
    objects:
      - { type: text, slot: title, text: Q3 review }
  - id: revenue
    layout: chart
    notes: Pause on the third quarter.
    sources: [{ ref: finance export, label: Finance }]
    objects:
      - { type: text, slot: title, text: Revenue grew }
      - id: revenue-chart
        type: chart
        slot: chart
        chart: column
        alt: Revenue rose from 12 to 18
        categories: [Q2, Q3]
        series: [{ name: Revenue, values: [12, 18] }]
      - { type: text, slot: caption, text: USD thousands }
```

## Layouts and objects

| `layout` | Slots |
| --- | --- |
| `cover` | kicker, title, subtitle, footer |
| `section` | kicker, title, subtitle |
| `agenda` | title, body |
| `title-content` | title, body |
| `comparison` | title, left, right |
| `quote` | quote, attribution |
| `image-story` | title, body, media |
| `kpi` | title, metrics, body |
| `chart` | title, chart, caption |
| `architecture` | title, diagram |
| `process` | title, steps, body |
| `roadmap` | title, phases |
| `closing` | title, subtitle, body |
| `blank` | none: place objects with `frame` |

Objects are `text` (`text` or `items`), `image`, `shape`, `table` (`columns`,
`rows`), `chart` and `block`. `describe` with `type: deck` gives every field.

- A deck chart is `chart: column|bar|line|area|pie|doughnut` with `categories`
  and `series: [{name, values}]`. It is not the page block: no `kind`, `labels`
  or `series[].label`.
- `type: block` puts a page block on a slide, for example
  `{ type: block, slot: body, block: { type: kpi, items: [...] } }`. Page
  `chart`, `image`, `calendar` and `dialog` blocks are refused.

## Draft from a report

`compose` with `intent: deck-outline` and
`content: { report: "<markdown>", durationMinutes: 10 }` returns a deck with timings, speaker notes and sources. It excerpts and never
rewrites, and a warning counts what was left out. Over MCP pass
`dryRun: true` to get the spec without writing a file.

## Check, edit, deliver

1. `validate` takes the deck. `audit-ui` adds a static review: missing
   alternative text, figures with no source, text fit. `repair` and
   `audit-motion` don't take decks.
2. Edit by id with `patch`:
   `/slides/@revenue/objects/@revenue-chart/series/0/values/1`.
3. `render` compiles the player. `export` writes `pptx`, `pdf` or `png` (a
   tool on a local server where it is listed, else the CLI command); `pdf` and
   `png` need a local browser.

Content that would be cut off is refused, not shrunk: shorten it or split the
slide. In PowerPoint, text, table, shape, chart and image objects stay
editable, and a `block` object with no PowerPoint form (a `kpi`, for example)
stops the export.
