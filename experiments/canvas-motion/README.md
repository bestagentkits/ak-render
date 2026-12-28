# Canvas in Motion Studio

A P4 experiment for a source checkout. It adds a local workspace to the
Motion Studio server. Ordinary pages, the Page Spec command, Canvas files
and the P0–P3 release decision stay unchanged. Project files are private
working material and can include hidden layers.

## Try Night flight

Use Node 22, pnpm and Playwright's installed Chromium 153. Build from the
repository root, then work on a copy of the example.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm exec playwright install chromium
cd experiments/canvas-motion
cp night-flight.json flight.json
node cli.mjs studio flight.json
```

Open the printed loopback URL in a local browser. Keep the session URL
private. Stop the server with Ctrl-C.

1. Select **Timeline**. Scrub the slider to watch the swift follow a curve.
   Choose **600 ms** and change the morph amount from 1 to 0.5. Pick a
   vertex under **Morph target** to move a wing tip.
2. Move the slider between keys. **Insert at playhead** starts a key at the
   interpolated value. Change a position offset, opacity or rotation. The
   key buttons choose which key you edit. The slider alone seeks.
3. Choose **Freeze SVG** to download just the visible frame, including
   unsaved edits. Use **Undo**, **Redo** or **Reset** to compare. Only
   **Save changes** writes to the local project. Save or reset before
   switching workspaces. If the file changed on disk, Studio refuses to
   overwrite it and keeps the local draft on screen.
4. Select **3D scene**, choose the beacon and try the glass material.
   Change the camera or light rig. **Preview scene** runs the real
   `scene-3d` compiler without a file write. **Save changes** validates
   and commits. Object IDs and the locked plinth stay intact.

The initial view loads a static SVG and basic controls. Its poster also works
without JavaScript. Timeline bundles the Canvas renderer on the first request.
The scene controls and compiled 3D iframe load separately. No downloaded
modules or project scripts run. The local Studio uses the existing session
checks, content security policy, revision check and atomic replacement.
Draft history holds up to 40 edits per workspace and clears on save.
Printing uses the saved first frame.

## Freeze or encode

Run these from the same directory after saving. Choose a new name each time.
For video, install ffmpeg locally with libx264 or libvpx-vp9 support.
The output directory must support hard links.

```sh
node cli.mjs freeze flight.json 1200 flight-mid.svg
node cli.mjs video flight.json flight.mp4
node cli.mjs video flight.json flight.webm
```

A frozen frame uses the native Canvas SVG exporter. A silent movie uses the
same absolute-time frames and the deck video encoder from #244. The frame
count is the duration in seconds times 30, rounded up. Frame zero is at
0 ms. The last video frame starts before the end of the timeline. Use
**Freeze SVG** for the exact endpoint. The example yields 72 frames at
800 × 480. Encoding uses a two-minute time budget. A failure or interruption
discards staged output. There is no 3D, audio, click or slide track in
these clips.

## Supported data and limits

- A project is version 1 JSON up to 512 KiB with a title, duration, playback
  policy, native `design`, root `frame` ID, `tracks` and an optional
  `scene` paired with `sceneLocks`. Saving formats JSON with two spaces.
  Keep one upright clipped frame or artboard, 64 × 64 to 1280 × 720 in even
  pixels. Use up to 128 free-positioned text, path, shape and container
  layers. The experiment excludes assets, auto layout, constraints, links,
  other motion bindings and unsupported export effects.
- Choose 100–10,000 whole milliseconds and up to 32 tracks. Each references
  one text, shape or path layer by ID. Use 2–32 ordered keys from offset 0
  to 1 at distinct whole milliseconds. Interpolation is linear. X and Y
  are offsets in the layer parent's coordinate system. Rotation is additive
  in degrees and stays within the native ±360° range. Opacity multiplies
  the layer's own opacity. A key defaults to zero offsets and full opacity.
- A path replaces the layer's starting location with a series of 2–64
  top-left points. The #241 sampler uses outgoing `c2` and incoming `c1`
  handles. Playback follows distance along that sampled curve. A morph
  blends native subpath points and handles toward the target by the key's
  `shape` amount from 0 to 1. The paths must have matching point counts,
  closed flags and handle topology.
- Native commands apply each sampled frame to a fresh document. The
  original design and IDs stay unchanged. A motion lock protects its track
  from edits. Geometry, style and content locks constrain the frame itself,
  including inherited locks. Scene locks refer to an object ID or the
  entire scene ID. This experiment grants no agent permissions.
- The optional scene is separate from the timeline. It supports a labelled
  `scene-3d` block with 1–64 individual primitives, an explicit camera and
  built-in lights, colors and materials. The compiler validates scene
  previews and saves. Without WebGL it shows a labelled plan and object
  list. The hardware quality and frame rate depend on the device.
- Nothing plays on open. An OS reduced-motion preference or project policy
  `reduced` or `none` disables timed playback. Manual seeking and explicit
  freezing remain available. Headless video uses the saved project policy.
  Either quiet policy repeats the first frame for the clip's duration.

## Verification

After building, run from this directory with Chromium 153, ffmpeg and
ffprobe on the machine.

```sh
node --test --test-concurrency=1 layers.test.mjs studio.test.mjs video.test.mjs
```

The tests compare browser downloads and native SVG snapshots, revisit a
time in different seek orders, exercise locks and concurrent saves, test
with JavaScript or WebGL disabled and decode both video formats. They also
compare ordinary rendered pages to every source and output digest in the
[32-page release baseline](../../docs/artifacts/canvas-pages.json), including
the explicit `editable: false` path. No editor or 3D code is added to those
outputs.
