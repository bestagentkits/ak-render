# Canvas Studio stage profile

The Studio draws SVG. [ADR 0009](./adr/0009-canvas-backend.md) keeps renderer choice provisional until a run
on a physical GPU. The measurements below are from a Linux container with SwiftShader.
The reference-device target of 60 FPS and a p95 frame interval at or below 16.7 ms on the
1,000-layer pan and zoom still needs verification on that device.

## Reproduce

Use the locked dependencies and Playwright's Chromium 153 on an otherwise idle host.
The script runs one browser and visits the four sizes in order in separate offline pages.
The optional screenshots are outside the timed intervals.

```sh
pnpm install --frozen-lockfile
nice -n 10 node benchmarks/canvas-profile.mjs --screenshots /tmp/canvas-profile > /tmp/canvas-profile.json
```

For a paired comparison, use the same command on each checkout and keep the Chromium build,
power mode, device scale and viewport fixed. To measure the earlier revision, which predates the
driver, copy `benchmarks/canvas-profile.mjs` and `tests/browser/canvas-profile.ts` from this
revision into the same locations on that checkout after installing its locked dependencies.
Use separate output paths. Record the device, OS and driver and check the reported GL renderer
before treating a run as hardware evidence. A software renderer on a machine with a GPU is still a
software run.

[The fixture](../tests/browser/canvas-profile.ts) generates a grid five artboards wide. Each
100-layer unit has one clipped artboard, 79 rounded rectangles and 20 Vietnamese labels. It
round-trips the design through the file parser, loads it into the Studio app and uses the real
scene resolver, SVG stage, rulers, font faces and pointer picker. The benchmark isolates the
stage, excluding the file server, layers panel, inspector and OS input dispatch. It checks the
layer count, font load, every edit's transform, each expected pick and the final visible shape.

- **Layout and draw** alternate a two-pixel move of a shape and its original position. After
  two warmups, 20 samples time scene resolution including text, then the SVG update including
  any synchronous browser layout it triggers. The asynchronous paint cost is outside these
  two timers. Command creation and validation take place before timing.
- **Pick** reports the first pointer lookup separately, including any index construction.
  The next 100 lookups mix hits on different artboards with 25 misses.
- **Pan and zoom** update the view once per animation frame at 75–125% zoom. After 12 warmups,
  120 frames measure the synchronous view handler and the browser's frame intervals separately.
  FPS is the number of intervals divided by their total duration in seconds. Frame intervals
  are animation callbacks, not physical display presentation times.
- **Memory** is one post-GC sample of used JavaScript heap with the document, SVG stage and
  caches still live. It excludes native DOM allocations, browser process memory and GPU memory.
- Timing percentiles use nearest rank. A zero means the operation took less than a browser clock
  tick. The JSON also contains the SHA-256 of the tested browser bundle and the final PNG.

## Paired software run

