# Agent workflows for decks

A deck ([format](deck.md)) goes through the same commands and tools as a page: `compose`, `validate`, `audit-ui`, render, `patch` and `document`. Nothing is uploaded, and no model runs inside the tool.

## Outline from a long report

`compose` with the intent `deck-outline` turns Markdown or a Page Spec into a deck whose slide times add up to the requested duration. Text is read as a Page Spec when it starts with `{` or `version:` and has a `blocks` key; anything else is Markdown. Headings become sections, slide text and speaker notes are excerpts of the report, and each slide names the headings it came from. `ak-render describe deck-outline` (MCP `describe` with `intent: deck-outline`) lists the fields.

```yaml
# talk.input.yaml
intent: deck-outline
content:
  reportFile: report.md   # beside this file; MCP takes `report` as text instead
  durationMinutes: 20
```

```sh
ak-render compose talk.input.yaml --spec-out talk.yaml
ak-render validate talk.yaml
ak-render audit-ui talk.yaml
ak-render talk.yaml --out talk.html
ak-render export talk.yaml --format pptx --out talk.pptx
```

`ak-render validate talk.yaml --strict` also fails on text likely to be cut with common fonts. PowerPoint export and `--strict` are command line only; see [PowerPoint export](slides-pptx.md).

The result is a draft. A warning counts what was left out, by kind, and locates the first five parts (kind, line, first words) and three sections; add `listOmitted: true` to `content`, in the input file or the MCP call, to get all of them. Images and players are listed with their alt text, never turned into bullets, and struck text (`~~…~~`, `<del>`, `<s>`) is listed and left out. A `<del>`, `<s>` or `<strike>` reaches no further than its paragraph or HTML block. With no closing tag there it hides nothing, and if it may have been meant to strike text (an opener in an HTML block or alone on its line, or one closed in a later block) a warning names the lines; the tag itself reaches no slide. A tag named in a sentence, such as "the `<s>` token", raises nothing: the words and the `<s>` stay on the slide as written, and so does a tag written in backticks inside an HTML block, where the two backticks stand on one line with no tag between them, or right around that one tag; backticks of one length pair off in order along the line, and a pair that quotes nothing is still used up. A backtick that is all a `<kbd>` or `<code>` holds, or that stands inside a longer code span, pairs with nothing. On a line with an odd number of backticks a tag between two of them counts as quoted only when they are set off as code in a sentence is, with a space, bracket or quote before and a space or punctuation after; otherwise write the tag as `&lt;del&gt;`. What follows a heading that shows nothing, such as a struck one, gets a section under the report's title. Task boxes and alert tags of Markdown lists and quotes are said in words in the deck's language. Charts are not created from tables; add them as objects.

The report is read as CommonMark with tables, strikethrough and footnotes. What its reader does not see never reaches the deck, and its words are not repeated in the warning: front matter (`---` or `+++`, even when it does not parse), HTML comments, link definitions such as `[//]: # (…)`, scripts, styles and elements with `hidden`, `display:none` or `visibility:hidden`. Text inside an HTML block is literal, as CommonMark and GitHub treat it: no Markdown is read there, so `*`, `_`, `~~`, backticks, brackets, backslashes, images written `![…](…)` and leading `-`, `+` or digits reach the slide as written. A list written with `-` or digits inside an HTML block is therefore one point; write it with `<ul><li>`, or leave a blank line before it so it is read as Markdown. Only character references such as `&amp;` are decoded and space is collapsed; block elements, `<li>` and `<br>` start a new point, and `<pre>` keeps each line. Markdown after a blank line inside a `<div>` is a block of its own and is read as Markdown, as is inline HTML within a paragraph. A tag that cannot be read takes what follows it in the same block, which is listed. Embedded `data:` files are cut and listed. A table cell or footnote ends what is hidden inside it, and cells past the header's columns are ignored. A tag written in a sentence to be read, such as `<template>`, belongs in backticks: otherwise it hides what follows. A code fence, comment, hidden element or front matter that is never closed is reported as such. A `reportFile` must lie, after following links, inside the input's folder.

