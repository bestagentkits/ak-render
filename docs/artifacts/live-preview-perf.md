# Live preview performance

Measured 2026-12-15 with `pnpm bench:live` (`tests/browser/live-perf.spec.ts`).
These are measurements on the machine below, not claims about other environments.
Budgets are stated test goals; only the unthrottled warm p95, CLS, missing revisions
and whole frames for text updates are asserted.

## Environment

- browser: Chromium (Playwright, headless)
- node: v22.23.5
- platform: linux x64
- cpus: 4 × Intel(R) Xeon(R) Processor @ 2.30GHz
- memoryGb: 16
- viewport: 1280x720, deviceScaleFactor 1
- server: local loopback live server (ak-render mcp --live), same process as the test

## Commit to visible

| Network | Shell ready | Cold first frame | Warm p50 | Warm p95 | Warm max | Whole frames | Patch requests | Missing | CLS | Long tasks (ms) | Frame gap p95 | JS heap before → after (fresh) | DOM nodes before → after (fresh) | Listeners before → after (fresh) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| unthrottled | 75 ms | 175 ms | 69 ms | 74 ms | 78 ms | 0 | 30 / 30 | 0 | 0 | 0 (0) | 17 ms | 3 → 3.9 (3.4) MB | 881 → 1163 (1180) | 73 → 86 (72) |
| fast-4g | 292 ms | 233 ms | 123 ms | 127 ms | 133 ms | 0 | 30 / 30 | 0 | 0 | 0 (0) | 17 ms | 3.1 → 3.9 (3.5) MB | 881 → 1163 (1180) | 73 → 86 (72) |
| slow-4g | 1059 ms | 899 ms | 222 ms | 238 ms | 239 ms | 0 | 30 / 30 | 0 | 0 | 0 (0) | 17 ms | 3.2 → 4 (3.5) MB | 881 → 1169 (1180) | 73 → 88 (72) |

Cold is the first commit into an empty preview (a whole frame: compile, load, choreography).
Warm is 30 commits, one every 150 ms, each adding a text block (every third also
changes a figure), timed from the writer's commit to the block being in the frame's DOM.
Network conditions are Chrome DevTools emulation of the viewer's connection.
Browser counts are taken after a forced collection. "Fresh" is the same final revision
loaded again as a whole (motion-off) frame, for scale; it is one reading during a frame
swap and varies between runs. The asserted leak check is growth from "before": it stayed
at 13 to 15 listeners at 10, 30 and 90 commits, so in-place updates do not accumulate them.

## Media

- `ready` report to a decoded, visible 1000×533 local image: p50 21 ms, max 26 ms over 5 runs.

## Server

- 8 open sessions with 21 revisions each: about 0.3 MB of heap per session (after a forced GC).
- 3 viewers of one session hold 3 open event streams: one each.

