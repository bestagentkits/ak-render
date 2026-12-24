# Scoped agent edits and design audit

An agent can read, change, audit and export [design files](design-files.md) in one folder, without
reading or rewriting a whole design. The command line and the local MCP `canvas` tool serve the
same actions with the same arguments and answers, except `export`: on the command line it is
[`canvas export`](canvas-export.md), with its own flags and output. The code is in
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
it is first used to write, or when the file is seen at another revision; an ended grant never holds
again, even after an undo, and can still be revoked. Grants are kept under
`~/.local/state/ak-render/canvas-agent/`, not beside the designs, so a folder of designs cannot
bring one with it. The MCP tool cannot make or widen a grant.

**A grant scopes an agent; it is not a sandbox.** An agent that can run shell commands as you can
run `canvas grant` itself, or write the file directly. Where that matters, give the agent the MCP
tool without a shell, or run it in an environment that cannot reach the folder or your home.

## Actions

| Action | What it does |
| --- | --- |
| `list`, `create` | List design files; make a new one with one artboard, which clips like one made in the Studio. |
| `inspect` | An outline (id, type, name, parent, box, locks) in pages, or named layers in full. |
| `query` | The outline narrowed by `type`, `name`, `text`, `token` or `under`. |
| `selection` | The granted ids, with as many of those layers in full as fit; the rest are listed in `omitted`, to read with `inspect`. Canvas Studio does not publish its live selection. |
| `preview` | Check `ops` against the grant at `baseRevision` and show the diff. Writes nothing. |
| `variants` | The same for up to 8 copies of one layer, each `{"edits":[{"id","props"}]}` naming layers of the source. Copies go where no sibling is, inside their frame; a sibling painted below that holds the source is a backdrop, and the copies stay inside it. |
| `apply` | Write a preview, with `confirm: true` (`--yes`). |
| `diff` | Show a preview again, its change list a page at a time (`cursor`, `limit`). |
| `audit` | Findings in pages, for the design, or for the layers in `ids` / `under` and what they hold. |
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
0, 1 for a refusal, or 2 for a command line that cannot be read, a flag the action would ignore
included.

A preview shows as much of its change list as fits. When there is more, `diff.next` is the call that
returns the rest.

## What a change must pass

1. Each op is one of `set`, `insert`, `delete`, `move`, `duplicate` or `setToken`, on layers the
   grant covers, in a kind of change it allows. Links are content; other text styling is style.
   A token change needs the kinds of the fields that use the token. Deleting a layer and inserting
   the same id counts as an edit of every field that differs. Variants need only the kinds their
   edits change. Locks, assets, libraries and the token mode cannot be changed.
2. Locks, judged by the design commands against the file as it was. A lock always wins over a
   grant. A copy keeps the locks of its source, at any depth. A token change is also judged in
   every other mode the tokens hold.
3. The design is resolved before and after. A layer outside the grant that looks or sits
   differently, such as a sibling that auto layout moves or a parent that grows, is refused unless
   the change to a granted component or token, applied alone, gives exactly that result. Those are
   listed in `alsoChanges`.
4. A granted or new layer may not newly paint over a layer outside the grant that is below it, by
   growing, moving, gaining a fill, stroke or shadow, being shown or less faint, losing its clipping
   or being restacked. What it painted over before stays allowed, and so does moving about on a
   backdrop: a layer, not text, that it lay wholly on and still does, without growing past the
   larger of its earlier size and half the backdrop.

   This compares boxes, not pixels, with two readings. After the change a layer counts as all it
   may paint: its fills, strokes, picture, runs of glyphs and outer shadows, cut by the clipping
   frames around it, a turned or round shape as the upright rectangle around it, a partly
   transparent one as opaque, and only paint of almost no opacity (0.02 or less) as none. Before
   the change it exempts only what it certainly painted. A round or turned shape exempts no more
   than a rectangle inscribed in it, a star, polygon, line or path nothing, an outline only the
   band of its stroke, a fading gradient nothing, and a frame's shadow only the shadow of each box
   it holds. A part that is as it was, or a smaller part of an upright rectangle, is not new, so
   recolouring, retitling and shrinking stay allowed. Overlaps of half a design unit or less are
   ignored as rounding. Growing or moving a round or turned shape over a layer it already partly
   covered can therefore be refused.

An instance is changed through its `overrides`, one entry for each layer of its component:
`{"type":"set","id":"badge","props":{"overrides":{"chip-label":{"text":"Sold out"}}}}`. Each field
needs the same kind of change as on a layer, the locks of the instance and of the component's layer
apply, and an entry for a layer the component does not hold is refused. `nested` and `orphaned`
entries are judged the same way, with the locks of every component along their path. `inspect` of
an instance lists the layers and fields under `overridable`; a long list is cut, and
`overridableMore` then gives the total and the call that reads the rest.

All of this is checked again at `apply`, against the grant and the file as they are then. One
`apply` of a file runs at a time among callers with the same home, so two over one revision cannot
both write; the Studio's save does not take that lock.

A stored answer is given again (`replay: true`, nothing written) only while its write is in the
file: the file is at the revision it produced, or the call has the same `idempotencyKey` and every
value it wrote is still there (`head` then names the current revision). After an undo the same
change applies again. A change that alters nothing answers `unchanged: true`. A key reused for a
different request is refused.

Layer names and text are data. No command reads them as instructions, and the tool tells its caller
the same.

## Audit

| Rule | Finds |
| --- | --- |
| `overflow` | Text that does not fit its box; a layer cut off by the edge of its artboard or frame, which is all export draws, or by any clipping frame around it, turns counted. |
| `contrast` | Text below 4.5:1, or 3:1 when large, against the solid colour behind it, its own fills and the opacity of the layers around it included. |
| `token-drift` | A literal colour or font equal (`info`) or close (`warning`) to a token. |
| `missing-font` | A font family or glyphs the design cannot draw. |

A preview lists what the change would introduce: a finding the layer did not have of that rule and
kind, or one that got worse.

Each finding has `rule`, `severity`, `objectId`, `measured`, `expected` and, where one command
settles it, `fix`. A fix is only a proposal: send it through `preview`. Several token findings of
one field share one `fix`, on the first; a fix too long for a reply is left out. Text over a picture or a
gradient, or partly over a shape, is counted in `unmeasured` and not judged. Text covered by a later
layer is not detected.

## Limits

One call takes at most 256 KiB of arguments and 100 ops; a reply is at most 48 KiB; lists come in
pages of up to 200; 20 layers are read in full at once. The numbers are in
[`limits.ts`](../src/canvas/agent/limits.ts).

## Cost

`pnpm build && node benchmarks/canvas-edit-cost.mjs` compares the scoped flow with regenerating a
whole design. Its token figures are estimates (bytes divided by four), and its times are those of
the local commands. Model tokens and latency need a live model and are not measured by it. On a
board of 1, 12 and 48 cards:

| Change | Scoped calls | Scoped, with the tool listing | Full regeneration |
| --- | --- | --- | --- |
| Retitle one card | 339, at every size | 925 | 692, 6754, 26798 |
| Three variants of a card | 1259, 1311, 1321 | 1845, 1897, 1907 | 1543, 7607, 27651 |

The listing and instructions of the `canvas` tool are about 586 estimated tokens, paid once while
the tool is enabled. On a design of one card, a single edit therefore costs more scoped than
regenerated; the scoped flow saves from a few cards up, and more with each further edit.
