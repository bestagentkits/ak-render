# Design files (`.akdesign`)

A design file is the canonical, local source of a canvas design: JSON, no markup, styles or
scripts. The code is in [`src/design/`](../src/design/index.ts), runs in browsers and Node, and is
not imported by the page compiler, so ordinary pages carry none of it. The package root
exports it, [Canvas Studio](canvas-studio.md) edits it, and
[`canvas import` and `canvas export`](canvas-export.md) move it as a package, YAML or JSON, and `canvas export`
also writes one of its frames as SVG, PNG, JPEG, PDF or HTML. Why AK owns this model:
[ADR 0009](adr/0009-canvas-backend.md).

## Shape

`{format: "akdesign", version: 1, id, name?, children, nodes, tokens?, assets?, mode?, libraries?}`

- `nodes` is a flat map; containers list their children in paint order. Every node has exactly one
  parent. Types: `artboard` (top level only), `frame`, `group`, `component`, `text`, `shape`,
  `path`, `image`, `instance`, `widget` (a reference into a Page Spec, document or slide deck).
- Coordinates are relative to the parent; rotation and flips are about the box centre.
- Values may name a token (`{"token": "brand"}`). Tokens and component definitions must not form a
  cycle. [Prototype `links`](canvas-prototype.md) may. The optional player follows them only
  when you run `canvas prototype`.
- Assets are embedded or referenced by SHA-256. SVG is not an asset type; import it as paths.
- Strokes may set `cap` and `join`, a `star` its inner `ratio`, and a path point its handle `kind`.
  What these and the other paint fields draw: [canvas vector and image layers](canvas-vector.md).
- A `widget` names its target by a relative `ref.document` path without `.` or `..` segments.
- Unsafe keys and non-finite numbers are refused anywhere, and repeated keys are refused on read.
- An optional section or field is left out, not set to `null`: `"tokens": null` is refused.
- `children` on a layer type that cannot hold layers is an error, not a preserved field.

### Format policy

Decided in the implementation session, not approved by the owner
([ADR 0009](adr/0009-canvas-backend.md)).

- A node type this version does not know is kept as it is. It is fully locked until a permitted
  caller says otherwise with `setLocks`; a permitted caller can always delete it. It cannot be
  inserted.
- A field this version does not know is kept with a `DESIGN_UNKNOWN` warning. Commands cannot write
  it.
- Changing what a field means, or removing one, bumps `version` and ships a migration.

How `layout`, `layoutItem` and `constraints` resolve: [canvas layout](canvas-layout.md).

Types: [`types.ts`](../src/design/types.ts). Size limits: [`limits.ts`](../src/design/limits.ts).

### Fonts

A font asset (TrueType, OpenType, WOFF or WOFF2, checked by signature) names the face it provides:

- `family`: what `textStyle.fontFamily` names. The asset's `name` is only a display or file name,
  and there is no lookup by it.
- `weight`: one weight from 1 to 1000, or `[lowest, highest]` for a variable font.
- `fontStyle`: `normal` or `italic`. It is not called `style`, a key AK refuses everywhere.

All three are required on a font and refused on any other asset. Two assets may not provide the same
face: the same family (letter case aside) and style with overlapping weights is an error. Pages do
not accept font assets.

### Links in text

A run may carry `href`, under the link policy of Page Spec marks: a relative path, `#anchor`, or an
`http`, `https` or `mailto` URL. A target with surrounding space, a backslash or a control character
is refused too, as is one over the length limit. An unsafe target makes the document invalid, so it
is never stored or rendered. A link without styling is a run with an empty `textStyle`.

## Read and write

```ts
const parsed = parseDesign(text); // bounded, migrated, validated
if (parsed.ok) serializeDesign(parsed.document); // same design, same bytes
```

`designHash(document)` identifies the content and is the revision guard. Older versions upgrade
through `MIGRATIONS`; newer ones are refused.

## Edit

All edits are [commands](../src/design/commands/types.ts), plain JSON, the same for a UI and an
agent. A batch applies whole or not at all.

```ts
const session = createDesignSession(document);
session.apply([{ type: 'set', id: 'title', props: { x: 24 } }], {
  baseHash: session.hash, // REVISION_CONFLICT when stale
  gesture: 'drag-1',      // one gesture is one undo step
});
session.endGesture();
session.undo();
```

Also `preview`, `redo`, `restore(version)` (a new, undoable edit) and
`reset(id, aspect, baseline)`. `applyCommands` is the same path without history.

A batch with the gesture of the last step joins it. With `joins`, naming the gesture of the step
below that one, the two steps and the batch become one; the text editor uses it when a Backspace run
turns out to be a rewrite. A batch that continues a step is also accepted when the locks allow it
from where that step began, so a step may give back what it took.

### Locks

`content`, `style`, `geometry` and `motion` lock separately. A lock on a container covers what is
in it. Locks are judged by effect: each locked layer's fingerprint is compared before and after the
whole batch. The fingerprint covers, per aspect:

- the layer's own fields and children, and for an instance its definition's root and children;
- what ancestors contribute: transform, size, clip, opacity, hidden state and layout;
- paint order among siblings, and in an auto layout every sibling that takes part in the flow;
- tokens after resolution, assets, and the fonts that serve the layer's text: those of the layer's
  family and of each family a run names. A layer that names no family uses
  [`DEFAULT_FONT_FAMILY`](../src/design/default-font.ts), as layout does, so adding, replacing or
  removing a font asset of that family is an edit of it. The rule counts every face of a family,
  not only the weights the text uses, with its size and whether the design carries its bytes. Taking
  the bytes out is an edit; putting back the bytes of a face that lacked them is not, because the
  asset's hash already says which file it is;
- unknown fields, and deleting and re-inserting the layer.

