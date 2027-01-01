# Compose a page from an intent

`compose` is a shortcut in front of the Page Spec. For a known page kind, the
agent writes only the content in typed slots. AK Render checks the slots,
expands them into an ordinary Page Spec made of existing blocks, and compiles
it with the same `compile()` that `render` uses. There is no catalog lookup, no
block contract to read and no layout to choose.

The spec comes back too. When the page needs something the intent does not
cover, keep editing that spec with the full block vocabulary and `render` it as
usual.

## When to use it

- The page matches an intent: list them with `ak-render compose intents`.
- You want a good default page in one call and few retries.

Write a Page Spec directly when no intent fits or when you need full control
over block choice and order. Compose is additive: `render`, `validate` and the
Page Spec are unchanged.

## CLI

```bash
ak-render compose intents --json          # intents, summaries, content schemas
ak-render compose input.yaml --out page.html --spec-out page.yaml
ak-render compose input.yaml --dry-run    # print the expanded spec, compile nothing
ak-render compose - --json < input.yaml   # read stdin, print a JSON summary
ak-render compose input.yaml --theme editorial --out page.html   # override the theme
```

The spec (`--spec-out`) and the page cannot both go to standard output; that is
refused before anything is written, so give one of them a file.

`--json` prints `ok`, `diagnostics` and the render summary (`bytes`, `hash`,
`title`, `theme`, `nodes`, `warnings`), or the spec on a dry run. Without
`--out` the HTML goes to stdout, and `--json` prints the summary alone. When
`--out` is standard output (`/dev/stdout`), the summary goes to stderr, so
nothing follows the page. A failed input exits 1 with diagnostics; an
unreadable file exits 2.

## Input

```yaml
intent: investment-report
theme: executive-report     # optional; each intent has a default
content:
  title: Northwind Robotics Series B
  thesis:
    summary: Lowest cost per pick in the segment. We recommend leading the round.
    recommendation: invest
```

Only `intent`, `content` and `theme` are allowed at the top level. Every slot
is checked before anything is expanded, and each problem is a diagnostic with
the JSON path of the offending value, such as `content.scenarios.items[1].values`.
Unknown fields are errors that list the expected ones; nothing is silently
dropped. Each text slot's length cap is read from the block prop it fills, so
an input the schema accepts expands cleanly. An unknown theme is reported at
`theme`, on a dry run too.

A complete example is
[`fixtures/compose/investment-report.input.yaml`](../fixtures/compose/investment-report.input.yaml),
and the spec it expands to is
[`investment-report.spec.yaml`](../fixtures/compose/investment-report.spec.yaml).

## Intent: `investment-report`

Default theme `executive-report`. Only `title` and `thesis.summary` are
required; every other section appears only when its slot is filled.

| Slot | Shape | Becomes |
| --- | --- | --- |
| `title`, `subtitle`, `eyebrow` | strings | `hero` (eyebrow defaults to "Investment report") |
| `locale` | BCP 47 tag, e.g. `vi` | `meta.locale`; headings and labels compose writes are Vietnamese for `vi`, English for any other tag |
| `highlights` | up to 8 `{text}` | a numbered "Highlights" `digest-list` under the hero |
| `facts` | up to 12 `{label, value}` | `key-value` sidebar beside the thesis |
| `thesis` | `{summary, recommendation?, points?}` | `callout` titled "Recommendation: Invest", plus a "Why" `list` |
| `metrics` | up to 8 `{label, value, delta?, trend?, good?, caption?}` | `kpi` |
| `scenarios` | `{title?, metric?, format?, periods, items}` | `section` with a line `chart` and a `data-table` over shared datasets |
| `risks` | up to 12 `{area, impact, likelihood, mitigation?}` | `risk-matrix` |
| `milestones` | up to 12 `{when, title, text?}` | `timeline` |
| `sources` | up to 20 `{title, href?, authors?, publisher?, year?, note?, kind?}` | `references` |
| `currency` | ISO code | currency of scenario values when `format: currency` |

Both intents write a few words themselves ("Why", "Risks", "Highlights", "In brief",
"Takeaways"), including the labels on claims. Compose writes them in Vietnamese
or in English only: set `locale: vi` with Vietnamese content, and expect English
labels for every other language. `compose` and `validate` warn when the text
reads as Vietnamese but the page language is not. Text you write is never
translated.

