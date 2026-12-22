# Agent workflows for decks

A deck ([format](deck.md)) goes through the same commands and tools as a page: `compose`, `validate`, `audit-ui`, `render`, `patch` and `document`. Nothing is uploaded, and no model runs inside the tool.

## Outline from a long report

`compose` with the intent `deck-outline` turns Markdown or a Page Spec into a deck whose slide times add up to the requested duration. Headings become sections, slide text and speaker notes are excerpts of the report, and each slide names the headings it came from. The fields are owned by `src/deck/agent/outline-compose.ts`.

```yaml
# talk.input.yaml
intent: deck-outline
content:
  reportFile: report.md   # beside this file; MCP takes `report` as text instead
  durationMinutes: 20
```

```sh
ak-render compose talk.input.yaml --spec-out talk.yaml
ak-render audit-ui talk.yaml --json
ak-render render talk.yaml --out talk.html
```

The result is a draft: excerpts are cut at a word and are not rewritten.

## Small edits

Use a saved document ([revisions](document-editing.md)) and address slides and objects by id. `get` answers ids, types, short text and locks, never notes or sources; `blocks` reads only the named objects.

```sh
ak-render document outline talk.yaml --root . --actor agent
ak-render document read talk.yaml --block revenue-chart --root .
ak-render document patch talk.yaml '[{"op":"replace","path":"/slides/@revenue/objects/@revenue-chart/series","value":[{"name":"Revenue","values":[3,4]}]}]' --base 3 --root . --actor agent
```

- A change that breaks a content, geometry or motion lock is refused. Unlocking is its own operation on `locks`.
- A frame a person set by hand stays, because a patch changes only the paths it names.
- A write on an old revision is refused with what changed. Over MCP, `idempotencyKey` replays a repeated request and `dryRun` reports the changes without writing.
- Replacing the whole deck needs `confirm: true`. Exporting does too, and the exported copy drops notes, timing and hidden content.

## What an edit costs

`pnpm build && node benchmarks/deck-edit-cost.mjs` compares a targeted chart update with resending the whole deck and with composing it again. It estimates tokens from bytes and runs no model, so it says nothing about repair loops; those need a live run with a provider key.
