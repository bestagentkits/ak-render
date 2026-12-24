# Canvas layout

How authored intent in a [design file](design-files.md) becomes geometry. The code is in
[`src/canvas/layout/`](../src/canvas/layout/index.ts) and
[`src/canvas/geometry/`](../src/canvas/geometry/index.ts): pure, browser-safe, exported from
the package root, with no import from the page compiler.

```ts
const measureText = createTextMeasurer(document, createFontRegistry()); // the text engine
const layout = resolveLayout(document, measureText);
layout.nodes.get(id); // every layer by key, instances expanded
hitTest(layout, { x, y }, { scope: null });
const edit = detachCommands(document, id, measureText);
if (edit.ok) session.apply(edit.commands);
```

The resolver never writes the document. `measureText(node, maxWidth)` is supplied by the caller
and must be deterministic; [text layout](canvas-text.md) supplies the real one, made again for each
document because it reads the document's tokens. The `lines` of a resolved text layer start at its
top: whoever draws them adds the offset of `verticalAlign`. Documents are treated as values: what a layout or an edit learns about
one is remembered by its identity, so change it through commands and never in place. Each resolved layer lists the authored numbers it replaced and why
(`explainOverride` puts that in a sentence); everything it could not honour is a diagnostic with
the layer ids and what was done instead.

## Rules

- **Auto layout** follows flexbox: rows and columns, gap, padding, `align`, `justify`, `wrap`.
  Items do not shrink. Wrapped lines pack to the start.
- **Flow** holds every child that is neither hidden nor `layoutItem.absolute`, in child order. A
  rotated child takes its rotated axis-aligned box and cannot fill or stretch.
- **Sizing** is `fixed` (the authored size), `fill` (an equal share of the space left, or the line's
  thickness across), or `hug` (auto layout containers and text). Minimum and maximum apply to all
  three; the minimum wins. A container is never smaller than its padding.
- **`align: stretch`** resizes every child whose size on that axis is not explicitly `fixed`,
  including one that asks to `hug`; the override carries `overHug` and `explainOverride` says so.
- **Wrapping columns** break only at a height imposed on them: authored, filled, stretched, or a
  maximum below their content. A height that comes from a hugging column's own content never breaks
  it. A child that fills or is stretched takes its line's width, and a height it hugs is measured
  again there.
- **Expansion limits.** A top-level layer whose instances expand past the layer or depth limit is
  left out with `LAYOUT_BOUNDS`, and takes nothing from the limit the other layers share.
- **Fill inside hug** is a cycle. The child resolves as `hug`, or as `fixed` if it cannot hug, and
  `LAYOUT_CYCLE` names both layers. Nothing is iterated.
- **Constraints** apply to layers outside the flow when the parent is shown at another size than
  authored: filled, hugged, or an instance resized from its component. A hugging layer keeps its
  anchored edge or centre.
- **Instances** use their component's layout and sizing modes, overridden by their own
  `layoutItem`.
- **Hidden** layers are never hit. A geometry lock, own or inherited, keeps a layer out of canvas
  picks and marquees unless `includeLocked` is set.
- **Picking** sees what is painted: a marquee, like a click, counts what overflows a group or an
  unclipped frame and ignores what an ancestor clips away. In `contain` mode a group must be held
  with everything in it.

## Edits