`recommendation` is one of `invest`, `pass`, `hold`, `watch`, `buy`, `sell`.
`pass` and `sell` use a warning tone; the rest use info.

### Scenarios

`periods` holds 2 to 24 distinct labels of at most 24 characters. Each of the 1 to 6 `items` has a unique
`name`, exactly one number per period in `values`, and optional `probability`
(0 to 1) and `note`. Values stay within ±10^15. `format` is `number`, `integer`,
`compact`, `currency` or `percent`; with `percent`, values are whole percents
(20 means 20%), while `probability` stays a 0 to 1 share. The chart and the summary table read the same data, so they cannot
disagree. When every item has a probability and they do not sum to 1, compose
warns but still builds the page.

## Intent: `news-digest`

Default theme `newspaper`. A newspaper-style front page from an issue and an
ordered list of stories. Only `issue.name` and one story with a `title` are
required.

```yaml
intent: news-digest
content:
  issue: { name: The Agent Ledger, number: No. 148, date: '2026-12-14' }
  stories:
    - title: Open model labs converge on a shared evaluation format
      url: https://news.example.com/shared-eval
      publishedAt: '2026-12-13'
      source: Example News
      prominence: lead
      summary: Five labs agreed on one result schema.
      sources: [eval-spec]
      engagement:
        - { platform: hackernews, basis: reported, likes: 812, replies: 341 }
    - { title: Protocol group freezes the next revision, prominence: brief, publishedAt: '2026-12-10' }
  sources:
    - { id: eval-spec, title: Shared evaluation result schema v1, url: 'https://spec.example.org/eval/v1' }
```

The expanded example with fifteen stories, 21 sources, topic sections,
insights, a dataset and engagement from eight platforms is
[`fixtures/compose/news-digest.input.yaml`](../fixtures/compose/news-digest.input.yaml);
it expands to [`news-digest.spec.yaml`](../fixtures/compose/news-digest.spec.yaml)
and is in the gallery as `compose-news-digest.html`.

| Slot | Shape | Becomes |
| --- | --- | --- |
| `issue` | `{name, date?, number?, edition?, tagline?, description?, note?}` | `publication-header` (the masthead and page h1); `note` on a dark band under it |
| `highlights` | up to 8 `{text, story?}` | a numbered "Highlights" `digest-list` in the front-page `rail` |
| `sections` | up to 12 `{title, description?}` | topic order; masthead navigation; one `section` per topic with standard stories |
| `stories` | 1 to 40, in editorial order | `story` blocks and briefs, placed by `prominence` (below) |
| `locale` | BCP 47 tag, e.g. `vi` | `meta.locale`; the words compose writes are Vietnamese for `vi`, English otherwise |
| `insights` | up to 12 `{text, basis, sources?}` | a "Takeaways" `list` on the front page, in the column that keeps the columns even, each item badged |
| `datasets` | up to 6 `{id, title, description?, columns, rows, chart?, sources?}` | a "By the numbers" section: a `chart`, a `data-table`, or both, over one shared dataset |
| `sources` | up to 60 `{id, title, url?, publisher?, author?, publishedAt?, note?, kind?}` | numbered `references`; stories cite them by id |

A story is `{id?, title, url?, publishedAt?, source?, author?, section?,
prominence?, summary?, body?, image?, sources?, engagement?, why?, caveat?,
status?, figures?, compare?, quote?, signals?}`.

### Meaning, not placement

The author states what a story is; the compiler places it.

- `prominence: lead` is the front-page lead (at most 2; a second lead joins
  the lead column at feature size), `top` a front-page column story (at most
  6), `brief` an entry in the "In brief" rail (its `summary` at most 300
  characters), and `standard` a story in its topic section.
- Unmarked stories fill the front page in order: the first becomes the lead
  when no story is marked lead, the next three become top stories when none is
  marked top, and the rest are standard. With no lead at all, the first top
  story heads the page.
- The composer balances the front-page columns from the content's length,
  deterministically: top stories keep their order, but the first ones may run
  under the lead and the last may close the rail under the briefs, and the
  takeaways go to the column that keeps the three columns (and, on a tablet,
  the lead and secondary columns) closest in length. A hand-written
  `editorial-layout` of stories gets the same correction when its lead column is
  far shorter than the second one.
