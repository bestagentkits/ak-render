# Canvas layout

How authored intent in a [design file](design-files.md) becomes geometry. The code is in
[`src/canvas/layout/`](../src/canvas/layout/index.ts) and
[`src/canvas/geometry/`](../src/canvas/geometry/index.ts): pure, browser-safe, with no package
export yet and no import from the page compiler.

```ts
const layout = resolveLayout(document, measureText); // Map of every layer, instances expanded
hitTest(layout, { x, y }, { scope: null });
const edit = detachCommands(document, id, measureText);
if (edit.ok) session.apply(edit.commands);
```

The resolver never writes the document. `measureText(node, maxWidth)` is supplied by the caller
and must be deterministic. Each resolved layer lists the authored numbers it replaced and why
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
- **`align: stretch`** resizes every child whose size on that axis is not explicitly `fixed`.
- **Fill inside hug** is a cycle. The child resolves as `hug`, or as `fixed` if it cannot hug, and
  `LAYOUT_CYCLE` names both layers. Nothing is iterated.
- **Constraints** apply to layers outside the flow when the parent is shown at another size than
  authored: filled, hugged, or an instance resized from its component. A hugging layer keeps its
  anchored edge or centre.
- **Instances** use their component's layout and sizing modes, overridden by their own
  `layoutItem`.
- **Hidden** layers are never hit. A geometry lock, own or inherited, keeps a layer out of canvas
  picks and marquees unless `includeLocked` is set.

## Edits

Every edit is a list of ordinary [design commands](design-files.md#edit), so it is one undo step
and locks are enforced by the command path. Auto layout siblings are part of each other's locked
geometry: a locked sibling refuses a detach or reorder.

| Function | What it writes |
| --- | --- |
| `detachCommands` | `absolute`, and the box that keeps the layer and its contents where they were |
| `attachCommands` | removes `absolute`; sizing modes were kept, so the flow comes back |
| `reorderCommands` | one `move`, from where a drag is in the parent's space |
| `resizeCommands` | the box, `fixed` on a resized filling or hugging axis, and constrained children |
| `resetLayoutCommands` | removes `layoutItem` and `constraints`; an instance regains its component's size |

A resize writes what constraints give. Compute it from the document at the start of the gesture,
so that shrinking to nothing and back keeps proportions.

## Browser output and layout limits

`layerCss` gives the flexbox form of a resolved layout.
[`tests/browser/canvas-layout.spec.ts`](../tests/browser/canvas-layout.spec.ts) compares 2,000
random designs and the fixtures in [`fixtures/canvas/layout/`](../fixtures/canvas/layout/) with
Chromium, to 0.5 px, using a measurement the browser can reproduce exactly. It does not cover real
fonts, limits combined with wrapping columns beyond what the generator builds, or other engines.

`LAYOUT_LIMITS` in [`css.ts`](../src/canvas/layout/css.ts) lists where the output is pixels or may
differ. The resolver has two approximations of its own:

- A wrapping column that hugs its width breaks its lines at its authored or maximum height, even
  when a parent later fills or stretches that height.
- A text layer stretched across a wrapping column keeps the height measured before stretching.

## Timing

[`timing.json`](artifacts/canvas-layout/timing.json), written by
`CANVAS_LAYOUT_BENCH=1 pnpm exec vitest run tests/unit/canvas-layout-bench`, records resolve, hit
test, resize and detach times at about 1k, 5k and 20k layers, with the load of the host. A detach
validates the document and resolves it twice, so it is not meant for every pointer move.
