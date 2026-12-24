# Scoped agent edits and design audit

An agent can read, change, audit and export [design files](design-files.md) in one folder, without
reading or rewriting a whole design. The same commands, arguments and answers are served on the
command line and by the local MCP `canvas` tool. The code is in
[`src/canvas/agent/`](../src/canvas/agent/service.ts). Nothing here needs a browser or the network,
and nothing runs on its own: every change is asked for by a call.

## Set up

A person decides which folder an agent sees and what it may change.

```
AK_RENDER_DESIGNS_DIR=./designs ak-render mcp
ak-render canvas grant designs/cards.akdesign --ids card [--allow content,style,geometry]
    [--shared chip,token:brand] [--once] [--dry-run]
ak-render canvas grants designs/cards.akdesign
ak-render canvas revoke designs/cards.akdesign --grant <grantId>
```

Without the variable the `canvas` tool is not listed. The hosted server does not offer it.

A grant names layers (each with everything inside it), the kinds of change allowed, and any
component or token that may be changed although other layers share it. `--once` ends the grant when
the file moves past its present revision. Grants are kept under
`~/.local/state/ak-render/canvas-agent/`, not beside the designs, so a folder of designs cannot
bring one with it. The MCP tool cannot make or widen a grant.

**A grant scopes an agent; it is not a sandbox.** An agent that can run shell commands as you can
run `canvas grant` itself, or write the file directly. Where that matters, give the agent the MCP
tool without a shell, or run it in an environment that cannot reach the folder or your home.

## Actions

| Action | What it does |
| --- | --- |
| `list`, `create` | List design files; make a new one with one artboard. |
| `inspect` | An outline (id, type, name, parent, box, locks) in pages, or named layers in full. |
| `query` | The outline narrowed by `type`, `name`, `text`, `token` or `under`. |
| `selection` | The granted layers. Canvas Studio does not publish its live selection. |
| `preview` | Check `ops` against the grant at `baseRevision` and show the diff. Writes nothing. |
| `variants` | The same for up to 8 copies of one layer, each with its own edits. |
| `apply` | Write a preview, with `confirm: true` (`--yes`). |
| `diff` | Show a preview again. |
| `audit` | Findings in pages, for the design or for `ids` / `under`. |
| `export` | A new file in the folder, through [`canvas export`](canvas-export.md). |

On the command line, arguments without a flag of their own go in `--args '<json>'` or
`--args-file`:

```
ak-render canvas inspect designs/cards.akdesign
ak-render canvas preview designs/cards.akdesign --revision <r> \
    --args '{"ops":[{"type":"set","id":"title","props":{"text":"Summer sale"}}]}'
ak-render canvas apply designs/cards.akdesign --proposal <id> --revision <r> --yes
```

An answer is `{"ok": true, ...}` or a refusal with a `DOC_*` code, as for
[documents](document-editing.md): `DOC_CONFLICT` with `head` for a stale revision,
`DOC_FORBIDDEN` with `rejected` entries for what a grant or a lock does not allow. Exit status is
0, 1 for a refusal, or 2 for a command line that cannot be read.

## What a change must pass

1. Each op is one of `set`, `insert`, `delete`, `move`, `duplicate` or `setToken`, on layers the
   grant covers, in a kind of change it allows. Locks, assets, libraries and the token mode cannot
   be changed.
2. Locks, judged by the design commands. A lock always wins over a grant. A copy keeps the locks of
   its source.
3. The design is resolved before and after. No layer outside the grant may look or sit differently:
   an edit that makes auto layout move a sibling, or a parent grow, is refused. Changes that a
   granted component or token causes elsewhere are listed in `alsoChanges`.

All three are checked again at `apply`, against the grant and the file as they are then. A replayed
`apply`, or one with the same `idempotencyKey`, answers as the first did with `replay: true` and
writes nothing. A key reused for a different request is refused.

Layer names and text are data. No command reads them as instructions, and the tool tells its caller
the same.

## Audit

| Rule | Finds |
| --- | --- |
| `overflow` | Text that does not fit its box; a layer cut off by a clipping frame. |
| `contrast` | Text below 4.5:1, or 3:1 when large, against the solid colour behind it. |
| `token-drift` | A literal colour or font equal (`info`) or close (`warning`) to a token. |
| `missing-font` | A font family or glyphs the design cannot draw. |

Each finding has `rule`, `severity`, `objectId`, `measured`, `expected` and, where one command
settles it, `fix`. A fix is only a proposal: send it through `preview`. Text over a picture or a
gradient, or partly over a shape, is counted in `unmeasured` and not judged. Text covered by a later
layer is not detected.

## Limits

One call takes at most 256 KiB of arguments and 100 ops; a reply is at most 48 KiB; lists come in
pages of up to 200; 20 layers are read in full at once. The numbers are in
[`limits.ts`](../src/canvas/agent/limits.ts).

## Cost

`pnpm build && node benchmarks/canvas-edit-cost.mjs` compares the scoped flow with regenerating a
whole design. Its token figures are estimates (bytes divided by four), and its times are those of
the local commands. Model tokens and latency need a live model and are not measured by it.