The [before run](artifacts/canvas-profile-before.json) used `562cf3e` and the
[after run](artifacts/canvas-profile-after.json) used `40bca42`. Both ran at niceness 10
on the same Linux x64 6.18.64 container with an Intel Xeon Platinum 8573C and a four-CPU
quota. Node was 22.24.0, Chromium 153.0.8010.12 headless, ANGLE SwiftShader, 1280 × 720,
device scale factor 1. The final PNG for each size matched byte for byte across revisions.
Both runs predate the fixes for toggling clipping on empty artboards (#454) and indexing
empty or unbounded paths (#455). The timed fixture contains neither case.
The last three sizes have the same final viewport. These images check the visible region
at the end of the gesture only.

All timing pairs are p50 / p95 in milliseconds.

| Layers | Run | Layout | Draw | First pick | Subsequent picks |
| ---: | --- | ---: | ---: | ---: | ---: |
| 100 | Before | 1.8 / 6.1 | 5 / 8.3 | 3.6 | 0.1 / 0.3 |
| 100 | After | 0.9 / 3.8 | 3.6 / 11.6 | 1.3 | 0 / 0.1 |
| 1000 | Before | 18.4 / 65.4 | 23.8 / 57.6 | 4.9 | 0.5 / 3 |
| 1000 | After | 16.1 / 26.1 | 6.9 / 11.3 | 7.2 | 0 / 0.1 |
| 5000 | Before | 53.2 / 86.4 | 87.4 / 119.9 | 16.9 | 2.3 / 7.5 |
| 5000 | After | 60.5 / 93.1 | 6 / 16.6 | 17.1 | 0 / 0.4 |
| 20000 | Before | 234.1 / 373.7 | 298.1 / 421.5 | 60.5 | 14.7 / 28.7 |
| 20000 | After | 182.9 / 320.2 | 8.5 / 12.8 | 32 | 0 / 0.1 |

| Layers | Run | View handler | Frame interval | FPS | JS heap (MiB) |
| ---: | --- | ---: | ---: | ---: | ---: |
| 100 | Before | 0.8 / 3.2 | 16.7 / 16.8 | 59.51 | 3.46 |
| 100 | After | 0.4 / 1.5 | 16.7 / 16.7 | 58.54 | 3.48 |
| 1000 | Before | 3.1 / 11 | 16.7 / 16.8 | 56.70 | 5.03 |
| 1000 | After | 0.4 / 2.6 | 16.7 / 16.8 | 56.69 | 5.13 |
| 5000 | Before | 11.6 / 33.9 | 33.3 / 66.8 | 26.09 | 11.54 |
| 5000 | After | 0.6 / 3.2 | 33.3 / 66.7 | 32.29 | 12.09 |
| 20000 | Before | 47.1 / 106.2 | 116.8 / 250.1 | 7.12 | 35.96 |
| 20000 | After | 0.7 / 2.9 | 66.6 / 150 | 13.64 | 38.08 |

The **1,000-layer run missed the target** at 56.69 FPS and 16.8 ms p95. On 20,000 layers,
the p95 draw time fell from 421.5 to 12.8 ms and repeated pick time from 28.7 to 0.1 ms.
The frame interval still reached 150 ms p95 and scene resolution reached 320.2 ms p95.
A cheaper handler alone does not remove the browser's remaining work between frames.

There are tradeoffs. The 20,000-layer heap grew by 2.12 MiB (about 2.2 MB). The first pick
at 1,000 layers rose from 4.9 to 7.2 ms. The 5,000-layer layout p95 rose from 86.4 to
93.1 ms, and the 100-layer draw p95 rose from 8.3 to 11.6 ms. This single paired run
cannot separate timing noise from small effects. The layout algorithm itself is unchanged.

## Renderer boundaries

- The stage reads the viewport before updating the world transform. It hides only clipped
  top-level frames or artboards beyond a 64-pixel margin, excluding roots with strokes, shadows
  or a moving preview. Their elements stay in paint order. Unclipped overflow stays visible.
- A committed edit can reuse an SVG root when its entire source tree is shared by the two
  immutable revisions. Instances, asset-bearing documents and changes to the token table,
  active mode or libraries take the full rendering path.
- The spatial index belongs to one resolved scene. A conservative search includes stroke
  reach, curve handles and pointer tolerance. The normal exact test still determines clipping,
  paint order, scope, instance boundaries and geometry locks. Undo and redo resolve fresh scenes.
- There is no additional worker or WebGPU backend. Keep SVG as the default and fallback.
  An alternative backend needs at least a 25% improvement in p95 frame time on slow scenes,
  visual parity and recovery of the active unsaved document on real hardware. Reverting these
  stage optimizations needs no file conversion.

[Recovery tests](../tests/browser/canvas-studio-recovery.spec.ts) exercise a startup with GPU and
WebGL disabled, and a separate WebGL2 context on the Studio page forced through
`WEBGL_lose_context`. They verify that unsaved locked edits survive, undo and redo work, and
save and reopen preserve the geometry. The SVG stage owns no GPU device. This checks isolation
from a simulated loss. It does not demonstrate a backend switch, a GPU reset or browser crash
recovery.
