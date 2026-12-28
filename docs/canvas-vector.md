# Canvas vector and image layers

What shape, path and image layers of a [design file](design-files.md) draw, how they are edited,
and how SVG files and pictures come in. The code is in
[`src/canvas/vector/`](../src/canvas/vector/index.ts) and
[`src/canvas/image/`](../src/canvas/image/index.ts): pure, browser-safe, with no package export of
their own. [Canvas Studio](canvas-studio.md) is where they are drawn and edited with a pointer and
keyboard, and its scene renderer draws through them.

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

[Advanced graphics and static PDF import](../experiments/canvas-graphics/README.md)
are available separately as a checkout-only P4 experiment.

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
- **Shadows** are cast by everything the layer paints; an `inset` one is drawn over the paint.
  `spread` grows or shrinks the outline itself, with square corners where the outline has them, so
  it costs the same at any size and zoom. The fill grows and shrinks along its closed outline, and
  strokes stay open. A dash grows along the path by the spread; where the outline curves, its end
  lands slightly nearer or farther than that. With round or square caps a dot stays a dot.
  A filled layer shrunk moves the edge of the fill and its solid strokes inwards as one area, each
  paint keeping its own opacity; dashed strokes shrink on their own, so a narrow gap can open
  between them and the fill. A fill with no opacity counts as no fill. An outline that crosses or
  overlaps itself, or has several parts that do, can show slits in a shrunk or inset shadow,
  because the edges inside its filled area are taken back too. `unsupportedFeatures` names this for
  a nonzero path with more than one part, a crossing, or too long an outline to check, when it has a fill or an inside or outside stroke. Where a pixel
  filter has to do it (a picture, or a paint sheet with
  pictures) one pass is made: at most 64 units, which holds its size up to 4 times zoom.
  `unsupportedFeatures` names a spread past 2000, or past 64 on any layer drawn from its content:
  a picture, or a layer other than a shape or path with no fill or stroke of its own.
- **Which call draws a shadow:** `imageSvg` for a picture, which casts from its pixels.
  `outlineSvg` for a shape, path or frame. A frame with a fill or stroke casts its spread shadow
  from its own outline, whatever `content` holds; one with neither casts from the content by
  pixels. `castByPixels` is for content that is a picture.
- **Pictures** are fitted `cover` unless `fit` says `fill` or `contain`. A `crop` is a part of the
  source in fractions of it; the stored bytes never change. A picture that is missing, does not
  match its hash or cannot be read draws a grey box.

## Picking

`vectorContains` picks a shape or path on what it paints: the fill area and the stroke band, inside,
centred or outside as drawn, with miter (limit 4), bevel and round joins and butt, round and square
caps. Inside a turn tighter than half the stroke width, Chromium can leave small holes that still
count as a hit here. A layer with no paint is picked on its outline. Dashes and shadows are ignored. Images and
other layers keep the box test. A point outside a layer's box, grown by the reach of its strokes, is
rejected before the outline is read. Curves are followed within 0.1 units; an outline with very many
curves near the pointer is followed more coarsely, so that one test stays short.

## Editing

Edits return [design commands](design-files.md#edit) to apply as one batch, which is one undo step.
Preview a drag with `editedSubpaths` and commit once, when the gesture ends.

| Function | What it does |
| --- | --- |
| `insertShapeCommands`, `createPathCommands` | A new shape, or a path from points given in the parent's space. |
| `convertToPathCommands` | A shape becomes a path that draws the same at the size it is shown, under the same id and place. |
| `editPathCommands` | Move a point or handle, add or delete a point, make a point corner, smooth, symmetric or sharp, close or open a part, set the fill rule. |
| `setStyleCommands`, `transformCommands` | Paint, radius and opacity; rotation and flips. |
| `followBoxCommands` | Adds the scaled points to a batch that resizes a path. Without it the box changes and the drawing does not. |
| `insertImageCommands`, `cropImageCommands` | A new image layer; crop and fit. |

`toPathPoint` turns a canvas point into the units of a path's points under any nesting of rotation
and flips, and `hitPathEditor` says whether it is on a handle, a point or a segment.

`convertToPathCommands`, `setPathCommands` and `editPathCommands` take the `resolveLayout` result of
the same document as their last argument. It says how large the layer is shown and whether a layout
places it. Pass the object `resolveLayout` returned for exactly that document object; a layout of
any other, or a copy of one, is refused. After an edit
the box is refitted to the curves and the drawing stays where it was on screen. A box that is placed
by a layout, shown at another size than authored, or geometry-locked is left as it is, and the
result says so. A path cannot be resized to a width or height of zero where its drawing has an
extent, because it could not then be told apart from one authored at zero; hide or delete the
layer instead. A path resized from zero keeps its points. A layer
authored with a width or height above zero and shown at zero draws and picks as collapsed along it;
one authored at zero draws its points as they are. Converting a layer shown at zero builds the shape
at its authored size. Fields of points and handles that this version does not know are kept. Deleting the last points removes the layer. Locks are honoured. A layer inside an
instance is edited in its component.

## Pictures

PNG, JPEG and WebP only. Size and type are read from the headers before anything is decoded. The
size is the one Chromium shows: the Exif orientation of a JPEG, and of a PNG's `eXIf` chunk before
the image data, is applied; Exif in a WebP is ignored, as Chromium ignores it. Animated files are
refused. The same bytes are stored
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
  except on pictures); percentages against the nearest viewport; solid and gradient paint, opacity, stroke settings, `pathLength`, `display`,
  `visibility`; embedded PNG, JPEG and WebP pictures with their `preserveAspectRatio`. A viewport
  that cuts something off becomes a clipping frame. A file or picture that states one side keeps its
  proportions. A dashed round shape becomes a path that starts
  where SVG starts its dashes.
