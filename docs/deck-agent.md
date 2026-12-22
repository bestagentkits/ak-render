# Agent workflows for decks

A deck ([format](deck.md)) goes through the same commands and tools as a page: `compose`, `validate`, `audit-ui`, render, `patch` and `document`. Nothing is uploaded, and no model runs inside the tool.

## Outline from a long report

`compose` with the intent `deck-outline` turns Markdown or a Page Spec into a deck whose slide times add up to the requested duration. Headings become sections, slide text and speaker notes are excerpts of the report, and each slide names the headings it came from. `ak-render describe deck-outline` (MCP `describe` with `intent: deck-outline`) lists the fields.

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
```

The result is a draft. What is not carried over is counted per section in a warning: points that did not fit on a slide or in the notes, tables, code blocks and other blocks. Comments and front matter are left out. Charts are not created from tables; add them as objects.

## Small edits

Use a saved document ([revisions](document-editing.md)) and address slides and objects by id. `outline` answers ids, types, short text and locks, never notes or sources; `read --block` reads only the named objects. These ids are those of the deck composed above from a report with a "Where we are" heading.

```sh
ak-render document outline talk.yaml --root . --actor agent
ak-render document read talk.yaml --block where-we-are-title --root .
ak-render document patch talk.yaml '[{"op":"replace","path":"/slides/@where-we-are/objects/@where-we-are-title/text","value":"Where we stand"}]' --base 1 --root . --actor agent
```

- A change that breaks a content, geometry or motion lock is refused, also on a file that has other errors. Unlocking is its own operation on `locks`.
- A frame a person set by hand stays, because a patch changes only the paths it names.
- A write on an old revision is refused with what changed. Over MCP, `idempotencyKey` replays a repeated request and `dryRun` reports the changes without writing.
- Replacing the whole deck needs `confirm: true`. A slide or object sent without its id keeps it when its content shows which one it was, and is new otherwise; the reply lists `removedBlocks`. Changing a locked deck into another kind of document is refused.
- Exporting needs `confirm: true`, and the exported copy drops notes, timing and hidden content.

## Options

A deck takes `--theme` (a built-in preset) on render, validate, `audit-ui` and compose. Options that cannot apply to a deck, such as `--editable` or `audit-ui --preset publication`, are refused. `audit-ui` on a deck is a static check: no browser runs.

## What an edit costs

`pnpm build && node benchmarks/deck-edit-cost.mjs` measures the requests and replies of the local MCP tools and the document service for one chart update. Tokens are estimated as bytes divided by four. No model runs, so **repair loops and real token counts are not measured**; that needs a live run with a provider key.

<!-- numbers -->
