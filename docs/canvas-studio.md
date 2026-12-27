# Canvas Studio

A local editor for [`.akdesign` files](design-files.md): artboards on an unbounded canvas, layers,
precise geometry, [auto layout](canvas-layout.md), [text](canvas-text.md) and
[vector and picture layers](canvas-vector.md). The file on disk is the only source; the Studio has
no account and makes no network request beyond its own server.

```sh
ak-render canvas studio <file.akdesign|folder> [--port <n>] [--json]
```

A folder lists the designs below it, down to four folders deep and 500 files, and says so in the
Studio when it left some out. Hidden folders, `node_modules` and links are not listed. The file named
on the command line always opens, or the command fails and says why. The command prints the address
and runs until interrupted.

To share a copy explicitly, see [Canvas Cloud collaboration](./canvas-cloud.md).
The separate Cloud command also runs the editor locally.

## Parts

| Part | Where |
| --- | --- |
| Scene renderer: a resolved design as SVG | [`src/canvas/render/`](../src/canvas/render/index.ts) |
| Server, file access and page | [`src/canvas/studio/`](../src/canvas/studio/studio-server.ts) |
| View, snapping, selection and arrange arithmetic | [`src/canvas/studio/model/`](../src/canvas/studio/model) |
| Browser client | [`src/canvas/studio/client/`](../src/canvas/studio/client) |

The client is bundled into a generated file. After changing it, run `pnpm canvas-runtime:generate`;
`pnpm canvas-runtime:check` fails on a stale bundle.

A feature is one object registered through
[`client/registry.ts`](../src/canvas/studio/client/registry.ts). It can add toolbar tools, a panel,
overlays, inspector sections, pointer and key handling (keys are offered to features before the
Studio uses them), messages, styles, a help line and renderers for node types. The only shared edit
is adding it to the list in [`client/main.ts`](../src/canvas/studio/client/main.ts).

The renderer escapes every value of a design and writes no script, style sheet or external
reference. An exporter uses the same scene and renderer, so it draws what the Studio shows.

## Files and saving

- The server listens on 127.0.0.1 only, behind a random path, and refuses a foreign `Host` or
  `Origin`. It reads and writes `.akdesign` files inside the opened folder: not hidden paths, and
  not through a link that leaves it.
- A save names the revision it started from. When the file changed elsewhere, nothing is written
  and the Studio offers **Save as** and **Reload from disk**. A save that fails for another reason
  offers **Retry** and **Save as**. **Save as** and **New** never replace a file.
  The bytes are compared again just before the new file is moved into place. A writer that lands in
  the instant between that look and the move is not seen; no portable file call closes it.
- A read-only file is not saved over; **Save as** is offered.
- Unsaved work is kept as a draft in the browser shortly after each change and is offered, never
  applied by itself, when the file is opened again. A change made less than half a second before the
  page is closed may not be in the draft; the browser asks before leaving.
- A draft taken back is kept until its work is saved or you discard it, so undoing **Restore** does
  not lose it. Unsaved work that **Restore** replaces is kept as a draft of its own. Drafts that hold
  the same work count as one: saving or discarding it removes them all. **Restore** waits for a save
  under way.
- Opening, **New** and reloading wait for a save under way. When it does not succeed, the file stays
  open and says why.
- A draft belongs to a design and a place on disk. A draft that started from an older version of the
  file stays tied to that version, so it can be saved only under a new name. A copy of a design is
  offered another file's draft with that file named, and nothing there changes the other draft.
- A file that cannot be read is named in a notice you can close. At start the next readable design
  is opened instead.
- When a draft could not be kept, opening, creating or reloading asks first what to do with the
  changes.
- When the server stops, the Studio says so and gives the command that starts it again.
- Drafts belong to the browser origin, so a folder is served on the same port each time. When that
  port is taken, the command says so and earlier drafts are not offered on the other port.
- A question belongs to the design it was asked over. When another design finishes loading, or the
  open one is reloaded, **Save as** and the question about unsaved work close and do nothing, a file
  chosen for the earlier design is not added, and the Studio says which of the two happened. **New**
  waits for the load and says so; closing it then makes no file.
- A file never takes the selection while you press on the canvas, or while a field holds something
  you have typed and not yet committed: it is added, and what you are doing stays with its layer.