Text runs are split between two aspects. Which text links where is content; the runs' styling is
style. Splitting a run without changing either is allowed, and `reset` of one aspect keeps the
other. A character (grapheme) has the style and link of its first code unit, so a lock reads a run
edge inside one as being at its end, before and after an edit.

`reset` moves styling with its characters, reading the change of text as the lock does, in characters
as a person sees them (graphemes), never in halves of one. A character that replaces the same
Latin letter with other marks, such as one that gained an accent, keeps its styling; đ and Đ count
as d and D. Any other two characters are different ones, emoji and flags that share code points
included. A content reset brings deleted text back in its old style; on a layer whose style is
locked and forbids that, it comes back in a style the lock allows. That holds for text an instance
overrides too, and a locked instance keeps the styling its overrides have now. A style reset leaves a style on a character the baseline never had when the
rule above allows it there.

A style lock does not stop text from being edited. When a layer's text changed, its run styles are
judged by [`keepsStyles`](../src/design/style-survival.ts), the same rule the text editor uses: the
edit passes when some reading of it that keeps as much text as possible leaves every kept character
its style and gives each new character the style of one it replaces or one beside it. Restyling is
refused, inside a text edit too, and so is an edit too large to compare within the work limit. An
instance is judged by the text it shows. Each distinct pair of texts is compared once per check,
however many instances show it, so their number changes neither the work nor the verdict. The
refusal says when the reason was restyling and when the change was too large to compare, and what
to do next.

Because an edit is judged from the text before and after it, one large replacement and the same
words typed one letter at a time can differ. Replacing "Big summer sale", with "Big" bold, by
"Winter offers" in one step is refused: the letters the two share are read as kept, and they would
have to keep their styles. Typed letter by letter, each step only replaces or adds beside what is
there, so each is allowed and the new words take the style they are typed in. Replace text with
mixed styles in smaller parts, or ask the person editing to unlock.

An edit accepted this way is not thereby reversible for a
caller without unlock rights: undoing the deletion of a styled word brings back a style, so the
lock check refuses it.

Paint order is compared as the exact set of siblings below a layer, among siblings both versions
have. Adding or removing a sibling under a locked layer is therefore allowed, which also means a
sibling moved out in one batch can be moved back on the other side of it in a later one.

So moving or restacking a parent, hiding or clipping it, or changing a token or definition a locked
layer uses is refused. Moving a whole top-level artboard is allowed, as is moving a layer between
parents that change nothing it is locked for. The auto-layout rule is conservative: it may refuse a
sibling edit that would not have moved the locked layer. A lock on a layer inside a definition
protects the definition; an instance's overrides belong to the instance, so lock the instance.

Changing which layers are locked is compared for every node. Without `allowLockChanges`, no lock is
added or removed, so such a caller cannot duplicate or insert a locked layer. With it, the locks of
an existing node change only through `setLocks`. Pass `allowLockChanges: false` for callers, such as
agents, that may not unlock: it applies to commands, `undo`, `redo` and `restore` alike. Under it,
an undo that would change a locked layer returns `LOCKED` and leaves both stacks as they were.
`restore` with permission still needs `overrideLocks` to drop locks or change locked layers.

`restore` is exempt from the rule that commands cannot create unknown layer types or fields: a
saved version may hold them, and it comes back whole. It is still checked for locks, so a caller
without permission cannot restore one that adds a lock, which includes an unknown layer without
`locks`.

What a session hands out (its document, returned changes and history entries) is frozen or copied;
change the design through commands.

Locks compare stored values. A layout engine that moves layers must write the result through
commands for geometry locks to apply to it. An id freed by a delete may be issued again, which
matters to `reset` by id against an older baseline.

## Instances

An override applies only the fields in `OVERRIDE_FIELDS`
([types](../src/design/types.ts)); other keys stay in the file and are covered by locks.
`nested` overrides layers inside the instances a definition holds, and `orphaned` keeps overrides
whose layer is gone. Those, variants, token modes and shared libraries are described in
[canvas libraries](canvas-libraries.md).
`expandNode(doc, id)` returns `{ok: true, root}`, or `NOT_FOUND`, or `DESIGN_BOUNDS` when the tree
passes the expanded layer or depth limit.

## Persist

`saveDesign` / `loadDesign` store immutable revisions in a
[`LocalBackend`](../src/document/local-history.ts). A save is committed by adding the successor of
its base revision, so the second writer from one base gets `REVISION_CONFLICT`, with or without
`navigator.locks`. Retrying a committed save succeeds, also with a new `at`, when the base,
content, actor and message are the same; the first revision is returned. Assets are stored once per
content, and a save puts back any it finds missing.

`ok` means the revision loads: when the content is already saved but its record is damaged or
missing, it is written again (with media inline) and `unchanged` is false.
`listRevisions` returns `{revisions, corrupt}`; a damaged or missing record of a committed revision
gives `CORRUPT`, not `NOT_FOUND`. The head pointer is a cache, rebuilt from the commit records when
missing or damaged; a rebuild that cannot reach every commit record gives `CORRUPT`. Records and
media written by a save that never committed are kept.

`saveDraft(backend, document, {base, ...})` and `recoverDrafts` keep unsaved work; `current: false`
means the saved design moved on since the draft started. Pass `draft: {session, location}` to
`saveDesign` to drop the caller's own draft on success, when it holds exactly what was saved.
`discardDesignDraft(backend, key, hash)` removes a recovered draft, including one from another copy,
if it still holds the `hash` that was shown. Without a hash only an unreadable draft is removed.
Without `navigator.locks`, a rewrite by another tab is seen only where the backend has `deleteIf`
(the IndexedDB and memory backends do). With any other backend it cannot be seen, and a draft
rewritten during the discard is removed.
