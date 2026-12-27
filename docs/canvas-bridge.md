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

- `embed` adds the block and its copy to a page that already exists, and keeps the page's comments and
  layout.
- `status` compares each copy with its design: `current`, `changed`, `source-missing`,
  `source-unreadable`, `source-mismatch`, `frame-gone` or `pin-invalid`, each with the next step.
  It exits 1 unless every frame is current or changed.
- `refresh` rewrites one block of one page and names the layers that differ. `--dry-run` shows that
  without writing. A missing or unreadable design leaves the page as it was.
- `recover` writes the pinned copy out as a design file, with the layer ids of the original, so it
  opens in [Canvas Studio](canvas-studio.md) and `--source` accepts it. The `--out` name ends
  in `.akdesign`, `.json` or `.yaml`, and it never replaces a file.

A design is found by the path recorded in `source.document`, which is relative to the page's folder
and never leaves it. A design outside that folder is not recorded; name it with `--source`.

`locks.content: true` refuses a refresh. `locks.geometry: true` refuses one that changes the size of
the frame, or one whose pinned copy cannot be read to compare sizes. Remove the lock to take the
change. A `locks` value that is not understood also refuses a refresh. `status` names every lock to
remove before the command it suggests.

A refresh or embed writes only over the page text it read. If the file changed in between, nothing is
written and you run the command again. A suggested command is quoted for a POSIX shell; none is
offered for a block id that is not a valid id.

## What the reader gets

One image named by `alt`, then the words of the drawing and the descriptions of its pictures in
reading order: a laid-out box in the order it places its layers, a free one by rows. Links in the
design are listed under the drawing, since links inside one image cannot be reached. It needs no
JavaScript and keeps its designed colours in both themes. A tall frame is scaled down when printed, so
that it stays on one page with its caption. A narrow screen scales
the whole frame down, so small text in a wide frame gets small; design narrow frames for phones.

## Deleting a frame in an editor

Undo brings a deleted frame back for as long as the page stays open, and History in
[Docs Studio](docs-studio.md) restores an earlier version with its copy. After a save and a reload, pasting
a copy of the frame that was taken before is refused: the status line says that the locked block is not in
the base spec, and nothing is saved while it is there. Delete the pasted block, then restore the earlier
version or run `canvas frame embed` again.

## Page widgets

A widget layer is a placeholder. `widgets` says which block of the page it stands for:

```yaml
widgets:
  - layer: numbers
    block: revenue
```

The layer then reads as that block's title, and links to it when the block is a section. A layer
with no mapping, or whose block has no title, reads as that block id. The layer's own name is never published.

## What is in the copy

A page goes to other people, so the copy holds only what the frame draws: the visible layers, the
component definitions they use, the images and fonts they show, and tokens already resolved to their
values. It does not hold hidden layers, layer names, links between layers, motion, unused or
orphaned overrides, unknown keys or which document a widget came from. A fully transparent layer is
kept as an empty box of the size the design gives it, so the layout does not move; where that size
differs between instances of a component, those instances are pinned as plain frames. The copy is
drawn and compared with the design before it is written, and one that would draw differently is
refused with the layer's name. Layers that are cropped, clipped or covered by
another layer are still part of the copy. So `recover` returns the drawing, not the design: keep the
`.akdesign` to go on working.

The copy is the same for every reader, the page's source and an [editable HTML](editable-html.md)
export included. It is stripped when it is pinned, not when a page is shared, so there is nothing
left to strip later.

WOFF and WOFF2 fonts are stored uncompressed, so a page builds where there is no zlib, such as in a
browser. A copy holds at most 2 MiB and a patched page 4 MiB; use smaller pictures or fonts in the
frame if a refresh says it is too large. When several frames use one font, the page declares every
face any of them needs.

## Slide decks

A deck takes the same block as a `block` object, with its copy in the deck's `assets`; deck
validation checks it. The audience copy drops where the copy came from and the locks; the pinned
copy already holds only what is drawn. A frame goes on the slide as its own block object, not inside
a `stack`, `grid` or other block. Widget mappings need a page, so a deck refuses them; a widget
layer reads as the block id its design names.

The web deck fits the whole frame into the object's box, in proportion and never cropped, with the
caption and the design's links under it and its words read out as on a page. It needs no script and
prints with the slide. A phone scales the drawing down to fit its column. On a coloured slide the
panel around a tall frame fits the drawing, caption and links. A caption and links that leave
the drawing too little room are reported as `deck/block-overflow`.

The `deck/frame-text-small` warning quotes the smallest visible run, including the block id
on a widget placeholder. Fully transparent glyphs and ink entirely behind an opaque rectangle
do not count. A partial or uncertain cover still counts, and the reading order stays intact.

[PowerPoint export](slides-pptx.md) cannot draw a frame: it reports the object as a critical loss,
and `--allow-fallback` writes a box with the drawing's words and links as text.

`canvas frame` works on Page Specs only. To change a deck's copy, pin or refresh the frame in a page
and copy its block and asset into the deck.
