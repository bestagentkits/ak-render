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
| Worker | the `AK_RENDER_PROFILE` var set to `1` | One log line per compile, `event: "ak-render.stage-profile"`. |

```bash
ak-render page.yaml --out page.html --profile 2> profile.jsonl
```

## The report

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
  `repair`, `compile` with its sub-stages (`compile.normalize`, `.theme`,
  `.verify-ir`, `.assets`, `.body`, `.fonts`, `.css`, `.runtime`, `.assemble`,
  `.verify`, `.hash`), `budget`, `audit`, `store`, `share` and `handoff`. A
  stage is listed when it starts, so an enclosing stage precedes the stages
  inside it; their times nest and do not add up.
- **A failed request** has `status: "failed"` and `failedStage`, the innermost
  stage that threw. The Worker line adds the error `code`.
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

Each Worker line carries its own generated request id today. Correlating it
with the request id of the cloud failure envelope, and timing `store` and
`share` in the Worker, is a follow-up once that envelope lands.

## The benchmark

`pnpm bench:stages` (`benchmarks/stage-profile/stage-bench.mjs`) runs each
fixture through `read → [compose] → validate → compile → audit (quick) →
handoff` with the profiler on:

- fixtures: `tiny` (`brainstorm.yaml`), `all-components`, a `compose` input,
  and a generated stress page of 15 stories in 68 blocks with 200-row tables and
  chart edge cases (`stress-fixture.mjs`, deterministic);
- warm (one process, warm-up runs, then samples) and cold (one fresh process
  per sample, module load reported apart);
- p50 and p95 per stage and in total with a bootstrap 95% interval of the
  median, peak memory, counts, and a check that every profiled sample matched
  the unprofiled bytes.

It writes `docs/artifacts/stage-profile.json` (raw samples included) and
`.md`. `--baseline <json>` exits 1 when a fixture's warm median got more than
10% slower with non-overlapping intervals. It is not a CI gate: shared runners
are too noisy for wall-time gates, so run it before and after a change that
touches the compile path.

The browser publication audit, the authenticated cloud store/share path and
model time are measured elsewhere (`pnpm bench:browser`, a cloud smoke,
`pnpm bench:agent`). The current diagnosis is in
[docs/artifacts/stage-profile-diagnosis.md](./artifacts/stage-profile-diagnosis.md).
