# Stage profiling

Where does the time go between a compose input and a published page? Stage
profiling answers that per request, without sending any content anywhere. It is
off by default and costs nothing when off: no profiler is created, nothing is
written, and the compiled bytes are the same either way.

## Turning it on

| Surface | Switch | Where the profile goes |
|---|---|---|
| CLI | `--profile`, or `AK_RENDER_PROFILE=1` | One JSON line on stderr per invocation. stdout stays the artifact. |
| Local MCP server | `ak-render mcp --profile`, or `AK_RENDER_PROFILE=1` in the server's environment | One JSON line on stderr per tool call. stdout stays the protocol. |
| Library | `compile(spec, { profiler: createStageProfiler() })` (also `compose`) | `profiler.report()` |
| Worker | the `AK_RENDER_PROFILE` var set to `1` | One log line per render, share or export request, `event: "ak-render.stage-profile"`, written when the request ends. |

```bash
ak-render page.yaml --out page.html --profile 2> profile.jsonl
```

## The report

Keep stderr separate. If a shell joins stdout and stderr to one pipe or file
with `2>&1`, the CLI omits profiling output to keep artifacts and JSON intact.

Schema `ak-render.stage-profile/v1` (`src/profile/stage-profile.ts` owns it):

```json
{
  "schema": "ak-render.stage-profile/v1",
  "requestId": "8c1d…",
  "operation": "compile",
  "status": "ok",
  "totalMs": 41.2,
  "stages": [{ "stage": "read", "calls": 1, "ms": 0.04, "maxMs": 0.04 }, …],
  "counts": { "inputBytes": 2355, "inputNodes": 7, "outputBytes": 122361, "outputFeatures": 3, "warnings": 0 },
  "cache": { "theme-catalog": { "hits": 0, "misses": 1 } },
  "memory": { "source": "node-heap", "peakHeapBytes": 41000000, "peakRssBytes": 115000000 }
}
```

- **Stages** run in pipeline order: `read`, `parse`, `compose`, `validate`,
  `repair`, `patch`, `compile` with its sub-stages (`compile.normalize`,
  `.theme`, `.verify-ir`, `.assets`, `.body`, `.fonts`, `.css`, `.runtime`,
  `.assemble`, `.verify`, `.hash`), `budget`, `audit`, `export`, `store`,
  `share` and `handoff`. A stage is listed when it starts, so an enclosing
  stage precedes the stages inside it; their times nest and do not add up.
  Schema v1 only ever adds stage names (`patch` and `export` were added after
  the first release of v1), so a consumer must accept a stage it does not know.
- **Every step reports a stage.** CLI `compile`, `compose`, `validate`,
  `repair`, `patch`, `audit-ui` and `export`, and the local MCP tools `render`,
  `compose`, `validate`, `repair`, `patch` and `audit-ui`, each time their own
  work; catalog-style lookups report an empty list.
- **A failed request** has `status: "failed"` and `failedStage`, the stage it
  stopped in: `parse` for YAML or JSON that does not parse,
  `compile.normalize` for a spec that parses but is invalid (an unknown block,
  a wrong shape), `compile.theme` for an unknown theme or preset, `budget` for
  a Worker page over its output or node ceiling, and `store`, `share` or
  `export` for a failed write or export. The error code and message are the
  ones an unprofiled run reports. The Worker line adds the error `code`.
- **Counts** are sizes in and out: input bytes and nodes, output bytes and
  runtime features, warnings and diagnostics.
- **Cache** records lookups of deterministic reusable assets. The compiler keeps
  no cross-compile cache today, so the built-in theme catalog shows one miss per
  compile that is not handed a catalog; the diagnosis below explains why no
  cache was added.
- **Memory** is the peak of heap and RSS sampled at stage boundaries, not a
  continuous peak. It is Node-only: elsewhere `source` is `unavailable`.

### No content, by construction

A report holds stage, count, cache and operation names from closed vocabularies
and numbers. A request id that is not a short opaque token is replaced by a
generated one. There is no field a Page Spec, HTML, title, file path, URL or
credential could land in, so nothing needs redacting; the unit tests feed a
spec whose every string carries a marker and assert it appears in no report or
log line.

