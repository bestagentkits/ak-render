# Five-minute deck video sample

The fixture is `fiveMinuteDeck()` in `tests/unit/deck-video-fixtures.ts`: ten
narrated slides of thirty seconds, two clicks on each after the first, fades and
burned-in captions, with a beep 1, 11, 21 and 29 seconds into each slide. Render
and check it with:

```bash
DECK_VIDEO_SAMPLE=/path/to/empty/folder DECK_VIDEO_FORMAT=mp4 \
  pnpm exec playwright test tests/browser/deck-video.spec.ts -g five-minute --workers 1
```

(`DECK_VIDEO_FORMAT=webm` for the other container.) Measured on Linux, 4 cores,
Chromium 153, ffmpeg 6.1.1:

| | MP4 | WebM |
| --- | ---: | ---: |
| Codecs | H.264, AAC | VP9, Opus |
| Size | 1920x1080, 30 fps | 1920x1080, 30 fps |
| Decoded frames (planned 9000) | 9000 | 9000 |
| Duration | 300.000 s | 300.008 s |
| Worst drift of the 40 beeps | 0.06 ms | 0.06 ms |
| Frames of one flat shade | 0 | 0 |
| Frames captured from the browser | 511 | 511 |
| File | 2,739,798 bytes | 2,050,399 bytes |
| Export time | 156 s | 317 s |
| Peak memory, ffmpeg encoder | 582 MiB | 400 MiB |
| Peak memory, browser processes summed | 950 MiB | 953 MiB |
| Peak memory, largest Node process (the test runner's) | 382 MiB | 365 MiB |

Memory is resident size sampled from `/proc` twice a second; the browser figure
counts pages its processes share more than once. A second render of the
same input gave files of the same size; export time varies with the load of the
machine. The files were not played in
QuickTime, Windows players, phones or hardware.
