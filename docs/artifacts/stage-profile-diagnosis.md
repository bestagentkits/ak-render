# Stage profile diagnosis

Measured 2026-12-14 with `pnpm bench:stages --browser` on Node 22, 4 shared
x86 cores (other jobs running, so treat single numbers as ±20%): 30 warm and 20
cold samples per fixture, 3 browser samples per operation. Raw samples:
[stage-profile.json](./stage-profile.json), tables:
[stage-profile.md](./stage-profile.md). The before/after pair of the change
below is [stage-profile-before.json](./stage-profile-before.json) and
[stage-profile-motion-after.json](./stage-profile-motion-after.json) (an
earlier run with 5 cold samples, whose cold tail is therefore a maximum).
Method: [docs/stage-profiling.md](../stage-profiling.md).
Related: the live-model [agent A/B baseline](./agent-ab-baseline.md) (#61) and
the bounded publish workflow (#94).

## Where the time goes

| Fixture | Warm p50 / p95 ms | Cold p50 / p95 ms (n=20) | Cold module load p50 ms | Peak heap MB (warm) | Largest warm stages (p50 ms) |
|---|---|---|---|---|---|
| `tiny` (7 nodes, 122 KB out) | 15.8 / 24.6 | 50.5 / 61.0 | 160 | 44 | audit 3.7, compile.verify 2.6, validate 1.5, parse 1.3 |
| `all-components` (86 nodes, 250 KB) | 40.0 / 50.7 | 128.5 / 141.9 | 150 | 60 | validate 9.8, parse 8.0, compile.verify 5.9, audit 5.9 |
| `compose` (investment report) | 17.9 / 21.9 | 70.6 / 85.5 | 160 | 68 | audit 5.0, compile.verify 4.6, compose 2.3 |
| stress: 15 stories, 68 blocks (69 nodes, 1.27 MB) | 179.4 / 200.0 | 360.7 / 412.0 | 170 | 165 | compile.body 36.5, validate 36.1, parse 28.8, audit 24.3, compile.verify 21.4 |

Browser stages of the stress page (3 samples each, fresh process per sample,
hard timeout 270 s, none reached):

| Operation | Stage p50 / max ms | Peak Node RSS MB | Peak PSS, Node + Chromium, MB | Output |
|---|---|---|---|---|
| publication audit (from the spec) | 6,000 / 6,182 | 190 | 666 | complete |
| PNG export (1440 wide, scale 2) | 14,996 / 15,117 | 252 | 5,303 | 17.2 MB, 2880 × 127,358 px |
| PDF export | 2,740 / 2,821 | 188 | 745 | 2.4 MB |

Every profiled sample emitted the same bytes as an unprofiled compile, on every
fixture, warm and cold.

### Diagnosis

1. **The compiler is not where task wall time goes.** The A/B baseline's median
   task takes 16.7–18 s. The whole local pipeline for a normal page is 16–40 ms
   warm and well under 0.5 s cold even for the stress page: under 3% of a task.
   A 25% p95 cut of compose-to-publish cannot come from compiler CPU; it has to
   come from fewer model turns and round-trips (the #94 one-call workflow), and,
   on the cloud path, from network, auth and storage, which this benchmark does
   not see (below). The browser stages are the exception: a publication audit
   of the stress page takes ~6 s and a PNG export ~15 s, ~30× and ~80× the
   whole warm pipeline of that page, so a publish flow that adds them pays for
   them in seconds.
2. **For one-shot CLI calls, module load dominates.** A cold `ak-render` call
   spends ~150–170 ms loading modules before the first stage, more than the
   whole cold pipeline of a normal page (50–120 ms). A CPU profile puts most of
   it in V8 compiling source text: the package loads ~2.4 MB of generated
   modules (three.js runtime, outline and embedded fonts, icon data) on every
   start. The long-lived MCP server pays this once.
3. **Inside compile, the document check was the largest stage on ordinary
   pages**, and most of it was the motion check walking the whole stylesheet,
   ~100 KB of it embedded font data, one code point at a time with string
   concatenation. Fixed below.
4. **On the stress page, size-proportional work dominates**: rendering 800 table
   rows and 200-point charts (`compile.body`), YAML parsing (done twice in the
   agent loop: `validate` and `render` are separate calls, each parses), the
   quick audit, and the check of a 1.27 MB document. Heap peaks at ~165 MB warm,
   bounded by the spec limits (200 rows per dataset, 200 blocks). No stall: p95
   stays within 12% of p50 warm and 15% cold.
5. **Full-page PNG export is the one memory outlier.** The stress page is
   127,358 px tall at scale 2, a ~1.5 GB bitmap, and the export peaks at
   ~5.3 GB of Node plus Chromium memory, against ~0.7 GB for the PDF of the
   same page or the publication audit. It finished in every sample, but its
   peak grows with page height and nothing caps it beyond the spec limits:
   filed as #213 rather than changed here.
6. **Theme resolution is not worth caching**: `compile.theme` is 0.1–1% of a
   compile, so the built-in catalog stays rebuilt per compile (one cache miss in
   the profile).

## The one change made

`parseCssDeclarations` (`src/render/motion.ts`) now scans by index and slices
the text between `{`, `}` and `;` instead of appending each code point to a
buffer. The delimiters are ASCII, so the slices are identical strings: the
parse and the motion diagnostics matched the previous implementation on all 58
fixture stylesheets and 3,000 generated inputs (surrogates, deep nesting
included), and every snapshot and gallery page is unchanged.

Warm, 30 samples each, from stage-profile-before.json and
stage-profile-motion-after.json, median reduction with a stratified bootstrap
95% interval (`benchmarks/agent-ab/stats.mjs`). These two runs were taken
minutes apart, so machine drift is inside the totals; the stage-level gains are
large against it, the total-level ones are not:

| Fixture | `compile.verify` p50 ms | p95 ms | Reduction | `compile` p50 ms | Reduction | Total p50 ms | Reduction | Same bytes |
|---|---|---|---|---|---|---|---|---|
| `tiny` | 5.10 → 2.41 | 12.06 → 4.24 | 52.8% [40.2, 62.3] | 9.14 → 5.49 | 39.9% [27.8, 50.5] | 16.2 → 12.7 | 21.8% [9.8, 35.9] | yes |
| `all-components` | 10.00 → 5.69 | 14.39 → 8.17 | 43.1% [34.9, 50.3] | 22.16 → 20.53 | 7.4% [3.0, 16.1] | 39.4 → 37.1 | 5.9% [−1.3, 11.0] | yes |
| `compose` | 7.51 → 4.61 | 10.81 → 8.58 | 38.6% [27.4, 48.7] | 10.68 → 7.73 | 27.6% [16.1, 36.1] | 20.0 → 18.6 | 7.1% [−4.9, 17.4] | yes |
| stress | 26.42 → 22.83 | 34.85 → 30.05 | 13.6% [5.3, 22.4] | 117.2 → 114.2 | 2.6% [−0.7, 5.4] | 183.2 → 178.9 | 2.3% [−1.3, 4.9] | yes |

The p95 of the document check falls 14–65%. The total-pipeline gains are real
only where the interval excludes zero (`tiny`); everywhere else the change is
within noise at the pipeline level. This is a compiler-speed improvement, not a
task-level saving, and it is not reported as one.

The interleaved comparison (`compare.mjs`, one process, 10 pairs, base `dev`
at `2bef021` against this branch) agrees: `tiny` 14.3 → 11.2 ms, slowdown
−21.6% [−31.5%, −2.5%]; `all-components` −10.4% [−25.5%, 7.6%]; `compose`
−22.9% [−37.5%, 0.2%]; stress +1.6% [−25.2%, 26.1%]. Only `tiny` is faster
with 95% confidence; nothing is slower.

### Checking the regression check

Head against a copy of itself, three runs of 20 interleaved pairs while two
busy-loop processes held two of the four cores: no fixture was flagged in any
run. The widest point estimate was +27.3% on the stress page, with an interval
of [−8.5%, 45.0%], which is why the check flags on the interval's lower bound
and not on the point. With a deliberate 30% slowdown of every head sample
(`AK_STAGE_COMPARE_SLOW_HEAD=0.3`, a test-only knob of the script) under the
same load, all four fixtures were flagged, lower bounds 11.1% to 22.1%.

## Candidates found, not changed

Each needs its own measured change and review; none is speculative-optimized here.

- **Cold start**: lazy-loading the generated three.js runtime and fonts, or
  bundling the CLI, would cut module load; both change packaging. A trial with
  Node's on-disk compile cache (`NODE_COMPILE_CACHE`) moved import time from
  ~185 ms to ~140–170 ms on this noisy host, not a clean enough signal to ship.
- **The inline-handler check** in `verifyDocument` (`/<[^>]+\son[a-z]+\s*=/iu`)
  backtracks across long tags such as SVG paths: ~10 ms of the stress page's
  23 ms check. It is a security check, so a rewrite needs its own tests.
- **Attribute escaping and number formatting** (`escapeAttribute`,
  `groupedNumber`) and garbage collection lead the stress page's body render.

## Not measured here

- **Cloud store/share and auth latency.** The Worker profile now times `store`,
  `share` and `export` with real elapsed time and shares the request id of the
  failure envelope, but measuring them needs an authenticated cloud smoke with
  owner credentials and a deploy: tracked in #214. Compile stages read ~0 ms
  there (the Worker clock does not advance during synchronous code).
- **Model time and tokens**: the live-model A/B (`pnpm bench:agent`, #61) needs
  a funded model key, and is best rerun after the one-call publish workflow
  (#94): tracked in #215. No token or task-time saving is claimed here.