- A file added while a design is being read, or written under a new name, waits for that to end. If
  it fails, the file is added to the design that is still open. It does not close the notice that says
  why, or clear another message, and it is selected only if you have not selected something else or
  started editing on the canvas meanwhile. A dropped file lands where it was dropped. **Cancel** stops
  the wait, as does asking for **New** or **Save as**, and the file is then not added. So does an
  Escape that has nothing else to close or cancel and no selection or group to leave.
- **Save as** starts a new undo history.
- Guides are kept in the browser, because the design format has no place for them.

## Workspaces

The **Workspace** menu chooses what the tools and panels offer. It changes nothing in the design,
and the browser keeps the choice.

| Workspace | For | Adds |
| --- | --- | --- |
| Design (at start) | Screens and layout | Screen sizes for new artboards |
| Graphics | Drawing and artwork | Drawing tools, print and social sizes, and paint for frames and other layers |

Layout and text controls show in both. A shape has its fill and stroke in the properties
panel in both workspaces; the other layers that take paint show it in Graphics.

## Editing

- **File** and **Add** are menus that act only when an item is chosen. An empty folder offers a new
  design and an empty design offers common artboard sizes. A tool's tooltip, shown on hover and on
  focus, names it and its key; a tool that cannot act is disabled. With no design open, a card
  offers a new one and lists the folder's designs.
- A screen reader hears where a move by keyboard ended, and what an undo or redo did.
- One gesture is one change and one undo step. A held arrow key is one gesture.
- Click selects the outermost layer of the open level; double click or `Enter` goes into a group or
  starts editing text, and `Escape` goes back out. `Shift` adds to the selection.
- A drag from empty canvas selects what it touches; with `Alt`, only what it encloses.
- While dragging, layers snap to edges, centres and guides; `Ctrl` or `Cmd` turns that off.
  `Shift` keeps proportions when resizing and steps rotation by 15 degrees. `Alt` resizes from the
  centre.
- Hidden layers are not picked on the canvas. Locked layers cannot be moved, and reordering past
  them is refused with a message that names the locked layer.
- Arrows and drags move in the direction seen on screen, also inside turned or flipped layers.
- A drag drops into the deepest frame or artboard under the pointer that is not position-locked,
  which is outlined first; a drop outside every artboard puts the layer on the canvas. A layer of an
  auto layout is reordered for as long as the pointer is in its frame. Rows of the layers panel
  take drops too. Layers moved together keep their front to back order, and an artboard dropped on a
  row is only reordered.
- A layer given a new parent keeps its place on screen and is one undo step. An auto layout places
  it where the pointer is in the flow. When the new parent cannot take it, it only moves, and the
  reason is shown.
- A group's box follows its layers in the same undo step, unless a lock holds it. A group or path
  that is flat along one side cannot be given a size there.
- With a caret in a text, style controls apply to what is typed next; with a selection, to the
  selection. A text button gives the keyboard back to the text; a field keeps it.
- Around a resize handle there is room to hit it, which never covers another layer.
- On touch, two fingers move the view and pinching zooms; the help in the properties panel says so.
  On narrow windows the layers and properties panels open over
  the canvas and close with their button or `Escape`.

| Keys | Action |
| --- | --- |
| Arrows, with `Shift` | Move the selection by 1 (10); with nothing selected, pan |
| `V`, `H` | Select tool, hand tool |
| `Delete`, `Backspace` | Remove the selection |
| `Enter`, `Escape` | Go into a group or text; go back out, or close a panel |
| `Ctrl`/`Cmd` + `Z`, `Shift+Z` or `Y` | Undo, redo |
| `Ctrl`/`Cmd` + `S`, `D`, `A` | Save, duplicate, select all at this level |
| `Ctrl`/`Cmd` + `G`, `Shift+G` | Group, ungroup |
| `Ctrl`/`Cmd` + `Shift+H`, `Shift+L` | Hide or show, lock or unlock the selection |
| `]`, `[`, with `Shift` | Forward, backward (to front, to back) |
| `0`, `1`, `+`, `-` | Fit all, 100%, zoom in, zoom out |
| `Space` + drag, wheel, `Ctrl` + wheel | Pan, pan, zoom |

The interface is in English and Vietnamese. Some messages from the design engine, such as why a change
was refused, are in English.

