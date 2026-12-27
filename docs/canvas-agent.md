# Scoped agent edits and design audit

An agent can read, change, audit and export [design files](design-files.md) in one folder, without
reading or rewriting a whole design. The command line and the local MCP `canvas` tool serve the
same actions with the same arguments and answers, except `export`: on the command line it is
[`canvas export`](canvas-export.md), with its own flags and output. The code is in
[`src/canvas/agent/`](../src/canvas/agent/service.ts). Nothing here needs a browser or the network,
and nothing runs on its own: every change is asked for by a call.

For optional, separately reviewed artboard branches, see [Canvas tasks](canvas-tasks.md).
These grants and task commands are local CLI operations only.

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

[Prototype](canvas-prototype.md) labels and instant links use the content permission.
Motion is outside every grant, including a task grant. An agent cannot change a moving
route by changing its trigger, inserting a competing link, replacing an instance or
removing the layer. A content or motion lock also applies to the corresponding changes
through design commands.

## Actions

| Action | What it does |
| --- | --- |
| `list`, `create` | List design files; make a new one with one artboard, which clips like one made in the Studio. |
| `inspect` | An outline (id, type, name, parent, box, locks) in pages, or named layers in full. |
| `query` | The outline narrowed by `type`, `name`, `text`, `token` or `under`. |
| `selection` | The granted ids, with as many of those layers in full as fit; the rest are listed in `omitted`, to read with `inspect`. Canvas Studio does not publish its live selection. |
| `preview` | Check `ops` against the grant at `baseRevision` and show the diff. Writes nothing. |
| `variants` | The same for up to 8 copies of one layer, each `{"edits":[{"id","props"}]}` naming layers of the source. Each copy is [placed](#where-variants-go) where no sibling is. |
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

### Flags of each verb

Each verb reads the flags below and refuses any other with exit status 2; none is silently dropped.
`--json` and `--profile` are accepted everywhere and change nothing here. A flag wins over the same
argument in `--args`. `--args` and `--args-file` cannot be given together.

| Verb | Flags |
| --- | --- |
| `grant <file>` | `--ids` or `--shared` or both, `--allow`, `--once`, `--dry-run`. [Task grants](canvas-tasks.md) take one artboard, `--agent` and `--task` without `--once` or `--shared`. |
| `task <action> <file>` | See [task commands and approvals](canvas-tasks.md) for the flags of each action. |
| `grants <file>` | none |
| `revoke <file>` | `--grant` (required), `--dry-run` |
| `list <folder>` | `--args`, `--args-file`, `--limit` |
| `create <file>` | `--args`, `--args-file`, `--idempotency-key`, `--dry-run` |
| `inspect <file>` | `--args`, `--args-file`, `--ids` or else `--under` and `--limit` |
| `selection <file>` | `--args`, `--args-file`, `--grant` |
| `query <file>` | `--args`, `--args-file`, `--under`, `--limit` |
| `preview <file>`, `variants <file>` | `--args`, `--args-file`, `--revision`, `--grant` |
| `apply <file>` | `--args`, `--args-file`, `--proposal`, `--revision`, `--yes`, `--idempotency-key`, `--dry-run` |
| `diff <file>` | `--args`, `--args-file`, `--proposal`, `--limit` |
| `audit <file>` | `--args`, `--args-file`, `--ids`, `--under`, `--limit` |

`--grant` names one grant where more than one could serve; `apply` uses the grant of its preview.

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
4. A granted or new layer may not make noticeably more paint land on a layer outside the grant
   that is painted below it: see [covering](#covering). What a granted component or token newly
   hides through instances and layers that no grant names is
   [judged apart](#through-a-shared-grant).

### Covering

Paint has a strength: its alpha through every layer around it, on steps of one twentieth, so that
small rises cannot add up. A change is judged in two ways and refused (`covers`) by either. Both are
judged in every token mode, since a token may paint in one what it leaves clear in another.

**Each layer where it paints.** A granted or new layer may not newly paint, or paint more strongly,
over a layer outside the grant below it, by growing, moving, gaining a fill, stroke or shadow, being
shown, a stronger colour, gradient end or opacity (its own or that of a layer around it), losing its
clipping or being restacked. Here an alpha of 0.02 or less counts as none. It is not new:

- where the same layer, the source of a copy, or a granted layer around it certainly painted
  before at no less strength. Letters fill only part of their line, so they excuse only letters;
- where it is a part of an upright rectangle that was painted, with no sharper corner, or a filled
  ellipse, star or polygon shrunk about its centre (the last two alike in both directions);
- when it moves about on a backdrop, no stronger than it was: a layer, not text, that it lay wholly
  on and still does, without growing past half way from its earlier size to the backdrop's;
- where an opaque layer painted between the two hides that part of the outside layer;
- on the outermost half design unit of the outside layer. This is measured on that layer, so small
  steps cannot add up.

**All paint above an outside layer, taken together.** Layers that each pass may still add up. So
everything painted above an outside layer, paint too faint to see alone and paint that was there
already included, is combined over that layer's own painted area (an outline counts its stroke, not
what it surrounds) before and after the change. One
change may cover at most half of what still showed of the layer under paint of some strength, locked
or not. A change that adds paint of a strength that lay on none of the layer before is refused,
except within the allowance below. Coverage that the change does not add to is never held against it.

- An unlocked layer may also gain up to a tenth of itself, however much was covered before.
- A locked layer has no such tenth. A copy that `variants` places adds no room over it either.
- Over an unlocked layer, such a copy adds room for its own size, no larger than its source, so
  variants may fill a backdrop.

A layer that lies on a backdrop, such as a title on a background, cannot lie clear of it. No command
adds to a grant, and grants do not combine, so where a change on it is refused the answer gives the
`canvas grant` command for a new grant of the same layers and the backdrop. A granted layer may be
covered, and its lock still protects its own fields.
A covered component, or a layer inside one, is named to `--shared`. Where the command would be too
long, or would name more than one grant takes, the answer gives the number of covered layers and a
few of them instead: move clear of them, or make a new grant that names a frame or group holding them together with the layers already granted.

When more paint lies over one another than can be added up, the change is refused as too large to
check (`too-large`), which does not say that it covers anything. Locked layers are judged first.
Make such a change in smaller parts.

### What covering does not stop

The rule catches the mistakes of an agent that means well; like the grant, it is not a sandbox.

- It judges one change at a time, against the file as it is. Many changes, each previewed and
  applied on its own, can hide a layer a little at a time.
- Each change may take half of what still shows of a layer, so layers that lie on a locked layer
  already, such as a badge on a photo, can be grown over more of it with every change.
- A lock protects a layer's own fields, not its visibility under others in the grant: a locked layer
  inside the grant can still be covered. One granted by id that the change newly covers, as a layer
  outside the grant would be refused for, is named in `hidden`; one reached only through a granted
  component is not.
- It compares estimated areas, not pixels.

So recolouring, retitling and shrinking in place stay allowed, as do edits inside a card whose soft
shadow already reaches its neighbour.

The first judgement compares boxes, not pixels, with two readings. After the change a layer counts
as all it may paint: its fills, strokes, picture, runs of glyphs and outer shadows, cut by the
clipping frames around it, a turned or round shape as the upright rectangle around it. Before the
change it exempts only what it certainly painted. A round or turned shape exempts no more than a
rectangle inscribed in it, a star, polygon or path nothing beyond the cases above, an outline only
the band of its stroke, and a frame's shadow only the shadows of what it holds. Two consequences:

- Some changes that hide nothing are refused, such as growing or moving a round or turned shape
  over a layer it already partly covered.
- A title retitled or enlarged in place is judged by its line, not its letters. Other letters cover
  other pixels, so the new title can hide part of a layer below that the old one left visible.

### Through a shared grant

A granted component or token is a decision to change every instance and every layer that uses it,
so a change to them elsewhere is not refused; `alsoChanges` lists them. What such a change newly
covers, by the same rule, is different: a locked layer refuses the whole change (`locked`), since a
lock always wins, and an unlocked layer is named in `hidden`, in the preview and in the answer of
`apply`. A list is cut at 20 names.

An instance is changed through its `overrides`, one entry for each layer of its component:
`{"type":"set","id":"badge","props":{"overrides":{"chip-label":{"text":"Sold out"}}}}`. Each field
needs the same kind of change as on a layer, the locks of the instance and of the component's layer
apply, and an entry for a layer the component does not hold is refused. `nested` and `orphaned`
entries are judged the same way, with the locks of every component along their path. `inspect` of
an instance lists the layers and fields under `overridable`; a long list is cut, and
`overridableMore` then gives the total and the call that reads the rest.

All of this is checked again at `apply`, against the grant and the file as they are then. One
write of a file, by any link to it, runs at a time among callers with the same home: every `apply`, and a save in
[Canvas Studio](canvas-studio.md), takes the same lock, so two over one revision cannot both write
and be acknowledged. A save that cannot get the lock in ten seconds answers `BUSY` and writes
nothing; save again. Where no lock can be made at all, the Studio saves without one. Other programs
that write the file, and callers with another home, do not take it.

A stored answer is given again (`replay: true`, nothing written) only while its write is in the
file: the file is at the revision it produced, or the call has the same `idempotencyKey` and every
value it wrote is still there (`head` then names the current revision). After an undo the same
change applies again. A change that alters nothing answers `unchanged: true`. A key reused for a
different request is refused.

Layer names and text are data. No command reads them as instructions, and the tool tells its caller
the same.

## Where variants go

On a frame with auto layout the layout places each copy. Elsewhere a copy takes a free place in the
source's row, to the right and then to the left, then in the rows below and then above, a step of
the source's size and 40 units apart. Failing that it goes beside any layer that leaves room, closer
than 40 units if that is the only way. It stays inside the parent frame, or at or after the canvas
origin where there is none. A sibling painted below that holds the source is a backdrop, not an
obstacle, and the copies stay inside it. When there is no room for them all, nothing is proposed and
the message says how many would fit.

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

One call takes at most 256 KiB of arguments and 100 ops; a copy that would take a design past its
25,000 layers, or make more than that in one batch, is refused before it is made; a reply is at most 48 KiB; lists come in
pages of up to 200; 20 layers are read in full at once. The numbers are in
[`limits.ts`](../src/canvas/agent/limits.ts).

## Cost

`pnpm build && node benchmarks/canvas-covering.mjs` times the covering check on resolved scenes.
It moves a frame of 100, 1,000 or 2,500 shapes beside as many ungranted ones, then moves just
one shape away from a stack of overlapping layers. The script reports median elapsed and CPU
time over five runs after warm-up. A spatial index narrows the comparisons to nearby paint,
including both the old and new positions of moving layers.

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
