# Canvas Whiteboard and Diagram

This P4 experiment runs from a source checkout. Create an editable HTML
file, open it directly from disk, and work offline. No account, local
server, workflow engine or agent permissions are involved. Ordinary pages
and the default Studio keep their current build. The experiment stays
outside the [Canvas release gate](../../docs/canvas-matrix.md).

## Try a file

Use Node 22 and pnpm 9.15. From the repository root run

```sh
pnpm install --frozen-lockfile
pnpm build
cd experiments/canvas-graphs
pnpm install --frozen-lockfile
node cli.mjs edit examples/weather.json weather.editable.html
node cli.mjs edit examples/tide.json notes.editable.html
node cli.mjs edit examples/mind.json estuary.editable.html
```

The weather network is a directed acyclic architecture diagram. Tide pool
field notes includes a return path. Restoring the estuary is a rooted mind
map. Each command creates a new file and refuses an existing destination.

- **Whiteboard** adds sticky notes and moves them in single pixels.
  **Diagram** adds cards and snaps drags to an 8 px grid. Switching views
  keeps the same graph. Drag the background to pan, zoom with + or − and
  choose **Fit** to see the whole drawing.
- Select a card or connector, change its fields and choose **Apply**.
  **Connect** starts at the selection. Click another card or pick it from
  the list and choose **Create link**. A mind map adds a child and its
  parent link together. Change a link's source to reparent a branch.
- **Re-layout** runs a directed layout from left to right or top to bottom.
  It changes positions only. **Require a DAG** rejects cycles, including
  self-loops. Clear it to allow general directed graphs. The editor never
  executes a connector or a workflow.
- Tab to the selected item. Page Up and Page Down visit other items.
  Arrows nudge a card, Shift moves 32 px, Enter focuses its label and Escape
  cancels a drag or draft. Ctrl or ⌘ + Z undoes and Shift redoes edits
  outside form controls. Undo keeps the last 30 changes in this tab.
- **Save copy** downloads a private editable HTML file. **Download JSON**
  saves the project for the CLI. Reopen the new file directly. Keep the
  original until you have checked the download. History, selection and zoom
  are transient. Changes never write back to the open file automatically.
- **Publish** exports a static HTML drawing and a readable list of nodes,
  boundaries and directed relationships. The drawing includes every visible
  sticky note, ID, label and protocol. There is no hidden-note field.
  Check the content before sharing. No private project, locks or editor
  script travel in this output.

## Handoff and limits

```sh
node cli.mjs publish examples/weather.json weather.html
node cli.mjs panel examples/weather.json weather-panel.html
```

The second command uses a local [contract 2 diagram adapter](../../docs/diagram-adapter.md).
It binds stable node and edge IDs and explicit edge indices to the drawing.
The compiler's markup and 256 KB adapter limit apply. The command refuses a
fallback when the drawing cannot be embedded. Use **publish** for larger
graphs. Dense or overlapping cards can obscure routes. The static page
lists every edge in declaration order even when the drawing is crowded.

The project is version 1 JSON up to 512 KiB. Use one of the examples as a
template. Supported types are `general`, `architecture` and `mind-map`.
Use 1–400 nodes, 0–1,200 links and up to 100 architecture groups. IDs are
unique, start with an ASCII letter and contain up to 40 letters, digits,
underscores or hyphens. Whole-pixel x and y positions range from 0 to
160,000. Node labels allow 42 graphemes and connectors 20. Cards are
184 × 100 pixels and wrap to three lines. Architecture group membership
comes from the source file and appears as a card heading. Only architecture
connectors carry protocols. A mind map has exactly one root, one parent
per other topic and no cycles.

An optional `locked: true` on a node protects its properties, placement
and attached relationships. On a connector it protects the link itself.
A locked link can follow a moved endpoint. No editing command changes IDs
or locks. A stale layout, invalid command, cycle in DAG mode or attempt to
move a locked node refuses the entire edit. The layout worker has an
eight-second deadline. Re-layout is manual and may be unavailable under
restrictive local browser policies.

The source is the single editable model. `readDiagramGraph` and
`checkDiagramGraph` provide the same semantic reading as the structured
fallback and Motion Studio. The private workspace uses the separately
installed MIT-licensed Dagre and Graphlib packages in a worker. The worker
starts only on re-layout. [ADR 0003](../../docs/adr/0003-diagram-layout-without-adapter.md)
continues to govern the compiler. Remove this experiment and use existing
JSON or static exports to roll back.

## Tests

Use Playwright Chromium 153 installed from the repository root with
`pnpm exec playwright install chromium`. In this directory run `pnpm test`.
It checks cycles, typed edits and locks, drags and keyboard movement,
Vietnamese labels, both layout directions, contract 2 bindings, and offline
save, reopen and publication.

## Interaction measurement

Run `pnpm profile` in this directory. The script generates a fixed 20 × 20
grid with 400 cards and 760 directed links. It opens the private HTML on
disk in one offline Chromium 153 tab, zooms near 100%, drags the first
card back and forth eight times with sixteen real pointer moves per drag,
and requests a left-to-right layout. It verifies every relationship and ID
after downloading the resulting JSON. A changed graph or an unavailable
layout fails the measurement.

[Recorded results](./profile.json) include the exact fixture digest,
browser build, viewport, device scale, WebGL renderer string, CPU and
container limits. The SVG drawing uses the browser's normal rendering path.
The script measures from capture to the end of the synchronous handler and
from capture to the next animation frame callback. The latter includes
scheduling delay and does not establish display latency. Percentiles use
the nearest rank and include the first interaction. Re-layout includes
worker startup, validation, rendering and two animation frame callbacks.

### Card movement before and after #485

The [first run](./profile.json) exposed a full redraw whenever a card was
dropped or nudged. The editor now updates the moved card, attached wires
and any connector whose caption needs to bend around a different obstacle.
It recalculates drawing bounds and still validates the whole document.
Undo and redo of individual moves reuse the same path. Structural changes
and automatic layout still redraw the graph.

The [repeat measurements](./profile-move.json) ran sequentially on the same
shared Linux machine with other heavy jobs paused. We used the same script,
fixture and installed packages for each version. Run `nice -n 12 node
measure.mjs` on the current editor, on the previous editor at `f07bd13`,
then on the current editor again. The table reports milliseconds.

| Version | Move median / p95 | Drop median / p95 | Drop to next frame median | Re-layout |
| --- | ---: | ---: | ---: | ---: |
| Original baseline | 0.3 / 2.9 | 518.2 / 1466.3 | 561.9 | 1467.0 |
| Updated, first run | 0.2 / 1.7 | 43.5 / 170.0 | 46.3 | 837.5 |
| Previous, repeat | 0.2 / 1.4 | 346.4 / 733.4 | 382.9 | 1549.2 |
| Updated, second run | 0.3 / 1.2 | 50.2 / 83.2 | 53.2 | 1105.8 |

Each run retained all 760 links. The two updated drop medians were about
seven to eight times faster than the earlier editor measured in the same
sequence. A drop can still take several display frames. With only eight
drops per run, p95 equals the slowest drop. The spread on repeated runs
also reflects machine load and browser scheduling. These numbers describe
the local software-rendered runs and set no release threshold.
