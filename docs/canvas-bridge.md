# Design frames in pages and slides

A `canvas-frame` block shows one frame of an [`.akdesign`](design-files.md) in a page. The page
carries a pinned copy of the frame, so it builds offline, gives the same bytes every time and never
reads the design file. Nothing updates on its own: you ask, one page at a time.

## Commands

```
ak-render canvas frame embed <page> <design> --frame <id> --alt <text>
ak-render canvas frame status <page>
ak-render canvas frame refresh <page> [--block <id>] [--source <design>]
ak-render canvas frame recover <page> [--block <id>] --out <new.akdesign>
```

- `embed` adds the block and its copy and keeps the page's comments and layout.
- `status` compares each copy with its design: `current`, `changed`, `source-missing`,
  `source-unreadable`, `source-mismatch`, `frame-gone` or `pin-invalid`, each with the next step.
  It exits 1 unless every frame is current or changed.
- `refresh` rewrites one block of one page and names the layers that differ. `--dry-run` shows that
  without writing. A missing or unreadable design leaves the page as it was.
- `recover` writes the pinned copy out as a design file, with the layer ids of the original, so it
  opens in [Canvas Studio](canvas-studio.md) and `--source` accepts it. It never replaces a file.

A design is found by the path recorded in `source.document`, which is relative to the page's folder
and never leaves it. A design outside that folder is not recorded; name it with `--source`.

`locks.content: true` refuses a refresh. `locks.geometry: true` refuses one that changes the size of
the frame. Remove the lock to take the change.

## What the reader gets

One image named by `alt`, then the words of the drawing and the descriptions of its pictures in
reading order: a laid-out box in the order it places its layers, a free one by rows. Links in the
design are listed under the drawing, since links inside one image cannot be reached. It needs no
JavaScript, keeps its designed colours in both themes and prints on one page. A narrow screen scales
the whole frame down, so small text in a wide frame gets small; design narrow frames for phones.

## Page widgets

A widget layer is a placeholder. `widgets` says which block of the page it stands for:

```yaml
widgets:
  - layer: numbers
    block: revenue
```

The layer then reads as that block's title, and links to it when the block is a section. A layer
with no mapping reads as the block id it refers to. The layer's own name is never published.

## What is in the copy

The frame and its layers, the component definitions its instances use, and only the tokens and
assets those name. Hidden layers of the frame are part of the copy (so `recover` can return them)
and are not drawn, so a compiled page does not contain them. The page's source and an
[editable HTML](editable-html.md) export do. A copy holds at most 2 MiB.

## Slide decks

A deck takes the same block as a `block` object, with its copy in the deck's `assets`; deck
validation checks it. The audience copy drops where the copy came from and the locks. Widget
mappings need a page, so a deck refuses them. A renderer places the drawing with
`resolveCanvasFrame(block, deck.assets, box, idPrefix)` from `src/canvas/bridge/resolve.ts`.
`canvas frame` works on Page Specs only.