## Shapes, paths and pictures

The drawing tools show in the Graphics workspace, and a drawing key pressed in Design switches
to it. In a narrow window the shape tools are in **Add…**. What a shape, path or picture draws is the
[vector and image engine's](canvas-vector.md) own output, on the canvas and in the SVG that the
package's `sceneToSvg` writes.

| Keys | Action |
| --- | --- |
| `R`, `O`, `L`, `P` | Rectangle, ellipse, line, pen. Polygon and star are on the toolbar |
| Arrows, `Enter` with a drawing tool | Move a crosshair; place a shape or the next point there |
| `Shift+Enter`, `C`, `Backspace` with the pen | Finish the path, close it, take back a point |
| `,`, `.`, arrows, `Delete` while editing points | Pick a point, move it, remove it |
| Arrows, `+`, `-` while cropping | Move what is shown, zoom |
| `Delete`, `Backspace` with a path open or while cropping | Never removes the layer |
| `Escape` | Finish the tool, point editing or cropping |

- Drag to draw a shape; `Shift` keeps it square and `Alt` draws it from the centre. A click places
  one of 100 by 100. With the line, `Shift` snaps to steps of 45 degrees, flat and upright included.
- The pen adds a corner on a click and a curve on a drag (`Alt` bends one side only). A click on the
  first point closes the path; a double click or `Escape` ends it open. Undo takes back the last
  point. Opening, creating or reloading a design finishes the path in its own design first.
- When a path may not be stored, for example because its frame was locked while drawing, **Finish**,
  Save and choosing another tool keep it on the canvas with the pen and say why, and the design is
  not left. `Escape` gives the path up.
- While a path is drawn, points are edited or a picture is cropped, a bar at the foot of the canvas
  says what to do and has the buttons to finish. The view does not move when the bar appears, so it
  may cover part of the design: it stays at the foot, where it is clear of the points and handles at
  the top, and the view is moved with two fingers, the wheel or a drag with `Space`. **Fit all** (`0`)
  while the bar stands keeps the design above it, unless that would leave too little room to fit
  into, as on a phone held sideways; then the design takes the whole canvas.
- Saving finishes an open path first. A path with one point is not saved; Studio says so and keeps
  it on the canvas.
- **Edit points** (or a double click on a path) shows points and handles. Press the line to add a
  point; double click a point to turn a corner into a curve and back. `Alt` moves one handle alone.
- A shape stays a shape until **Convert to path**.
- Fills, gradients, strokes, shadows and corner radius are in the properties panel.
- A picture or SVG comes in through **Add…**, or by dropping or pasting a file onto the canvas.
  Files added together go into one container. Files that could not be added are named together,
  with the reason, in the SVG import report when there is one and otherwise in a notice that stays
  until you close it.
- A picture has a description, a fit and a crop, and its bytes can be replaced. The crop is a part
  of the stored picture: nothing is cut out of the file.
- Deleting the last layer that shows a picture, or replacing its file, removes its bytes from the
  design file. Undo puts them back. When keeping them for Undo would pass the 32 MB limit on
  pictures, the unused ones are cleared first. A picture that was already unused when the file
  was opened stays until then. What counts as unused is the
  [same rule export uses](canvas-export.md#assets-nothing-uses).
- Importing an SVG says, in the interface language, what was left out or changed, with the
  technical names under **Details**. What a file holds
  and nothing draws is listed in the properties panel.

## Shared libraries

A design that uses a library can preview an update, roll back and pin it here; see
[shared libraries](canvas-libraries.md#in-canvas-studio).

## Limits

- The Studio itself has no export. [Canvas import and export](canvas-export.md) are commands.

## Checks

Unit tests are `tests/unit/canvas-render.test.ts` and `tests/unit/canvas-studio-*.test.ts`; browser
tests are `tests/browser/canvas-studio-*.spec.ts`, over
[`fixtures/canvas/studio/`](../fixtures/canvas/studio). `CANVAS_TIMINGS=1` also runs the pan and
drag timings, last recorded in
[`artifacts/canvas-studio-timings.json`](artifacts/canvas-studio-timings.json).
The separate [stage profile](canvas-profile.md) measures layout, drawing, selection, pan, zoom
and retained JavaScript heap at 100, 1k, 5k and 20k layers.
