# Canvas vector and image layers

What shape, path and image layers of a [design file](design-files.md) draw, how they are edited,
and how SVG files and pictures come in. The code is in
[`src/canvas/vector/`](../src/canvas/vector/index.ts) and
[`src/canvas/image/`](../src/canvas/image/index.ts): pure, browser-safe, with no package export yet
and no pointer interface yet.

```ts
const layout = resolveLayout(document, measureText);
vectorSvg(document, node, size, { idPrefix }); // { defs, body } for a shape or path
imageSvg(document, node, size, { idPrefix }); // the same for an image layer
hitTest(layout, point, { contains: vectorContains(document) });
importSvgCommands(document, source, { x: 40, y: 40 }); // { commands, id, report }
```

`vectorSvg` and `imageSvg` draw in the layer's own box. The caller adds position, rotation, flips
and layer opacity. Every string they write into markup is a number, a parsed hex colour, a fixed
keyword or escaped text.

## Drawing

- **Shapes** stay parametric in the file. A `polygon` defaults to 3 sides and a `star` to 5 points
  with `ratio` 0.5 (inner radius over outer). A `line` runs from the top left of its box to the
  bottom right. Corner radii that overlap are scaled down together.
- **Paths** are authored in the layer's own width and height. A layer shown at another size (auto
  layout, constraints) is drawn scaled.
- **Fills, strokes and shadows** are listed back to front. A layer's tokens are resolved; a value
  that cannot be resolved is left out and named by `unsupportedFeatures`.
- **Gradients** give `from` and `to` as fractions of the box. A linear gradient defaults to left to
  right. A radial one has its centre at `from` (default the middle) and its last stop through `to`,
  and is elliptical in a box that is not square.
- **Strokes** have `width`, `align` (`center`, `inside`, `outside`), `dash`, `cap` and `join`.
  Inside and outside apply only when every part of the outline is closed; otherwise the stroke is
  centred. The miter limit is 4.
- **Shadows** are one SVG filter per layer, cast by everything the layer paints. `spread` grows with
  square corners. An `inset` shadow is drawn over the paint.
- **Pictures** are fitted `cover` unless `fit` says `fill` or `contain`. A `crop` is a part of the
  source in fractions of it; the stored bytes never change. A picture that is missing, does not
  match its hash or cannot be read draws a grey box.

## Picking

`vectorContains` picks a shape or path on what it paints: the fill area and the stroke band, inside,
centred or outside as drawn. A layer with no paint is picked on its outline. Dashes and shadows are
ignored. Images and other layers keep the box test.

## Editing

Edits return [design commands](design-files.md#edit) to apply as one batch, which is one undo step.
Preview a drag with `editedSubpaths` and commit once, when the gesture ends.

| Function | What it does |
| --- | --- |
| `insertShapeCommands`, `createPathCommands` | A new shape, or a path from points given in the parent's space. |
| `convertToPathCommands` | A shape becomes a path that draws the same, under the same id and place. |
| `editPathCommands` | Move a point or handle, add or delete a point, make a point corner, smooth, symmetric or sharp, close or open a part, set the fill rule. |
| `setStyleCommands`, `transformCommands` | Paint, radius and opacity; rotation and flips. |
| `followBoxCommands` | Adds the scaled points to a batch that resizes a path. Without it the box changes and the drawing does not. |
| `insertImageCommands`, `cropImageCommands` | A new image layer; crop and fit. |

`toPathPoint` turns a canvas point into the units of a path's points under any nesting of rotation
and flips, and `hitPathEditor` says whether it is on a handle, a point or a segment. After an edit
the box is refitted to the curves and the drawing stays where it was on screen. A box that is placed
by a layout, shown at another size than authored, or geometry-locked is left as it is, and the
result says so. Deleting the last points removes the layer. Locks are honoured. A layer inside an
instance is edited in its component.

## Pictures

PNG, JPEG and WebP only. Size and type are read from the headers before anything is decoded; a
JPEG's EXIF orientation is taken into account. Animated files are refused. The same bytes are stored
once, named by their SHA-256.

| Limit | Value |
| --- | --- |
| One picture | 16 MB, 16384 px on a side, 64 megapixels |
| All embedded pictures and fonts of a design | 32 MB |

## SVG import

An SVG is read into groups, paths, rectangles, ellipses and pictures. Nothing of the source markup
is kept.

- **Kept:** `g`, `svg`, `symbol` and `use`; `path` (all commands, arcs and quadratics as cubics),
  `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`; transforms (written into the points,
  except on pictures); solid and gradient paint, opacity, stroke settings, `display`, `visibility`;
  embedded PNG, JPEG and WebP pictures.
- **Left out and reported:** scripts, event handlers, `style` elements, `foreignObject`, text,
  masks, clipping paths, filters, patterns, markers, animation, links (their content stays), and any
  other element, attribute or style property that is not applied.
- **Approximated and reported:** a focal point or a slanted radial gradient, `spreadMethod` other
  than `pad`, a stroke under an uneven scale or skew, a dash offset, another miter limit, a slanted
  picture, `preserveAspectRatio` with `slice` on a view.
- **Refused whole:** any reference outside the file (URL, file path, `@import`, external `url()`), a
  document type or declared entity, a processing instruction, a file that is not UTF-8 SVG, or one
  past a limit.

`report` lists each entry with the element's `id` when it has one, its path in the file, the layer
it became and the reason. Show it to the person importing.

| Limit | Value |
| --- | --- |
| File size | 4 MB, checked before parsing |
| Elements, nesting, attributes on one element | 5000, 32, 128 |
| Elements drawn after expanding `use` | 10000 |
| Path points in one file | 50000 |
| Report entries listed (the rest are counted) | 500 |

The design's own limits still apply when the batch is committed.

## What is not drawn

Masks, clipping paths, effects, filters, blur and blend modes that a file may carry are not drawn.
`unsupportedFeatures(document)` names each with its layer id, for a preview or export to show.

## Checks and what they do not cover

[`tests/browser/canvas-vector.spec.ts`](../tests/browser/canvas-vector.spec.ts) compares hit testing
and bounds with Chromium's own path geometry, samples painted pixels for stroke alignment, shadows,
fit and crop, and compares a [fixture drawing](../fixtures/canvas/image/fidelity.svg) with its
imported form. In Chromium 159 and 153, 0.22% of the drawn pixels differ by more than 24 of 255
([source](artifacts/canvas-svg-source.png), [imported](artifacts/canvas-svg-imported.png),
[paint sheet](artifacts/canvas-vector-paint.png)). That figure is for this fixture, which uses only
kept features.

Not checked here, so check by hand:

- **Other design tools.** Export a design with paths to SVG, open it in Figma, Inkscape or
  Illustrator, and confirm that the paths can be edited point by point and look the same.
- **Pen and touch input.** There is no pointer interface yet.
- **Safari and Firefox.** Run the spec in those engines.