### What the Worker can measure

Workers freeze the clock during synchronous execution, so in production every
compile stage reads close to 0 ms; only stages that wait on I/O advance it.
The Worker profile is therefore useful for the outcome, the failed stage and
code, the counts and the request id, not for compiler timing. Compiler timing
comes from the CLI, the local server and the benchmark below, where the clock
is real. The Worker exposes no memory API, so its `memory.source` is
`unavailable`.

Each Worker line carries the request id the caller sees in the failure
envelope and the `x-request-id` header (and that the `ak-render.failure` event
carries), so one id finds the answer, the failure event and the profile. The
line is written when the request ends, after the R2 write (`store` for the
remote MCP artifact, `share` for a share) or the Browser Rendering call
(`export`), so those stages carry real elapsed time and a failed write names
its stage.

## The benchmark

`pnpm bench:stages` (`benchmarks/stage-profile/stage-bench.mjs`) runs each
fixture through `read → [compose] → validate → compile → audit (quick) →
handoff` with the profiler on:

- fixtures: `tiny` (`brainstorm.yaml`), `all-components`, a `compose` input,
  and a generated stress page of 15 stories in 68 blocks with 200-row tables and
  chart edge cases (`stress-fixture.mjs`, deterministic);
- warm (one process, warm-up runs, then 30 samples) and cold (one fresh process
  per sample, 20 by default, module load reported apart);
- p50 and p95 per stage and in total with a bootstrap 95% interval of the
  median, peak memory, counts, and a check that every profiled sample matched
  the unprofiled bytes. Below 20 samples the report prints the tail as
  `max (n=…)`, since a p95 of fewer samples is the largest one or next to it.

`--browser` adds the browser stages for the stress page: the publication audit
(`audit-ui --preset publication`, from the spec) and the PNG and PDF export,
three samples each by default (`--browser-samples`), each in a fresh process
killed past a hard timeout (twice `--browser-timeout`, default 120 s, plus
30 s), so a stall is recorded as a timed-out sample instead of hanging the
run. It records the stage time, the Node peak RSS and, on Linux, the peak PSS
of Node plus Chromium, and for an export the output bytes and the number of
bands (`tiles`) a PNG was captured in (see
[3d.md, tall pages](3d.md#export)). Without a browser or Playwright driver it prints why
and records the reason instead of numbers.

It writes `docs/artifacts/stage-profile.json` (raw samples included) and
`.md`. Two runs of it taken at different times are not comparable: machine
load moves between them, and the interval of each median covers only the noise
inside one run.

### Regressions: base against head, interleaved

`node benchmarks/stage-profile/compare.mjs --base <checkout or dist>` loads
the base compiler and this checkout's into one process and alternates them
sample by sample, so drift and other jobs land on both arms. Each sample is
one `[compose →] validate → compile` pass from text. It reports the slowdown of
the median with a seeded bootstrap 95% interval (`medianReduction()` in
`benchmarks/agent-ab/stats.mjs`) and flags a fixture only when the lower bound
of that interval is above 10% (`--threshold`). `--summary <file>` appends a
Markdown table, `--json <file>` keeps the raw samples, and
`--fail-on-regression` turns a flag into exit 1.

CI runs it as the informational `Compile path vs base` job for pull requests
that change code the compile path runs, which is all of `src/` except the MCP
and CLI front ends, the browser audit, export and social cards, or that change
the benchmark (`compilePerf` in `scripts/ci-scope.mjs`): it builds the PR base and
head on one runner and writes the table to the job summary. It never fails the
build; read it before merging a change to the compile path.

The authenticated cloud store/share path and model time are measured elsewhere:
a cloud smoke with owner credentials (#214) and the live-model A/B
(`pnpm bench:agent`, #215). The current diagnosis is in
[docs/artifacts/stage-profile-diagnosis.md](./artifacts/stage-profile-diagnosis.md).