Every edit returns a list of ordinary [design commands](design-files.md#edit) to apply as one undo
step. A box passed to an edit (`BoxChange`) is the **shown** one, in the space of the layer's
parent, as `ResolvedNode` reports it. The stored values are solved from it in one place
([`author.ts`](../src/canvas/layout/author.ts)).

| Function | Guarantee |
| --- | --- |
| `resizeCommands` | The layer is shown at the requested box; a box it already has writes nothing. A size past `minWidth` and the like stops there, with a warning. In a flow, `x` and `y` are ignored. A layout that is not of the document is refused. |
| `detachCommands` | The layer and everything in it stay where they are shown. |
| `attachCommands` | Right after a detach, the layout is shown as it was before it, with the two exceptions below. |
| `reorderCommands` | One `move`, chosen by the line under the pointer. A pointer at the layer's own centre writes nothing. A layout older than the design is refused. |
| `resetLayoutCommands` | Removes `layoutItem` and `constraints`, so a detached layer returns to the flow of its auto layout. A layer that was not placed by auto layout before or after stays where it is shown; an instance regains its component's size. |

The two edits that take a layout, `resizeCommands` and `reorderCommands`, refuse with
`LAYOUT_TARGET` one whose tree around the layer differs from the document. The order of stored keys
does not count. The document and layout from the start of a gesture are such a pair. Pass the object
`resolveLayout` returned: a clone or a spread of it no longer says what it was resolved from, and is
refused.

Nothing outside that tree is compared. Before judging locks, the edit resolves the current document
again where the layout cannot speak for it: for every top-level layer in a component edit, unless the
layout was resolved from this very document.

- A resize makes a filled, hugging or stretched axis `fixed`. Layers placed by constraints follow.
  A group has no layout of its own, so a group resize scales everything in it; text keeps its font
  size.
- A detach pins a size only where content or auto layout would now give another one, and warns when
  that loses a hug. A wrapping container whose lines cannot be kept at that size stops wrapping,
  with a warning.
- **A detach commits the shown size.** Where it replaced an authored size, such as that of a
  stretched layer, `attachCommands` cannot know the old one; undo is the way back.
  For a layer of a component, instances of other sizes then see that committed size, so they need
  not look as before after attaching again.
- A wrapping column that hugs its width measures the lines its stored heights break into. Where a
  detach would leave such a column around the layer impossible to restore, its width is pinned, with
  a warning. In some arrangements pinning does not restore it either; then the column hugs on, and
  can be shown at another width after attaching. Undo restores it.
- Layers drawn by an instance are stored in its component, which these edits do not rewrite. A
  warning names one that could not be kept in place.
- Compute a drag from the document and layout at the start of the gesture, so that shrinking to
  nothing and back keeps proportions.

**Locks.** The edits above refuse with `LAYOUT_LOCKED`, naming the locked layer, in two cases:

- a geometry-locked layer other than the target would be shown elsewhere or at another size;
- the [command lock rules](design-files.md#edit) do not allow the values to be written. They compare
  stored values, and count the sizes of the siblings that place a locked layer in auto layout, so
  resizing such a sibling is refused even when the locked layer would not move.

A batch written by hand gets the second check only: it does not see movement that follows from
computed sizes, such as a hugging sibling shrinking. The first check costs one resolve of the
top-level layer being edited, or of all of them for a layer of a component. It is skipped when that layer holds no geometry lock, and for a layer
outside the flow that holds none itself.

## Browser output and layout limits

`layerCss` gives the flexbox form of a resolved layout.
[`tests/browser/canvas-layout.spec.ts`](../tests/browser/canvas-layout.spec.ts) compares 2,000
random designs and the fixtures in [`fixtures/canvas/layout/`](../fixtures/canvas/layout/) with
Chromium, to 0.5 px, using a measurement the browser can reproduce exactly. It does not cover real
fonts or other engines.

`LAYOUT_LIMITS` in [`css.ts`](../src/canvas/layout/css.ts) lists where the output is pixels or may
differ. The resolver has one approximation of its own: a wrapping column that hugs its width takes
that width from the lines at its authored or maximum height. When a parent then fills or stretches
it, its layers break at the final height, and can overflow that width or leave room in it.

In a wrapping column, a stretched text that hugs its width, or a stretched frame that hugs around
one, keeps the width of the longest paragraph even when that is wider than the column. CSS would
normally wrap the text at the column's width and make it taller, though not in a row frame that
keeps it from shrinking. A column that does not wrap does wrap a stretched text. To keep the text
inside, give the text itself a fixed width. A fixed width on a frame around it narrows only the
frame, unless that frame is a column that stretches its text.

## Timing

[`timing.json`](artifacts/canvas-layout/timing.json), written by
`CANVAS_LAYOUT_BENCH=1 pnpm exec vitest run tests/unit/canvas-layout-bench`, records resolve, hit
test, resize and detach times at about 1k, 5k and 20k layers, with the load of the host, and
drag-frame moves and resizes with and without a geometry lock, on artboards of about 500 layers and
on one artboard holding them all. With a lock that the edit can reach, a frame costs about one
resolve of that artboard. A detach resolves the top-level layer it touches several times (all of
them for a layer of a component), so it is not meant for every pointer move.