- **Accessible names:** the `aria-label`, `title` or `desc` of a picture, in that order, becomes its
  `alt`. Other layers have no place for one, so it is reported (a `title` also names the layer).
  `aria-hidden` content gets none.
- **Styles in `style` elements:** rules whose selectors are a tag, `.class`, `#id` or `*`, alone or
  in a comma list, with the usual specificity and order. Every other selector is reported and not
  applied.
- **Left out and reported:** scripts, event handlers, `foreignObject`, text, masks, clipping paths,
  filters, patterns, markers, animation, links (their content stays), and any other element,
  attribute or style property that is not applied. A shadow with spread in this app's own output is
  a `g` with only `data-ak-cast="shadow"` and a `filter` of its own: it is left out and reported as
  lost, since its black helper shapes paint nothing without the filter, which is not read. A marked
  element of any other form is read as normal content. An exporter that writes this markup keeps
  both attributes.
- **Approximated and reported:** a focal point or a slanted radial gradient, `spreadMethod` other
  than `pad`, a stroke under an uneven scale or skew, a dash offset, another miter limit, a slanted
  picture, a view that is turned and cuts something off, a transform on the root, and more gradient
  stops, dashes or stroke width than a design can hold.
- **As browsers paint it:** a gradient in box units on a shape without width or height paints the
  fallback colour, or nothing without one, and is reported.
- **Refused whole:** any reference outside the file (URL, file path, external `url()`), at-rules
  such as `@import` in a style element, a document type or declared entity, a processing
  instruction, a file that is not UTF-8 SVG, or one past a limit.

`report` lists each entry with the element's `id` when it has one, its path in the file, the layer
it became, if it became one, and the reason. Show it to the person importing.

| Limit | Value |
| --- | --- |
| File size | 4 MB, checked before parsing |
| Elements, nesting, attributes on one element | 5000, 32, 128 |
| Elements drawn after expanding `use` | 10000 |
| Characters of elements and attributes, counted each time they are drawn | 32 million |
| Path points, counted each time they are drawn | 50000 |
| One style or transform value | 4096 characters; a longer one is reported |
| Report entries listed (the rest are counted) | 500 |

The importer also keeps to the design's own limits, so that a successful import can be committed.
Commit it to the document it was read for.

## What is not drawn

Masks, clipping paths, effects, filters, blur and blend modes that a file may carry are not drawn,
whether they sit on a layer or on one of its fills, strokes or shadows. A layer of a type this
version does not know is not drawn either. `unsupportedFeatures(document)` names each with its layer
id, for a preview or export to show.

## Checks and what they do not cover

[`tests/browser/canvas-vector.spec.ts`](../tests/browser/canvas-vector.spec.ts) compares hit testing
and bounds with Chromium's own path geometry, including joins and caps, samples painted pixels for
stroke alignment, shadows and large spread, fit and crop, compares the natural size of turned
pictures, compares dashed, clipped, class-styled, minified and exported drawings with their imported
form, compares picking on seeded random paths, and compares a [fixture drawing](../fixtures/canvas/image/fidelity.svg) with its
imported form. In Chromium 159 and 153, 0.22% of the drawn pixels differ by more than 24 of 255
([source](artifacts/canvas-svg-source.png), [imported](artifacts/canvas-svg-imported.png),
[paint sheet](artifacts/canvas-vector-paint.png)). That figure is for this fixture, which uses only
kept features.
[`canvas-vector-shadow.spec.ts`](../tests/browser/canvas-vector-shadow.spec.ts) compares shadow
spread with CSS box shadows and, on seeded random shapes, with the distance to the unspread paint,
and bounds the markup of sixteen shadows at the widest spread. Its timing checks are tagged
`@perf` and run only in the benchmark run (`pnpm bench:live`).

Not checked here, so check by hand:

- **Other design tools.** Write a design with paths to SVG with the package's `sceneToSvg`, open
  it in Figma, Inkscape or Illustrator, and confirm that the paths can be edited point by point and look the same.
- **Pen pressure and touch.** The Studio's tools are tested with a mouse and a keyboard. To check
  a stylus or a finger, open a design on the device, draw with the pen tool and drag a point.
- **Safari and Firefox.** Run the spec in those engines.