- Standard stories group under their `section`, in the order of `sections`,
  then of first use; stories with no section go under "More stories". Two
  stories in a topic share a row, three or more run three across, except four,
  which pair up rather than leave one alone.
- Desktop, tablet and phone placement, type scale and whitespace come from the
  `editorial-layout` and the theme's recipes. One story renders as a lone
  lead; a missing image, summary or engagement simply leaves its line out.

### Sources and assessments

The composer writes no prose of its own. Headlines, summaries and bodies are
the author's text, shown as supplied; `publishedAt` and `asOf` are shown as
written and never reformatted, and every `url` is kept as the headline or
source link.

- **Source assertions** are what a cited source says: a story's `sources`
  become numbered links (`[3]`) to the matching entry in the source list,
  through the `story` block's `cites` prop. Every id must name an entry in
  `sources`, or compose reports the path.
- **Editorial assessments** are the editors' own judgement. Each insight
  says which it is: `basis: sourced` must cite at least one source and is
  badged "Sourced" followed by its source numbers as links (the `list`
  item's `cites`); `basis: assessment` is badged "Assessment" and cites
  nothing. A dataset's `sources` line links its numbers the same way (the
  `text` block's `cites`), so every source number on the page is a link.
- A cited id may appear once per list: a repeat is refused at its path
  (`uniqueItems` in the schema).

### Highlights and the editors' note

- `highlights` are the points a reader gets first, at most 200 characters each,
  numbered in the order given. In `news-digest`, `story` names the story a
  point links to: its `id`, or `story-N` for the Nth story of the input. A
  name that matches no story, or a brief (which has no headline), is an error at
  its path. They sit in a column before the lead; the other front-page stories
  then run under the lead, and the briefs, with any last top stories, stay in
  the right column. With no story to head a front page, the list stands alone.
- `issue.note` is a short word from the editors (at most 600 characters), set
  on a dark band under the masthead.

Compose writes neither: both are the author's text, shown as supplied.

### Why, caveat, status and source kind

These say what the text alone does not. Each is the author's statement: compose
never infers one from wording.

- `why` is why the story matters (inline text, at most 600 characters) and
  `caveat` is a limit or doubt (at most 400). Both show under the story body.
- `status` is 1 to 3 different labels: `new`, `updated`, `developing`,
  `unconfirmed`, `rumor`, `vendor-reported`, `corrected`, `beta` or
  `deprecated`. They show as text labels under the headline.
- A source's `kind` is `official`, `press`, `community` or `research`. The
  source list shows it, and a story that cites the source shows a chip with its
  number, name and kind in place of the bare number.

A brief shows only its headline and summary, so `why`, `caveat` or `status` on
one is an error at its path; give the story a higher `prominence` to keep them.
The same four fields work on hand-written `story`, `card` and `card-grid` items
and `references` items (`kind`), with labels in the page language.

### Figures, comparison, quote and signals

A story can carry the evidence next to its text. Compose shows it under the
summary in this order and computes nothing from it:

- `figures`: 1 to 6 `{label, value}`, both text as the source states them. They
  become a `stats` block.
- `compare`: `{title, unit?, items: [{label, value}], highlight?}` with 2 to 12
  items and numeric values. It becomes a bar chart titled `title (unit)`.
  `highlight` names the item to draw in the accent; a name that matches no item,
  or a label given twice, is an error at its path.
- `quote`: `{text, attribution}`. The attribution is required.
- `signals`: 1 to 4 `{source, value, unit?, basis}` with `basis` `reported` or
  `inferred`, such as points on a forum. Each shows with its own source and
  basis, and counts from different sources are never added or compared. The
  number prints as written (below).

A signal value, and the value of a ranked `digest-list` item, prints with every
digit, grouped in the page language (`1,554`, `0.000000005`), while that takes 12
characters or fewer, sign and marks included. A longer one of a thousand or more
is compacted (`1.2T`); a longer smaller one keeps three significant digits, in
exponent form (`1e-15`) when that is still too long. A value that is not zero
never prints as zero.

A brief takes none of them. A hand-written `story` takes the same `signals`, and
holds its figures, chart, quote or table in `blocks` (at most four of `chart`,
`stats`, `kpi`, `data-table`, `benchmark-comparison`, `quote`, `image`,
`callout` and `text`). A `chart` takes `highlight`, the name of a series or
category.

### Story ids

`id` is a lasting id: a link to `#<id>` reaches the story's headline. It uses
lowercase letters, digits and hyphens, does not start with a hyphen, and is at
most 48 characters.
Compose refuses, at `content.stories[i].id`, a duplicate, an id it gives its
own blocks (such as `masthead`, `note`, `highlights`, `sources`, `takeaways` or
`story-3`), an id that starts with `ref-` or `ak-`, and `<id>-title` of another
story or block, which its headline already takes. A brief has no headline of its
own to link to.

An input that uses none of `highlights`, `issue.note`, `id`, `why`, `caveat`,
`status`, `figures`, `compare`, `quote`, `signals` or a source `kind` expands
exactly as before, with positional ids (`story-1`, `story-2`). Once it
uses any of them, a story with no `id` gets one from its `url`, or its title
when it has none, so adding or reordering stories does not move it. Changing
that url or title changes the id: set `id` on any story other pages link to.

### Engagement

`engagement` holds at most one observation per platform per story: the
platform, `basis` (`reported` when the platform showed the count, `inferred`
when the author estimated it), and any of `views`, `likes`, `reposts` and
`replies` (points on Hacker News and Reddit are `likes`; comments are
`replies`). `platform: other` needs `platformName` (e.g. `Substack`): each
named platform is its own table, so two unnamed sites are never ranked
together. Counts are never added, compared or ranked across platforms.
"Reader engagement" lists each platform on its own, ranked by that platform's
leading count (views on X, YouTube, Threads and LinkedIn; likes or points
elsewhere) in the platform's own nouns. An inferred count reads "≈42k views"
and "inferred"; a story without the leading count stays unranked. A story's
meta line shows its date and its first observation when they fit.

### Datasets

`columns` are `{key, label?, type?}` with `type` `text`, `number`, `percent`
or `date`; `rows` are objects keyed by column key, each cell a string, a
number or null. With `chart` (`kind` `bar`, `line`, `area` or `stacked-bar`,
plus `x`, a number column `y` and optional `series`), the chart carries its own
data table; a separate `data-table` appears only when no chart is drawn or a
column is left out of it.

### Variants

`news-digest` is the first variant of one publication family
(`src/compose/publication*.ts`). Every variant shares the slots, the checks
and the expansion; a variant sets only its summary, default theme and the
labels of its furniture ("In brief", "Takeaways", "By the numbers", "Reader
engagement", "Sources"). An industry briefing or a research digest is one
more `PublicationVariant` entry, not a second renderer.

## MCP

Both servers expose a `compose` tool with `intent`, `content` and optional
`theme`. Its `tools/list` schema stays compact: `intent` is an enum and
`content` an open object, because every client reads `tools/list` in every
session whether or not it composes, and per-intent schemas would grow it with
each intent. Fetch one intent's full content schema on demand with
`describe` and `intent` (for example `{"intent": "news-digest", "compact": true}`;
`compact` drops the indentation), the same
schema `ak-render compose intents --json` prints. `compose` still checks
`content` against the full schema and reports every problem at its path.

- Local (`ak-render mcp`): pass `out` to write the HTML. The reply is the render
  summary, never the HTML.
- Remote (`https://render.agentkit.best/mcp`): needs a bearer like `render`,
  stores the page the same way and returns `artifactUrl`; `share: true` asks
  for a share link.
- `dryRun: true` returns the expanded spec as YAML without compiling or
  storing. `returnSpec: true` adds the spec to a normal reply.

## Library

```ts
import { compose, composeSpec, composeIntents, composeInputJsonSchema } from '@bestagentkits/render';

const { ok, diagnostics, spec, result } = compose(inputYamlOrObject);
// result.html is byte-identical to compile(spec).html
```

`composeSpec()` expands and validates without compiling. `composeIntents()`
returns each intent with its default theme and content schema
(`composeIntentDescription(intent)` returns one), `composeInputJsonSchema()`
returns the full schema of a whole compose input, and
`composeToolInputSchema()` the compact one `tools/list` announces.

## Guarantees

- **Deterministic.** The same input and compiler version produce the same spec
  and the same bytes.
- **No second compiler.** Expansion emits only existing blocks, then the
  standard validate and compile run. The few problems only a block contract
  catches, such as a link with a disallowed scheme in `sources[].href`, are
  reported at a `spec.` path you can inspect in the returned spec.
- **Bounded.** Lists have item caps, and dataset cells keep the dataset string
  limit.
