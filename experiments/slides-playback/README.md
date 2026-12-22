# Spike: offline deck playback

A small native controller against reveal.js 6.0.2 (MIT, no runtime
dependencies) around the same slide markup, which comes from
`../slides-handoff`. Not part of the published package.

```sh
pnpm install --ignore-workspace
node build.mjs
node measure.mjs   # CHROMIUM=<path> to override the browser
```

Raw numbers: `results/measurements.json` and `results/sizes.json`. Screenshots (native left, reveal
right; playing above, script disabled below):
`results/playback-chromium.jpg`.

## Results

Headless Chromium 159 on Linux, `file://` and `http://127.0.0.1`. Both origins
behaved the same except where a row says otherwise.

| Check | Native controller | reveal.js |
|---|---|---|
| Runtime, minified (gzip) | 4,986 B (2,248 B) | JS 186,818 B (51,466 B) + CSS 53,945 B (11,465 B) |
| Sample deck, audience file (gzip) | 91,056 B (60,899 B) | 323,577 B (120,403 B) |
| Time to ready, median of 5, file / localhost | 45 / 88 ms | 168 / 168 ms (noisy on a shared machine) |
| Click steps, back one step, hidden slide skipped | pass | pass |
| Reload resumes slide and step | pass | pass with `fragmentInURL` |
| Reduced motion shows every step on arrival | pass | not by default |
| Print: 4 visible slides | 4 pages | 6 pages (7 with `?print-pdf`), untuned |
| Script disabled: all 4 slides readable | pass | 0 slides with its stylesheet as shipped |
| Second window with notes, under the page's CSP | pass, syncs both ways | notes plugin refused: it frames the deck, `default-src 'none'` blocks frames |
| Same without the CSP | not needed | pass |
| Blocked popup | notes open beside the slide | no inline fallback |
| External network requests | 0 | 0 |

`native-editable.html` also passed edit, save a copy and reopen: a title was
changed in place, the downloaded file reopened with identical slide and object
IDs, the edit, and the notes, and carried no runtime state.

## What this does not show

- Only Chromium. Firefox, desktop Safari and iOS Safari are not verified here.
- Fullscreen, touch swipe, a physical clicker and a real second screen are
  implemented or assumed but not verified. A clicker sends PageUp and PageDown,
  which are covered.
- Overview, jump, autoplay and loop are not in the spike.
- The spike saves with a download. Writing back to the same file is the
  editor's concern (ADR 0007).

## Verification for a person

On each of desktop Safari, Firefox, iOS Safari and Android Chrome, record the
version, then open `out/native-editable.html` from disk:

1. Advance and go back with arrow keys (or swipe); check steps.
2. Press `f`; where fullscreen is refused (iPhone), the slide must still fit.
3. Press `s`; allow the popup once, then block it and press `s` again.
4. Press `e`, change the title, use Save a copy, reopen the copy.
5. Turn on Reduce Motion and reload; every step must be visible.
6. Print; expect one page per visible slide with all steps.
