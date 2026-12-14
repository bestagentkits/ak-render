# Stage profile diagnosis

Measured 2026-12-14 with `pnpm bench:stages` on Node 22, 4 shared x86 cores
(other jobs running, so treat single numbers as ±20%). Raw samples:
[stage-profile.json](./stage-profile.json) (after the change below) and
[stage-profile-before.json](./stage-profile-before.json) (before it); tables:
[stage-profile.md](./stage-profile.md). Method: [docs/stage-profiling.md](../stage-profiling.md).
Related: the live-model [agent A/B baseline](./agent-ab-baseline.md) (#61) and
the bounded publish workflow (#94).

## Where the time goes

| Fixture | Warm p50 / p95 ms | Cold p50 / p95 ms | Cold module load p50 ms | Peak heap MB (warm) | Largest warm stages (p50 ms) |
|---|---|---|---|---|---|
| `tiny` (7 nodes, 122 KB out) | 12.7 / 17.8 | 49.8 / 53.9 | 152 | 45 | audit 3.4, compile.verify 2.4, validate 1.4, parse 1.0 |
| `all-components` (84 nodes, 245 KB) | 37.1 / 44.2 | 119.4 / 134.1 | 147 | 60 | validate 9.1, parse 7.6, audit 6.0, compile.verify 5.7 |
| `compose` (investment report) | 18.6 / 25.4 | 86.3 / 92.4 | 172 | 75 | audit 5.3, compile.verify 4.6, compose 2.3 |
| stress: 15 stories, 68 blocks (69 nodes, 1.27 MB) | 178.9 / 202.0 | 331.3 / 382.7 | 165 | 165 | compile.body 40.9, validate 36.2, parse 26.5, audit 23.9, compile.verify 22.8 |

Every profiled sample emitted the same bytes as an unprofiled compile, on every
fixture, warm and cold.

### Diagnosis

1. **The compiler is not where task wall time goes.** The A/B baseline's median
   task takes 16.7–18 s. The whole local pipeline for a normal page is 13–40 ms
   warm and well under 0.5 s cold even for the stress page: under 3% of a task.
   A 25% p95 cut of compose-to-publish cannot come from compiler CPU; it has to
   come from fewer model turns and round-trips (the #94 one-call workflow), and,
   on the cloud path, from network, auth and storage, which this benchmark does
   not see (below).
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
   stays within 13% of p50.
5. **Theme resolution is not worth caching**: `compile.theme` is 0.1–1% of a
   compile, so the built-in catalog stays rebuilt per compile (one cache miss in
   the profile).

## The one change made

`parseCssDeclarations` (`src/render/motion.ts`) now scans by index and slices
the text between `{`, `}` and `;` instead of appending each code point to a
buffer. The delimiters are ASCII, so the slices are identical strings: the
parse and the motion diagnostics matched the previous implementation on all 58
fixture stylesheets and 3,000 generated inputs (surrogates, deep nesting
included), and every snapshot and gallery page is unchanged.

Warm, 30 samples each, median reduction with a stratified bootstrap 95%
interval (`benchmarks/agent-ab/stats.mjs`):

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

- **Cloud store/share and auth latency.** Needs an authenticated cloud smoke;
  the Worker profile reports outcome, failed stage and counts but not compiler
  time (the Worker clock does not advance during synchronous code).
- **Browser publication audit** (`audit-ui --preset publication`): measured by
  `pnpm bench:browser` and `pnpm bench:3d`, not by this suite.
- **Model time and tokens**: `pnpm bench:agent`. No token saving is claimed here.
