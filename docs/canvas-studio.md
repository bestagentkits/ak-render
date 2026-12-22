# Canvas Studio

A local editor for [`.akdesign` files](design-files.md): artboards on an unbounded canvas, layers,
precise geometry, [auto layout](canvas-layout.md), [text](canvas-text.md) and
[vector and picture layers](canvas-vector.md). The file on disk is the only source; the Studio has
no account and makes no network request beyond its own server.

```sh
ak-render canvas studio <file.akdesign|folder> [--port <n>] [--json]
```

A folder opens every design below it. The command prints the address and runs until interrupted.

## Parts

| Part | Where |
| --- | --- |
| Scene renderer: a resolved design as SVG | [`src/canvas/render/`](../src/canvas/render/index.ts) |
| Server, file access and page | [`src/canvas/studio/`](../src/canvas/studio/studio-server.ts) |
| View, snapping, selection and arrange arithmetic | [`src/canvas/studio/model/`](../src/canvas/studio/model) |
| Browser client | [`src/canvas/studio/client/`](../src/canvas/studio/client) |

The client is bundled into a generated file. After changing it, run `pnpm canvas-runtime:generate`;
`pnpm canvas-runtime:check` fails on a stale bundle.

A feature adds tools, keys, overlays, inspector sections or a renderer for a node type through
[`client/registry.ts`](../src/canvas/studio/client/registry.ts), without editing the shell.

The renderer escapes every value of a design and writes no script, style sheet or external
reference. An exporter uses the same scene and renderer, so it draws what the Studio shows.

## Files and saving

- The server listens on 127.0.0.1 only, behind a random path, and refuses a foreign `Host` or
  `Origin`. It reads and writes `.akdesign` files inside the opened folder: not hidden paths, and
  not through a link that leaves it.
- A save names the revision it started from. When the file changed elsewhere, nothing is written
  and the Studio offers **Retry** and **Save as**. **Save as** and **New** never replace a file.
- Unsaved work is kept as a draft in the browser shortly after each change and is offered, never
  applied by itself, when the file is opened again. A change made less than half a second before the
  page is closed may not be in the draft; the browser asks before leaving.
- Drafts belong to the browser origin, so a folder is served on the same port each time. When that
  port is taken, the command says so and earlier drafts are not offered on the other port.
- **Save as** starts a new undo history.
- Guides are kept in the browser, because the design format has no place for them.

## Editing

- One gesture is one change and one undo step. A held arrow key is one gesture.
- Click selects the outermost layer of the open level; double click or `Enter` goes into a group or
  starts editing text, and `Escape` goes back out. `Shift` adds to the selection.
- A drag from empty canvas selects what it touches; with `Alt`, only what it encloses.
- While dragging, layers snap to edges, centres and guides; `Ctrl` or `Cmd` turns that off.
  `Shift` keeps proportions when resizing and steps rotation by 15 degrees. `Alt` resizes from the
  centre.
- Hidden layers are not picked on the canvas. Locked layers cannot be moved, and reordering past
  them is refused with a message.

| Keys | Action |
| --- | --- |
| Arrows, with `Shift` | Move the selection by 1 (10); with nothing selected, pan |
| `Ctrl`/`Cmd` + `Z`, `Shift+Z` or `Y` | Undo, redo |
| `Ctrl`/`Cmd` + `S`, `D`, `A` | Save, duplicate, select all at this level |
| `Ctrl`/`Cmd` + `G`, `Shift+G` | Group, ungroup |
| `Ctrl`/`Cmd` + `Shift+H`, `Shift+L` | Hide or show, lock or unlock the selection |
| `]`, `[`, with `Shift` | Forward, backward (to front, to back) |
| `0`, `1`, `+`, `-` | Fit all, 100%, zoom in, zoom out |
| `Space` + drag, wheel, `Ctrl` + wheel | Pan, pan, zoom |

The interface is in English and Vietnamese. Messages from the design engine, such as why a change
was refused, are in English.

## Limits

- SVG files cannot be imported yet. PNG, JPEG and other pictures the
  [image engine](canvas-vector.md) accepts can be placed.
- Paths and picture crops are drawn and transformed, with no pointer editing of points or crop.
- There is no export from the Studio.

## Checks

Unit tests are `tests/unit/canvas-render.test.ts` and `tests/unit/canvas-studio-*.test.ts`; browser
tests are `tests/browser/canvas-studio-*.spec.ts`, over
[`fixtures/canvas/studio/`](../fixtures/canvas/studio). `CANVAS_TIMINGS=1` also runs the pan and
drag timings, last recorded in
[`artifacts/canvas-studio-timings.json`](artifacts/canvas-studio-timings.json).