A report may hold 100,000 characters, 3,000 quote and list markers in all, 16 of them on one line, 1,000 lines of `=` or `-` alone (heading underlines and rules, in code too), 200 unmarked lines continuing a quote or list item (lines indented to a list item's text are not such lines), and, in one passage, 2,000 lines, 500 runs of `*`, `_` or `~`, 4,000 `[` or `]` and 1,000 `<`, 64 different lengths of backtick run, and 5,000 runs of backticks or `_` (those inside words too), `\` and `&` together. A passage is a paragraph, a heading or a table cell, as the report's reader finds it, so each cell of a table is counted on its own, and what is in code or an HTML block is in no passage; markers and unmarked lines are likewise counted as the reader finds them. One thing is counted on the line as written, in code too: none may start with more than 64 quote, list and footnote markers. Two costs are a number times a length, and are bounded as such, far above what a written report reaches: the text before each heading underline (counted twice) and before each line that opens a quote, list or footnote may add up to 20 million, counted in lines, where a line that starts a link definition is 8 (lines the parser reads as code are not definitions), a heading 4 and each `|` adds a half, and the `<!` and `<?` of each passage times its characters may too. When a table that was meant is read as a paragraph, the refusal says why: a delimiter row with more or fewer columns than the header, or a blank line needed before the header. Underscores inside words are not among the 500 runs. Beyond a limit a report is refused with the line and what mends it, because parsing would take too long.

## Brand, looks and checks

`ak-render design brand`, `design variants` and `design repair` work on the deck
file from the command line; `audit-ui` (also over MCP) reports the design
findings. See [brand kits, layouts and design checks](slides.md#brand-kits-layouts-and-design-checks).

## Small edits

Use a saved document ([revisions](document-editing.md)) and address slides and objects by id. `outline` answers ids, types, short text and locks, never notes or sources; `read --block` reads only the named objects. These ids are those of the deck composed above from a report with a "Where we are" heading.

```sh
ak-render document outline talk.yaml --root . --actor agent
ak-render document read talk.yaml --block where-we-are-title --root .
ak-render document patch talk.yaml '[{"op":"replace","path":"/slides/@where-we-are/objects/@where-we-are-title/text","value":"Where we stand"}]' --base 1 --root . --actor agent
```

An agent does the same through the MCP `document` tool, which the local server lists only when `AK_RENDER_DOCUMENTS_DIR` names a folder: `get` answers the outline with `headRevision`, and `patch` takes the same `/slides/@…` paths (`/blocks/@…` paths are for pages).

```json
{ "action": "get", "documentId": "talk.yaml" }
{ "action": "patch", "documentId": "talk.yaml", "baseRevision": 1, "ops": [{ "op": "replace", "path": "/slides/@where-we-are/objects/@where-we-are-title/text", "value": "Where we stand" }] }
```

- A change that breaks a content, geometry or motion lock is refused, also on a file that has other errors. A content lock covers the bytes of the pictures the object shows. An unchanged locked object stays itself on the slide that clearly took its slide's place; otherwise send the slide and object ids as `get` answers them. Unlocking is the user's choice and its own operation on `locks`; a replacement that leaves them out is refused. `restore` and `undo` can override a lock, and name it both when asking for `confirm` and in `overriddenLocks`.
- A frame a person set by hand stays, because a patch changes only the paths it names.
- A write on an old revision is refused with what changed. Over MCP, `idempotencyKey` replays a repeated request and `dryRun` reports the changes without writing.
- Replacing the whole deck needs `confirm: true`. A slide or object sent without its id keeps it when its notes, title or content show which one it was (a title, note, section or source that several slides share is not enough, and a note alone does not carry an id to a slide with another title), or when only its notes changed (a slide with no objects then has to stand at the same place between the same kept slides); slides that look alike keep their order when there are as many of them as before. Otherwise it gets an id not in use in the deck. The reply lists `removedBlocks`. Changing a locked deck into another kind of document is refused.
- A node added by a patch operation, and a `copy` of a slide or object (including the blocks inside widgets), gets an id not in use in the deck. The file store of the CLI and the local MCP server also keeps off the ids of earlier revisions; an add that sends a removed id itself gets it back. A geometry lock also keeps the object over or under each object it overlaps.
- `repair`, `publish`, `motion` and `docs export` do not take a deck; each refusal names what to run instead. `export --format pdf` and `png` take one from the command line; see [PDF and PNG export](slides.md#pdf-and-png-export). So do `mp4` and `webm`, which need a local ffmpeg and a time for every slide; see [video export](slides.md#video-export).
- Comments in a hand-written YAML deck stay with their slides when slides are added, removed or moved.
- Docs Studio opens a deck it can draw and save in the deck editor; for any other its panel names the commands to run.
- `document export` to `.html` needs `confirm: true` (`--confirm`), and that copy drops speaker notes, sources, timing and hidden slides and objects. An export to `.yaml` or `.json` is the full private spec with all of them; it needs `confirm` only to overwrite a file, and the reply lists what it holds in `privateFields`. Send other people the HTML, not the spec.
- A deck whose content would be cut off is refused, naming the object and by how much. `allowOverflow: true` on MCP `validate`, `render` and `document` `export` (`--allow-overflow` on the command line) accepts it.
- MCP `validate` and `render` list the first 20 diagnostics, errors first, and count the rest in `moreDiagnostics`.
- `docs restore` of a deck that would override a lock writes nothing and names the locks; with `--overwrite` it restores and names them again. A Docs Studio restore asks with the same names.

## Options

A deck takes `--theme` (a built-in preset) on render, validate, `audit-ui`, compose and PowerPoint export, and `--strict` and `--allow-overflow` on render and validate. `--editable` on render writes the [deck editor](./slides.md#editing-a-deck-in-the-file). Options that cannot apply to a deck, such as `--editable` on validate or `audit-ui --preset publication`, are refused. `audit-ui` on a deck is a static check: no browser runs.

## What an edit costs

`pnpm build && node benchmarks/deck-edit-cost.mjs` measures real `compose` calls (local MCP and command line) and the document service's requests and replies for one chart update. Tokens are estimated as bytes divided by four. No model runs, so **repair loops and real token counts are not measured**; that needs a live run with a provider key.

Composing, as request / reply in estimated tokens:

| Call | 186-word report | 5967-word report |
| --- | --- | --- |
| MCP `compose`, report inline | 308 / 38 | 7400 / 587 |
| the same with `returnSpec` | 313 / 1487 | 7405 / 6978 |
| `ak-render compose` with `reportFile` | 21 / 15 | 21 / 107 |
| the same with `--json` | 21 / 2349 | 21 / 8192 |

One chart update on a saved 10-slide deck:

| Flow | Tokens | Calls |
| --- | --- | --- |
| Outline, read the chart, patch it | 964 | 3 |
| Read the whole deck, send it back | 2704 | 2 |

A targeted edit is not always the cheaper path. Composing again with `reportFile` costs less than 964 tokens in both cases above when it prints its plain summary, if the change can be made in the report (the tokens of editing the report are not counted); it rebuilds the deck, so every manual edit is lost. Over MCP, composing again resends the report, so it costs more than a targeted edit for a long report. The targeted flow also spends a call more than a rewrite, and its outline reply grows with the number of slides.
